import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAIM_INTENTS, UNCLAIM_INTENTS, detectIntent, handleEvent } from "./claims.mjs";

function env(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claims-"));
  const summary = path.join(dir, "summary.md");
  fs.writeFileSync(summary, "");
  return {
    GITHUB_REPOSITORY: "acme/project",
    GITHUB_EVENT_NAME: "issue_comment",
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_TOKEN: "test",
    DRY_RUN: "0",
    LIMIT: "2",
    HOURS: "48",
    RULE_START: "2026-12-12T00:00:00Z",
    OWNERS: "acme,widgets",
    MAINTAINERS: "owner,maintainer",
    ...overrides,
  };
}

function payload(body, overrides = {}) {
  return {
    action: "created",
    issue: {
      number: 7,
      state: "open",
      labels: [{ name: "good first issue" }],
      assignees: [],
      ...(overrides.issue || {}),
    },
    comment: {
      body,
      author_association: "NONE",
      user: { login: "alice", type: "User" },
      ...(overrides.comment || {}),
    },
  };
}

function mockFetch(calls, handler = () => ({})) {
  return async (url, options = {}) => {
    const method = options.method || "GET";
    const parsed = new URL(url);
    calls.push({ url: parsed, method, options });
    const result = await handler(parsed, method, options);
    const status = result?.status || 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: result?.headers || new Headers(),
      json: async () => result?.body ?? result ?? {},
    };
  };
}

function standardHandler({ timeline = [], comments = [], search = { total_count: 0, items: [] }, issues = [] } = {}) {
  return (url, method) => {
    if (method === "GET" && url.pathname === "/search/issues") return search;
    if (method === "GET" && url.pathname.endsWith("/timeline")) return timeline;
    if (method === "GET" && url.pathname.endsWith("/comments")) return comments;
    if (method === "GET" && url.pathname === "/repos/acme/project/issues") return issues;
    return {};
  };
}

function requestBody(call) {
  return JSON.parse(call.options.body);
}

test("detects every claim and unclaim intent without matching negatives", () => {
  for (const phrase of CLAIM_INTENTS) {
    assert.equal(detectIntent(`  ${phrase.toUpperCase()}!  `), "claim", phrase);
  }
  for (const phrase of UNCLAIM_INTENTS) {
    assert.equal(detectIntent(`Please, ${phrase}.`), "unclaim", phrase);
  }
  // Git Bash on Windows rewrites a leading slash into its install path.
  assert.equal(detectIntent("C:/Program Files/Git/claim"), "claim");
  assert.equal(detectIntent("C:/Program Files/Git/unclaim"), "unclaim");
  assert.equal(detectIntent("see docs/claim"), null);
  for (const body of ["I can't work on this", "Could you clarify the expected result?", "Is anyone assigned?"]) {
    assert.equal(detectIntent(body), null, body);
  }
});

test("gates claims by label", async () => {
  const calls = [];
  const acted = await handleEvent(
    payload("/claim", { issue: { labels: [{ name: "bug" }] } }),
    env(),
    mockFetch(calls),
  );
  assert.equal(acted, false);
  assert.equal(calls.length, 0);
});

test("skips maintainers, trusted members, and bots", async () => {
  const cases = [
    payload("/claim", { comment: { user: { login: "maintainer", type: "User" } } }),
    payload("/claim", { comment: { author_association: "MEMBER" } }),
    payload("/claim", { comment: { user: { login: "helper[bot]", type: "Bot" } } }),
  ];
  for (const item of cases) {
    const calls = [];
    assert.equal(await handleEvent(item, env(), mockFetch(calls)), false);
    assert.equal(calls.length, 0);
  }
});

test("replies once when an issue is assigned to someone else", async () => {
  const calls = [];
  await handleEvent(
    payload("I would like to work on this", { issue: { assignees: [{ login: "bob", type: "User" }] } }),
    env(),
    mockFetch(calls, standardHandler()),
  );

  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.ok(reply);
  assert.match(requestBody(reply).body, /already assigned to @bob/);
  assert.match(requestBody(reply).body, /claims:taken:alice/);
  assert.match(requestBody(reply).body, /no%3Aassignee/);
  assert.ok(!calls.some((call) => call.url.pathname.endsWith("/assignees")));
});

function crossReferencedPullRequest(overrides = {}) {
  return [{
    event: "cross-referenced",
    source: {
      issue: {
        number: 19,
        state: "open",
        html_url: "https://github.com/acme/project/pull/19",
        pull_request: {},
        user: { login: "bob" },
        ...overrides,
      },
    },
  }];
}

test("replies with an existing open pull request by another contributor", async () => {
  const calls = [];
  const timeline = crossReferencedPullRequest({ body: "Fixes #7" });
  await handleEvent(payload("/claim"), env(), mockFetch(calls, standardHandler({ timeline })));

  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.match(requestBody(reply).body, /pull request \(#19\).*@bob/);
  assert.ok(!calls.some((call) => call.url.pathname === "/search/issues"));
  assert.ok(!calls.some((call) => call.url.pathname.endsWith("/assignees")));
});

test("a plain mention in an open pull request does not block a claim", async () => {
  const bodies = [
    "Related to #7, follow-up work",
    "Fixes #8 and mentions #7",
    "Fixes acme/other#7",
  ];
  for (const body of bodies) {
    const calls = [];
    const timeline = crossReferencedPullRequest({ body });
    const acted = await handleEvent(payload("/claim"), env(), mockFetch(calls, standardHandler({ timeline })));
    assert.equal(acted, true, body);
    const assignment = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/assignees"));
    assert.deepEqual(requestBody(assignment), { assignees: ["alice"] }, body);
  }
});

test("a mention from another repository does not block a claim", async () => {
  const calls = [];
  const timeline = crossReferencedPullRequest({
    html_url: "https://github.com/widgets/other/pull/19",
    body: "Suggested acme/project#7 as a follow-up. Fixes #7 in this repository.",
  });
  const acted = await handleEvent(payload("/claim"), env(), mockFetch(calls, standardHandler({ timeline })));

  assert.equal(acted, true);
  const assignment = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/assignees"));
  assert.deepEqual(requestBody(assignment), { assignees: ["alice"] });
});

test("closing keywords for this issue block a claim, including cross-repository", async () => {
  const cases = [
    { body: "closed: #7" },
    { body: "Resolves https://github.com/acme/project/issues/7" },
    {
      html_url: "https://github.com/widgets/other/pull/19",
      body: "Closes acme/project#7",
    },
  ];
  for (const overrides of cases) {
    const calls = [];
    const timeline = crossReferencedPullRequest(overrides);
    await handleEvent(payload("/claim"), env(), mockFetch(calls, standardHandler({ timeline })));
    const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
    assert.match(requestBody(reply).body, /pull request \(#19\).*@bob/, overrides.body);
    assert.ok(!calls.some((call) => call.url.pathname.endsWith("/assignees")), overrides.body);
  }
});

test("fetches the description when the timeline event omits it", async () => {
  const calls = [];
  const timeline = crossReferencedPullRequest();
  const handler = (url, method) => {
    if (method === "GET" && url.pathname === "/repos/acme/project/pulls/19") return { body: { body: "Fixes #7" } };
    return standardHandler({ timeline })(url, method);
  };
  await handleEvent(payload("/claim"), env(), mockFetch(calls, handler));

  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.match(requestBody(reply).body, /pull request \(#19\).*@bob/);
  assert.ok(!calls.some((call) => call.url.pathname.endsWith("/assignees")));
});

test("enforces the cross-owner assignment limit with one search", async () => {
  const calls = [];
  const search = {
    total_count: 2,
    items: [
      { number: 3, html_url: "https://github.com/acme/one/issues/3" },
      { number: 9, html_url: "https://github.com/widgets/two/issues/9" },
    ],
  };
  await handleEvent(payload("please assign this to me"), env(), mockFetch(calls, standardHandler({ search })));

  const searches = calls.filter((call) => call.url.pathname === "/search/issues");
  assert.equal(searches.length, 1);
  assert.equal(searches[0].url.searchParams.get("q"), "is:issue is:open assignee:alice user:acme user:widgets");
  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.match(requestBody(reply).body, /acme\/one#3/);
  assert.match(requestBody(reply).body, /widgets\/two#9/);
  assert.match(requestBody(reply).body, /`\/unclaim`/);
  assert.ok(!calls.some((call) => call.url.pathname.endsWith("/assignees")));
});

test("assigns an eligible commenter and confirms the deadline", async () => {
  const calls = [];
  const acted = await handleEvent(payload("Can I work on this?"), env(), mockFetch(calls, standardHandler()));
  assert.equal(acted, true);

  const assignment = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/assignees"));
  assert.deepEqual(requestBody(assignment), { assignees: ["alice"] });
  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.equal(
    requestBody(reply).body,
    "Assigned to you, thanks @alice. Please open a pull request (a draft is fine) within 48 hours, or the issue goes back to the pool. Comment `/unclaim` if you can't finish it.",
  );
});

test("unclaims for the assignee and ignores a stranger", async () => {
  const assignedIssue = { assignees: [{ login: "alice", type: "User" }] };
  const calls = [];
  assert.equal(await handleEvent(
    payload("/unclaim", { issue: assignedIssue }),
    env(),
    mockFetch(calls, standardHandler()),
  ), true);
  const removal = calls.find((call) => call.method === "DELETE" && call.url.pathname.endsWith("/assignees"));
  assert.deepEqual(requestBody(removal), { assignees: ["alice"] });
  assert.match(requestBody(calls.find((call) => call.method === "POST")).body, /Unassigned you/);

  const strangerCalls = [];
  assert.equal(await handleEvent(
    payload("unassign me", { issue: { assignees: [{ login: "bob", type: "User" }] } }),
    env(),
    mockFetch(strangerCalls),
  ), false);
  assert.equal(strangerCalls.length, 0);
});

function sweepIssue(assignees = [{ login: "alice", type: "User" }]) {
  return { number: 7, state: "open", assignees };
}

function assignedEvent(createdAt = "2026-12-12T00:00:00Z") {
  return { event: "assigned", created_at: createdAt, assignee: { login: "alice" } };
}

test("posts the reminder at 36 hours", async () => {
  const calls = [];
  const config = env({ GITHUB_EVENT_NAME: "schedule" });
  const acted = await handleEvent(
    {},
    config,
    mockFetch(calls, standardHandler({ issues: [sweepIssue()], timeline: [assignedEvent()] })),
    new Date("2026-12-13T12:00:00Z"),
  );
  assert.equal(acted, true);
  const writes = calls.filter((call) => call.method !== "GET");
  assert.equal(writes.length, 1);
  assert.match(requestBody(writes[0]).body, /12 hours left/);
  assert.match(requestBody(writes[0]).body, /claims:reminder:alice:2026-12-12T00:00:00.000Z/);
});

test("releases the claim at 48 hours", async () => {
  const calls = [];
  const acted = await handleEvent(
    {},
    env({ GITHUB_EVENT_NAME: "schedule" }),
    mockFetch(calls, standardHandler({ issues: [sweepIssue()], timeline: [assignedEvent()] })),
    new Date("2026-12-14T00:00:00Z"),
  );
  assert.equal(acted, true);
  assert.ok(calls.some((call) => call.method === "DELETE" && call.url.pathname.endsWith("/assignees")));
  const reply = calls.find((call) => call.method === "POST" && call.url.pathname.endsWith("/comments"));
  assert.match(requestBody(reply).body, /free again/);
  assert.match(requestBody(reply).body, /claims:released:alice:2026-12-12T00:00:00.000Z/);
});

test("uses rule_start as the beginning of the grace window", async () => {
  const calls = [];
  const acted = await handleEvent(
    {},
    env({ GITHUB_EVENT_NAME: "schedule" }),
    mockFetch(calls, standardHandler({
      issues: [sweepIssue()],
      timeline: [assignedEvent("2026-12-10T00:00:00Z")],
    })),
    new Date("2026-12-13T11:59:59Z"),
  );
  assert.equal(acted, false);
  assert.ok(!calls.some((call) => call.method !== "GET"));
});

test("an open or merged pull request by the assignee keeps the claim", async () => {
  const pullRequests = [
    { state: "open", pull_request: {} },
    { state: "closed", pull_request: { merged_at: "2026-12-12T10:00:00Z" } },
  ];
  for (const pullRequest of pullRequests) {
    const calls = [];
    const timeline = [
      assignedEvent(),
      {
        event: "connected",
        source: { issue: { number: 22, html_url: "https://github.com/acme/project/pull/22", user: { login: "alice" }, ...pullRequest } },
      },
    ];
    const acted = await handleEvent(
      {},
      env({ GITHUB_EVENT_NAME: "schedule" }),
      mockFetch(calls, standardHandler({ issues: [sweepIssue()], timeline })),
      new Date("2026-12-15T00:00:00Z"),
    );
    assert.equal(acted, false);
    assert.ok(!calls.some((call) => call.method !== "GET"));
  }
});

test("hidden markers prevent duplicate conflict and reminder replies", async () => {
  const takenCalls = [];
  const takenMarker = "<!-- claims:taken:alice -->";
  const botComment = (body) => ({ body, user: { login: "github-actions[bot]", type: "Bot" } });
  assert.equal(await handleEvent(
    payload("/claim", { issue: { assignees: [{ login: "bob", type: "User" }] } }),
    env(),
    mockFetch(takenCalls, standardHandler({ comments: [botComment(takenMarker)] })),
  ), false);
  assert.ok(!takenCalls.some((call) => call.method !== "GET"));

  const reminderCalls = [];
  const reminderMarker = "<!-- claims:reminder:alice:2026-12-12T00:00:00.000Z -->";
  assert.equal(await handleEvent(
    {},
    env({ GITHUB_EVENT_NAME: "schedule" }),
    mockFetch(reminderCalls, standardHandler({
      issues: [sweepIssue()],
      timeline: [assignedEvent()],
      comments: [botComment(reminderMarker)],
    })),
    new Date("2026-12-13T12:00:00Z"),
  ), false);
  assert.ok(!reminderCalls.some((call) => call.method !== "GET"));
});

test("dry run records actions without API writes", async () => {
  const calls = [];
  const config = env({ DRY_RUN: "1" });
  const acted = await handleEvent(payload("/claim"), config, mockFetch(calls, standardHandler()));
  assert.equal(acted, true);
  assert.ok(calls.every((call) => call.method === "GET"));
  const summary = fs.readFileSync(config.GITHUB_STEP_SUMMARY, "utf8");
  assert.match(summary, /would assigned @alice/);
  assert.match(summary, /would confirmed the assignment/);
});

test("sweep pagination follows next links for issues and timelines", async () => {
  const calls = [];
  const fetchImpl = mockFetch(calls, (url, method) => {
    if (method !== "GET") return {};
    if (url.pathname === "/repos/acme/project/issues") {
      if (url.searchParams.has("page")) return [];
      return {
        body: [],
        headers: new Headers({ Link: `<https://api.github.com/repos/acme/project/issues?state=open&per_page=100&page=2>; rel="next"` }),
      };
    }
    return [];
  });
  await handleEvent({}, env({ GITHUB_EVENT_NAME: "schedule" }), fetchImpl, new Date("2026-12-12T00:00:00Z"));
  assert.equal(calls.filter((call) => call.url.pathname === "/repos/acme/project/issues").length, 2);
});

test("sweep skips maintainer and bot assignees", async () => {
  const calls = [];
  const issues = [sweepIssue([
    { login: "maintainer", type: "User" },
    { login: "helper[bot]", type: "Bot" },
  ])];
  await handleEvent(
    {},
    env({ GITHUB_EVENT_NAME: "schedule" }),
    mockFetch(calls, standardHandler({ issues, timeline: [] })),
    new Date("2026-12-15T00:00:00Z"),
  );
  assert.ok(!calls.some((call) => call.method !== "GET"));
});
