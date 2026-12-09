import fs from "node:fs";
import { HIGH_RULES, scan } from "./patterns.mjs";

const apiRoot = "https://api.github.com";
const NOTICE = "[removed by comment guard: unsafe command or link]";
// Collaborators are scanned too: triage access is given to outside contributors.
const TRUSTED = ["OWNER", "MEMBER"];
const isHigh = (hit) => HIGH_RULES.has(hit.rule);

export function defang(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .slice(0, 160)
    .replace(/http/gi, "hxxp")
    .replace(/\./g, "[.]");
}

function authorOf(value) {
  return value?.user || value?.author || value || {};
}

// GitHub puts the association on the comment, issue, pull request or
// discussion itself (author_association in REST and webhooks,
// authorAssociation in GraphQL), not on the user object.
function shouldSkip(value) {
  if (!value) return false;
  if (TRUSTED.includes(value.author_association || value.authorAssociation)) return true;
  const author = authorOf(value);
  if (author.type === "Bot" || author.__typename === "Bot") return true;
  return typeof author.login === "string" && author.login.endsWith("[bot]");
}

export async function handleEvent(payload, env = process.env, fetchImpl = globalThis.fetch) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const dryRun = env.DRY_RUN === "1";
  let acted = false;

  const request = async (path, options = {}) => {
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
      const error = new Error(`GitHub API ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response;
  };

  const api = async (path, options = {}) => {
    const response = await request(path, options);
    if (response.status === 204) return null;
    return response.json();
  };

  // Follows Link rel="next", at most 10 pages.
  const list = async (path) => {
    const items = [];
    let url = path;
    for (let page = 0; url && page < 10; page++) {
      const response = await request(url);
      items.push(...await response.json());
      url = response.headers?.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      if (url && !url.startsWith(`${apiRoot}/`)) url = null;
    }
    return items;
  };

  const graphql = async (query, variables = {}) => {
    const result = await api("/graphql", {
      method: "POST",
      body: JSON.stringify({ query, variables }),
      headers: { "Content-Type": "application/json" },
    });
    if (result.errors?.length) {
      const error = new Error("GitHub GraphQL API failed");
      error.notFound = result.errors.every((item) => item.type === "NOT_FOUND");
      throw error;
    }
    return result.data;
  };

  // High rules are warnings, low rules are notices only.
  const record = (kind, source, url, hits, text) => {
    const login = authorOf(source).login || "unknown";
    const excerpt = defang(text);
    const safeUrl = defang(url || "unknown");
    for (const hit of hits) {
      fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- **comment-guard** ${kind} by ${login} at ${safeUrl} rule=${hit.rule}: ${excerpt}\n`);
      console.log(`::${isHigh(hit) ? "warning" : "notice"} title=comment-guard::${kind} by ${login} at ${url || "unknown"} rule=${hit.rule}`);
    }
  };

  // A comment that is already gone (404) counts as removed.
  const deleteComment = async (url) => {
    try {
      await api(url, { method: "DELETE" });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  };

  const deleteDiscussionComment = async (id) => {
    try {
      await graphql("mutation($id:ID!){deleteDiscussionComment(input:{id:$id}){clientMutationId}}", { id });
    } catch (error) {
      if (!error.notFound) throw error;
    }
  };

  // Returns the hits and, when a high rule matched, the redacted body:
  // matching lines are replaced, and the whole body when the command is
  // split over lines so that no single line matches.
  const redact = (body) => {
    const hits = scan(body || "", { repo });
    if (!hits.some(isHigh)) return { hits, safe: null };
    const safe = body.split("\n")
      .map((line) => (scan(line, { repo }).some(isHigh) ? NOTICE : line))
      .join("\n");
    return { hits, safe: scan(safe, { repo }).some(isHigh) ? NOTICE : safe };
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

  const patchBody = async (issue, kind) => {
    if (shouldSkip(issue)) return;
    const { hits, safe } = redact(issue.body);
    record(kind, issue, issue.html_url || issue.url, hits, issue.body);
    if (safe === null) return;
    if (!dryRun) {
      await ensureLabel();
      await api(`/repos/${repo}/issues/${issue.number}`, {
        method: "PATCH",
        body: JSON.stringify({ body: safe }),
        headers: { "Content-Type": "application/json" },
      });
      await api(`/repos/${repo}/issues/${issue.number}/labels`, {
        method: "POST",
        body: JSON.stringify({ labels: ["guard-flagged"] }),
        headers: { "Content-Type": "application/json" },
      });
    }
    acted = true;
  };

  const scanComment = async (kind, comment, remove) => {
    if (shouldSkip(comment)) return;
    const text = comment.body || "";
    const hits = scan(text, { repo });
    record(kind, comment, comment.html_url || comment.url, hits, text);
    if (!hits.some(isHigh)) return;
    if (!dryRun) await remove();
    acted = true;
  };

  if (["issue_comment", "issues", "pull_request_target", "pull_request_review_comment", "discussion", "discussion_comment"].includes(eventName)) {
    const action = payload.action;
    if (!["created", "opened", "edited"].includes(action)) return acted;

    if (eventName === "issue_comment") {
      const comment = payload.comment;
      const url = comment.url || `/repos/${repo}/issues/comments/${comment.id}`;
      await scanComment("issue comment", comment, () => deleteComment(url));
    } else if (eventName === "pull_request_review_comment") {
      const comment = payload.comment;
      const url = comment.url || `/repos/${repo}/pulls/comments/${comment.id}`;
      await scanComment("pull request review comment", comment, () => deleteComment(url));
    } else if (eventName === "issues") {
      const issue = payload.issue;
      await patchBody(issue, issue.pull_request ? "pull request body" : "issue body");
    } else if (eventName === "pull_request_target") {
      await patchBody(payload.pull_request, "pull request body");
    } else if (eventName === "discussion") {
      await patchDiscussion(payload.discussion, "discussion body");
    } else if (eventName === "discussion_comment") {
      const comment = payload.comment;
      await scanComment("discussion comment", comment, () => deleteDiscussionComment(comment.node_id || comment.id));
    }
  } else if (["schedule", "workflow_dispatch"].includes(eventName)) {
    // Already handled content needs no bookkeeping: a redacted body no longer
    // matches, and deleting a comment that is already gone is tolerated.
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const since = cutoff.slice(0, 19) + "Z";

    const comments = [
      ...await list(`/repos/${repo}/issues/comments?since=${encodeURIComponent(since)}&per_page=100`),
      ...await list(`/repos/${repo}/pulls/comments?since=${encodeURIComponent(since)}&per_page=100`),
    ];
    for (const comment of comments) {
      await scanComment("comment", comment, () => deleteComment(comment.url || `/repos/${repo}/issues/comments/${comment.id}`));
    }

    const issues = await list(`/repos/${repo}/issues?since=${encodeURIComponent(since)}&state=all&per_page=100`);
    for (const issue of issues) {
      await patchBody(issue, issue.pull_request ? "pull request body" : "issue body");
    }

    const search = await graphql(
      "query($q:String!){search(query:$q,type:DISCUSSION,first:100){nodes{... on Discussion{id url body author{__typename login} authorAssociation comments(first:100){nodes{id url body author{__typename login} authorAssociation}}}}}}",
      { q: `repo:${repo} updated:>=${cutoff.slice(0, 10)}` },
    );
    for (const discussion of search.search.nodes || []) {
      await patchDiscussion(discussion, "discussion body");
      for (const comment of discussion.comments?.nodes || []) {
        await scanComment("discussion comment", comment, () => deleteDiscussionComment(comment.id));
      }
    }
  }

  async function patchDiscussion(discussion, kind) {
    if (shouldSkip(discussion)) return;
    const { hits, safe } = redact(discussion.body);
    record(kind, discussion, discussion.html_url || discussion.url, hits, discussion.body);
    if (safe === null) return;
    if (!dryRun) {
      await graphql("mutation($id:ID!,$body:String!){updateDiscussion(input:{discussionId:$id,body:$body}){discussion{id}}}", {
        id: discussion.node_id || discussion.id,
        body: safe,
      });
    }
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
