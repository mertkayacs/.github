import fs from "node:fs";

const apiRoot = "https://api.github.com";
const trustedAssociations = new Set(["OWNER", "MEMBER"]);

export const CLAIM_INTENTS = [
  "/claim",
  "i'd like to work on",
  "i would like to work on",
  "can i work on",
  "could i work on",
  "i'd like to take",
  "i'll take this",
  "i will take this",
  "assign this to me",
  "assign me",
  "please assign",
  "claiming this",
  "i want to work on",
];

export const UNCLAIM_INTENTS = [
  "/unclaim",
  "unassign me",
  "i can't continue",
  "i can no longer work on",
];

function normalized(text) {
  return String(text || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
}

function includesIntent(body, intents) {
  const text = normalized(body);
  return intents.some((intent) => {
    if (!intent.startsWith("/")) return text.includes(intent);
    return new RegExp(`(^|\\s|program files\\/git)${intent.replace("/", "\\/")}(?=$|\\s|[.,!?])`).test(text);
  });
}

export function detectIntent(body) {
  if (includesIntent(body, UNCLAIM_INTENTS)) return "unclaim";
  if (includesIntent(body, CLAIM_INTENTS)) return "claim";
  return null;
}

function parseList(value) {
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function isBot(user) {
  return user?.type === "Bot" || String(user?.login || "").endsWith("[bot]");
}

function loginOf(value) {
  return value?.user?.login || value?.login || "";
}

function hasEligibleLabel(issue) {
  const labels = (issue.labels || []).map((label) => normalized(typeof label === "string" ? label : label.name));
  return labels.includes("good first issue") || labels.includes("help wanted");
}

function pullRequestFromEvent(event) {
  const candidate = event?.source?.issue || event?.source?.pull_request || event?.source;
  if (!candidate) return null;
  if (!candidate.pull_request && !String(candidate.html_url || "").includes("/pull/")) return null;
  return candidate;
}

function isOpenOrMerged(pullRequest) {
  return pullRequest?.state === "open" || Boolean(pullRequest?.merged_at || pullRequest?.pull_request?.merged_at);
}

function repositoryOf(pullRequest) {
  const apiMatch = String(pullRequest?.repository_url || "").match(/\/repos\/([^/]+\/[^/]+)$/);
  if (apiMatch) return apiMatch[1];
  try {
    const parts = new URL(pullRequest.html_url).pathname.split("/").filter(Boolean);
    if (parts.length >= 4 && parts[2] === "pull") return `${parts[0]}/${parts[1]}`;
  } catch {
    // No usable URL, so the pull request repository stays unknown.
  }
  return null;
}

// A cross-reference only means the issue was mentioned somewhere in the pull
// request thread. It blocks a claim only when the pull request description
// uses a GitHub closing keyword for this issue, e.g. "Fixes #7" in the same
// repository or "Closes owner/repo#7" from another repository. A bare "#7"
// in another repository refers to that repository's issue, not this one.
function closesIssue(pullRequest, repo, issueNumber) {
  const body = String(pullRequest?.body || "");
  const pullRequestRepo = repositoryOf(pullRequest);
  const pattern = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:\s*:\s*|\s+)(?:https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)|([\w.-]+)\/([\w.-]+)#(\d+)|#(\d+))(?![\w-])/gi;
  for (const match of body.matchAll(pattern)) {
    const referencedRepo = match[1] ? `${match[1]}/${match[2]}` : match[4] ? `${match[4]}/${match[5]}` : pullRequestRepo;
    const referencedNumber = Number(match[3] || match[6] || match[7]);
    if (referencedNumber !== issueNumber) continue;
    if (!referencedRepo || normalized(referencedRepo) === normalized(repo)) return true;
  }
  return false;
}

function issueLink(issue) {
  let name = `#${issue.number}`;
  try {
    const parts = new URL(issue.html_url).pathname.split("/").filter(Boolean);
    if (parts.length >= 4) name = `${parts[0]}/${parts[1]}#${issue.number}`;
  } catch {
    // Keep the issue number when the API did not return a usable HTML URL.
  }
  return `[${name}](${issue.html_url})`;
}

function numericEnv(value, fallback, name, allowZero = false) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || (allowZero ? number < 0 : number <= 0)) {
    throw new Error(`${name} must be ${allowZero ? "zero or greater" : "greater than zero"}`);
  }
  return number;
}

export async function handleEvent(payload, env = process.env, fetchImpl = globalThis.fetch, now = new Date()) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const dryRun = env.DRY_RUN === "1";
  const limit = numericEnv(env.LIMIT, 2, "LIMIT", true);
  const hours = numericEnv(env.HOURS, 48, "HOURS");
  const owners = parseList(env.OWNERS || "mertkayacs,EschatiaLabs");
  const maintainers = new Set(parseList(env.MAINTAINERS || "mertkayacs,demirciberk").map(normalized));
  const ruleStart = new Date(env.RULE_START || "2026-12-12T00:00:00Z");
  const currentTime = new Date(now);

  if (!repo) throw new Error("GITHUB_REPOSITORY is required");
  if (!env.GITHUB_STEP_SUMMARY) throw new Error("GITHUB_STEP_SUMMARY is required");
  if (Number.isNaN(ruleStart.getTime())) throw new Error("RULE_START must be an ISO timestamp");
  if (Number.isNaN(currentTime.getTime())) throw new Error("now must be a valid timestamp");

  const record = (message) => {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- **claims** ${message}\n`);
  };

  const request = async (path, options = {}) => {
    const response = await fetchImpl(path.startsWith("http") ? path : `${apiRoot}${path}`, {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.headers || {}),
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub API ${response.status} for ${options.method || "GET"} ${path}`);
    }
    return response;
  };

  const api = async (path, options = {}) => {
    const response = await request(path, options);
    if (response.status === 204) return null;
    return response.json();
  };

  const list = async (path) => {
    const items = [];
    let url = path;
    for (let page = 0; url && page < 100; page++) {
      const response = await request(url);
      items.push(...await response.json());
      url = response.headers?.get?.("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] || null;
      if (url && !url.startsWith(`${apiRoot}/`)) url = null;
    }
    return items;
  };

  const mutate = async (method, path, body, description) => {
    record(`${dryRun ? "would " : ""}${description}`);
    if (dryRun) return null;
    return api(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
    });
  };

  const postComment = (issueNumber, body, description) => mutate(
    "POST",
    `/repos/${repo}/issues/${issueNumber}/comments`,
    { body },
    description,
  );

  const timeline = (issueNumber) => list(`/repos/${repo}/issues/${issueNumber}/timeline?per_page=100`);
  const comments = (issueNumber) => list(`/repos/${repo}/issues/${issueNumber}/comments?per_page=100`);

  const markerExists = async (issueNumber, marker, knownComments) => {
    const issueComments = knownComments || await comments(issueNumber);
    return issueComments.some((comment) => isBot(comment.user) && String(comment.body || "").includes(marker));
  };

  if (eventName === "issue_comment") {
    if (payload.action !== "created") return false;
    const issue = payload.issue || {};
    const comment = payload.comment || {};
    const login = loginOf(comment.user || comment);
    const loginKey = normalized(login);

    if (issue.pull_request || issue.state !== "open" || isBot(comment.user) || maintainers.has(loginKey)) return false;
    if (trustedAssociations.has(comment.author_association)) return false;
    if (!hasEligibleLabel(issue)) return false;

    const intent = detectIntent(comment.body);
    if (!intent) return false;
    const assignedToCommenter = (issue.assignees || []).some((assignee) => normalized(assignee.login) === loginKey);

    if (intent === "unclaim") {
      if (!assignedToCommenter) return false;
      await mutate(
        "DELETE",
        `/repos/${repo}/issues/${issue.number}/assignees`,
        { assignees: [login] },
        `unassigned @${login} from ${repo}#${issue.number}`,
      );
      await postComment(
        issue.number,
        `Unassigned you, @${login}. Thanks for letting us know.`,
        `replied to @${login} on ${repo}#${issue.number}`,
      );
      return true;
    }

    if (assignedToCommenter) return false;
    const otherAssignee = (issue.assignees || []).find((assignee) => normalized(assignee.login) !== loginKey);
    const takenMarker = `<!-- claims:taken:${loginKey} -->`;
    const freeIssues = `https://github.com/${repo}/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22%2C%22help+wanted%22`;

    if (otherAssignee) {
      if (await markerExists(issue.number, takenMarker)) return false;
      await postComment(
        issue.number,
        `This issue is already assigned to @${otherAssignee.login}. Please choose an [unassigned issue](${freeIssues}).\n\n${takenMarker}`,
        `told @${login} that ${repo}#${issue.number} is assigned`,
      );
      return true;
    }

    const events = await timeline(issue.number);
    const candidates = events
      .filter((event) => event.event === "cross-referenced")
      .map(pullRequestFromEvent)
      .filter((pullRequest) => pullRequest?.state === "open" && normalized(loginOf(pullRequest)) !== loginKey);
    let existingPullRequest;
    for (const candidate of candidates) {
      let pullRequest = candidate;
      // Timeline events normally carry the description. Fetch it only when
      // the event omitted the body, so a closing pull request still counts.
      if (pullRequest.body === undefined) {
        const pullRequestRepo = repositoryOf(pullRequest);
        if (pullRequestRepo && pullRequest.number) {
          try {
            pullRequest = { ...pullRequest, ...await api(`/repos/${pullRequestRepo}/pulls/${pullRequest.number}`) };
          } catch {
            // Without a description there is no closing keyword to block on.
          }
        }
      }
      if (closesIssue(pullRequest, repo, issue.number)) {
        existingPullRequest = pullRequest;
        break;
      }
    }

    if (existingPullRequest) {
      if (await markerExists(issue.number, takenMarker)) return false;
      const pullRequestLogin = loginOf(existingPullRequest) || "another contributor";
      await postComment(
        issue.number,
        `This issue already has [an open pull request (#${existingPullRequest.number})](${existingPullRequest.html_url}) by @${pullRequestLogin}. Please choose an [unassigned issue](${freeIssues}).\n\n${takenMarker}`,
        `told @${login} about pull request #${existingPullRequest.number}`,
      );
      return true;
    }

    const qualifiers = owners.map((owner) => `user:${owner}`).join(" ");
    const query = `is:issue is:open assignee:${login} ${qualifiers}`.trim();
    const search = await api(`/search/issues?q=${encodeURIComponent(query)}&per_page=100`);
    if (search.total_count >= limit) {
      const links = (search.items || []).map(issueLink).join(", ");
      await postComment(
        issue.number,
        `You already have ${search.total_count} open assignments${links ? `: ${links}` : ""}. Please finish one or comment \`/unclaim\` on one before claiming another.`,
        `told @${login} that the assignment limit is reached`,
      );
      return true;
    }

    await mutate(
      "POST",
      `/repos/${repo}/issues/${issue.number}/assignees`,
      { assignees: [login] },
      `assigned @${login} to ${repo}#${issue.number}`,
    );
    await postComment(
      issue.number,
      `Assigned to you, thanks @${login}. Please open a pull request (a draft is fine) within ${hours} hours, or the issue goes back to the pool. Comment \`/unclaim\` if you can't finish it.`,
      `confirmed the assignment on ${repo}#${issue.number}`,
    );
    return true;
  }

  if (!["schedule", "workflow_dispatch"].includes(eventName)) return false;

  let acted = false;
  const issues = await list(`/repos/${repo}/issues?state=open&per_page=100`);
  for (const issue of issues) {
    if (issue.pull_request || !(issue.assignees || []).length) continue;
    const events = await timeline(issue.number);
    let issueComments;
    const getIssueComments = async () => {
      issueComments ??= await comments(issue.number);
      return issueComments;
    };

    for (const assignee of issue.assignees) {
      const login = assignee.login;
      const loginKey = normalized(login);
      if (!login || isBot(assignee) || maintainers.has(loginKey)) continue;

      const assignedAt = events
        .filter((event) => event.event === "assigned" && normalized(event.assignee?.login) === loginKey)
        .map((event) => new Date(event.created_at))
        .filter((date) => !Number.isNaN(date.getTime()))
        .sort((left, right) => right - left)[0];
      if (!assignedAt) continue;

      const keptByPullRequest = events
        .filter((event) => ["cross-referenced", "connected"].includes(event.event))
        .map(pullRequestFromEvent)
        .some((pullRequest) => normalized(loginOf(pullRequest)) === loginKey && isOpenOrMerged(pullRequest));
      if (keptByPullRequest) continue;

      const effectiveStart = new Date(Math.max(assignedAt.getTime(), ruleStart.getTime()));
      const deadline = new Date(effectiveStart.getTime() + hours * 60 * 60 * 1000);
      const assignmentKey = assignedAt.toISOString();

      if (currentTime >= deadline) {
        const marker = `<!-- claims:released:${loginKey}:${assignmentKey} -->`;
        if (await markerExists(issue.number, marker, await getIssueComments())) continue;
        await mutate(
          "DELETE",
          `/repos/${repo}/issues/${issue.number}/assignees`,
          { assignees: [login] },
          `released @${login} from ${repo}#${issue.number}`,
        );
        await postComment(
          issue.number,
          `@${login}, the claim window has passed, so this issue is free again. You are welcome to claim it later.\n\n${marker}`,
          `posted the release note on ${repo}#${issue.number}`,
        );
        acted = true;
        continue;
      }

      const reminderAt = new Date(deadline.getTime() - 12 * 60 * 60 * 1000);
      if (currentTime >= reminderAt) {
        const marker = `<!-- claims:reminder:${loginKey}:${assignmentKey} -->`;
        if (await markerExists(issue.number, marker, await getIssueComments())) continue;
        await postComment(
          issue.number,
          `@${login}, 12 hours left to open a pull request for this issue, a draft is fine.\n\n${marker}`,
          `reminded @${login} on ${repo}#${issue.number}`,
        );
        acted = true;
      }
    }
  }
  return acted;
}

async function main() {
  try {
    let payload = {};
    if (process.env.GITHUB_EVENT_PATH) {
      payload = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    }
    await handleEvent(payload, process.env, globalThis.fetch);
  } catch (error) {
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- **claims** failed: ${error.message}\n`);
    }
    console.error("claims failed:", error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
