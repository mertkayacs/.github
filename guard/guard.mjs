import fs from "node:fs";
import { scan } from "./patterns.mjs";

const apiRoot = "https://api.github.com";

export function defang(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .slice(0, 160)
    .replace(/http/gi, "hxxp")
    .replace(/\./g, "[.]");
}

function shouldSkip(author) {
  if (!author) return false;
  if (["OWNER", "MEMBER", "COLLABORATOR"].includes(author.author_association)) return true;
  if (author.type === "Bot") return true;
  return typeof author.login === "string" && author.login.endsWith("[bot]");
}

function authorFromObject(value) {
  if (!value) return null;
  return value.author || value.user || (value.login || value.author_association || value.type ? value : null);
}

export async function handleEvent(payload, env = process.env, fetchImpl = globalThis.fetch) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const dryRun = env.DRY_RUN === "1";
  let acted = false;

  const api = async (path, options = {}) => {
    const response = await fetchImpl(path.startsWith("http") ? path : `${apiRoot}${path}`, {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "X-Github-Api-Version": "2022-11-28",
        ...(options.headers || {}),
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub API ${response.status}`);
    }
    if (response.status === 204) return null;
    return response.json();
  };

  const graphql = async (query, variables = {}) => {
    const result = await api("/graphql", {
      method: "POST",
      body: JSON.stringify({ query, variables }),
      headers: { "Content-Type": "application/json" },
    });
    if (result.errors?.length) throw new Error("GitHub GraphQL API failed");
    return result.data;
  };

  const record = (kind, author, url, rule, text) => {
    const login = author?.login || "unknown";
    const excerpt = defang(text);
    const safeUrl = defang(url || "unknown");
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- **comment-guard** ${kind} by ${login} at ${safeUrl} rule=${rule}: ${excerpt}\n`);
    console.log(`::warning title=comment-guard::${kind} by ${login} at ${url || "unknown"} rule=${rule}`);
  };

  const deleteComment = async (kind, comment, url) => {
    if (!dryRun) await api(url, { method: "DELETE" });
  };

  const ensureLabel = async () => {
    if (dryRun) return;
    let label;
    try {
      label = await api(`/repos/${repo}/labels/guard-flagged`);
    } catch {
      await api(`/repos/${repo}/labels`, {
        method: "POST",
        body: JSON.stringify({ name: "guard-flagged", color: "b60205" }),
        headers: { "Content-Type": "application/json" },
      });
    }
    return label;
  };

  const patchBody = async (number, body, kind) => {
    if (!body) return;
    let changed = false;
    const safeBody = body.split("\n").map((line) => {
      if (scan(line, { repo }).length) {
        changed = true;
        return "[removed by comment guard: unsafe command or link]";
      }
      return line;
    }).join("\n");
    if (!changed) return;
    const hits = [...new Set(body.split("\n").flatMap((line) => scan(line, { repo }).map((item) => item.rule)))];
    if (!dryRun) {
      await ensureLabel();
      await api(`/repos/${repo}/issues/${number}`, {
        method: "PATCH",
        body: JSON.stringify({ body: safeBody }),
        headers: { "Content-Type": "application/json" },
      });
      await api(`/repos/${repo}/issues/${number}/labels`, {
        method: "POST",
        body: JSON.stringify({ labels: ["guard-flagged"] }),
        headers: { "Content-Type": "application/json" },
      });
    }
    for (const rule of hits) record(kind, {}, "", rule, body);
    acted = true;
  };

  const scanComment = async (kind, comment, deleteUrl) => {
    if (shouldSkip(authorFromObject(comment))) return;
    const text = comment.body || "";
    const hits = scan(text, { repo });
    if (!hits.length) return;
    for (const hit of hits) {
      record(kind, authorFromObject(comment), comment.html_url || comment.url, hit.rule, text);
      if (!dryRun) await deleteComment(kind, comment, deleteUrl);
    }
    acted = true;
  };

  if (["issue_comment", "issues", "pull_request_target", "pull_request_review_comment", "discussion", "discussion_comment"].includes(eventName)) {
    const action = payload.action;
    if (!["created", "opened", "edited"].includes(action)) return acted;

    if (eventName === "issue_comment") {
      const comment = payload.comment;
      const url = comment.url || `/repos/${repo}/issues/comments/${comment.id}`;
      await scanComment("issue comment", comment, url);
    } else if (eventName === "pull_request_review_comment") {
      const comment = payload.comment;
      const url = comment.url || `/repos/${repo}/pulls/comments/${comment.id}`;
      await scanComment("pull request review comment", comment, url);
    } else if (eventName === "issues") {
      const issue = payload.issue;
      if (shouldSkip(authorFromObject(issue))) return acted;
      await patchBody(issue.number, issue.body, issue.pull_request ? "pull request body" : "issue body");
    } else if (eventName === "pull_request_target") {
      const pr = payload.pull_request;
      if (shouldSkip(authorFromObject(pr))) return acted;
      await patchBody(pr.number, pr.body, "pull request body");
    } else if (eventName === "discussion") {
      const discussion = payload.discussion;
      if (shouldSkip(authorFromObject(discussion))) return acted;
      await patchDiscussion(discussion, "discussion body");
    } else if (eventName === "discussion_comment") {
      const comment = payload.comment;
      if (shouldSkip(authorFromObject(comment))) return acted;
      const hits = scan(comment.body || "", { repo });
      if (hits.length) {
        for (const hit of hits) record("discussion comment", authorFromObject(comment), comment.html_url || comment.url, hit.rule, comment.body);
        if (!dryRun) await graphql("mutation($id:ID!){deleteDiscussionComment(input:{id:$id}){clientMutationId}}", { id: comment.node_id || comment.id });
        acted = true;
      }
    }
  } else if (["schedule", "workflow_dispatch"].includes(eventName)) {
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const since = cutoff.slice(0, 19) + "Z";

    const commentLists = [
      await api(`/repos/${repo}/issues/comments?since=${encodeURIComponent(since)}&per_page=100`),
      await api(`/repos/${repo}/pulls/comments?since=${encodeURIComponent(since)}&per_page=100`),
    ];
    for (const comment of commentLists.flat()) {
      await scanComment("comment", comment, comment.url || `/repos/${repo}/issues/comments/${comment.id}`);
    }

    const issues = await api(`/repos/${repo}/issues?since=${encodeURIComponent(since)}&state=all&per_page=100`);
    for (const issue of issues) {
      if (shouldSkip(authorFromObject(issue))) continue;
      await patchBody(issue.number, issue.body, issue.pull_request ? "pull request body" : "issue body");
    }

    const search = await graphql(
      "query($q:String!){search(query:$q,type:DISCUSSION,first:100){nodes{... on Discussion{id url body author{login} authorAssociation comments(first:100){nodes{id url body author{login} authorAssociation}}}}}}",
      { q: `repo:${repo} updated:>=${cutoff.slice(0, 10)}` },
    );
    for (const discussion of search.search.nodes || []) {
      if (discussion.authorAssociation && ["OWNER", "MEMBER", "COLLABORATOR"].includes(discussion.authorAssociation)) continue;
      await patchDiscussion(discussion, "discussion body");
      for (const comment of discussion.comments?.nodes || []) {
        if (["OWNER", "MEMBER", "COLLABORATOR"].includes(comment.authorAssociation)) continue;
        const hits = scan(comment.body || "", { repo });
        if (!hits.length) continue;
        for (const hit of hits) record("discussion comment", { login: comment.author?.login }, comment.url, hit.rule, comment.body);
        if (!dryRun) await graphql("mutation($id:ID!){deleteDiscussionComment(input:{id:$id}){clientMutationId}}", { id: comment.id });
        acted = true;
      }
    }
  }

  async function patchDiscussion(discussion, kind) {
    if (shouldSkip(authorFromObject(discussion))) return;
    const body = discussion.body || "";
    const lines = body.split("\n");
    let changed = false;
    const safe = lines.map((line) => {
      if (scan(line, { repo }).length) {
        changed = true;
        return "[removed by comment guard: unsafe command or link]";
      }
      return line;
    }).join("\n");
    if (!changed) return;
    const hits = [...new Set(lines.flatMap((line) => scan(line, { repo }).map((item) => item.rule)))];
    if (!dryRun) {
      await graphql("mutation($id:ID!,$body:String!){updateDiscussion(input:{discussionId:$id,body:$body}){discussion{id}}}", {
        id: discussion.node_id || discussion.id,
        body: safe,
      });
    }
    for (const rule of hits) record(kind, authorFromObject(discussion), discussion.html_url || discussion.url, rule, body);
    acted = true;
  }

  return acted;
}

async function main() {
  try {
    if (!process.env.GITHUB_STEP_SUMMARY) throw new Error("GITHUB_STEP_SUMMARY is required");
    const eventName = process.env.GITHUB_EVENT_NAME;
    const eventPath = process.env.GITHUB_EVENT_PATH;
    let payload = {};
    if (eventPath) payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
    await handleEvent(payload, process.env, globalThis.fetch);
  } catch (error) {
    console.error("comment guard failed:", error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
