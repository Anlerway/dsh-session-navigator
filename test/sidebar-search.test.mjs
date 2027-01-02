/**
 * Sidebar search: folders and Workspaces are results in their own right, not only a way to the
 * sessions under them. Both layouts read one predicate, so the tree and the flat list agree.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: [
    "sidebarRowsOf", "SidebarRow", "sidebarPlainTitle", "sidebarQueryRanges", "sidebarMarkedText",
    "sidebarReadableSnippet", "sidebarLeadingMatch", "sidebarHighlightedSnippet", "sidebarContentHitOf",
    "sidebarSearchResultsOf", "SidebarSearchResult", "SidebarSearchSkeleton",
    "searchResultKindOf", "searchResultPriorityOf", "searchResultsByPriority",
  ],
});

const ROOT = FIXED_NODES.root;
const NOW = 10_000_000;

function fixture() {
  const nodes = {
    [ROOT]: { id: ROOT, parent: "" },
    [FIXED_NODES.all]: { id: FIXED_NODES.all, kind: "all", fixed: true, parent: ROOT },
    [FIXED_NODES.trash]: { id: FIXED_NODES.trash, kind: "trash", fixed: true, parent: ROOT },
    "w-lib": {
      id: "w-lib",
      type: "workspace",
      kind: "workspace",
      name: "Library",
      path: "C:\\work\\library",
      workspaceId: "lib",
      homeWorkspaceId: "lib",
      parent: ROOT,
      accepts: {},
    },
    "f-drafts": {
      id: "f-drafts",
      type: "folder",
      kind: "folder",
      name: "Drafts",
      parent: "w-lib",
      accepts: {},
    },
    "w-other": {
      id: "w-other",
      type: "workspace",
      kind: "workspace",
      name: "Other",
      path: "C:\\work\\other",
      workspaceId: "other",
      homeWorkspaceId: "other",
      parent: ROOT,
      accepts: {},
    },
    "s-drafts": {
      id: "s-drafts",
      kind: "shortcut",
      shortcutKind: "folder",
      targetId: "f-drafts",
      ref: "f-drafts",
      parent: ROOT,
    },
  };
  const children = {
    [ROOT]: ["w-lib", "w-other", "s-drafts"],
    "w-lib": ["f-drafts"],
    "f-drafts": [],
    "w-other": [],
  };
  const sessions = [
    { id: "s-alpha", title: "Alpha notes", home: "f-drafts", activityAt: 5_000_000 },
    { id: "s-beta", title: "Beta notes", home: "w-other", activityAt: 6_000_000 },
  ];
  return { tree: { nodes, children }, sessions };
}

function rowsOf(patch) {
  return api.sidebarRowsOf({
    data: fixture(),
    dshStatuses: null,
    query: "",
    layout: "tree",
    archive: "hide",
    openIds: new Set([ROOT]),
    now: NOW,
    ...patch,
  });
}

const idsOf = (rows) => rows.map((row) => row.id);

test("a search finds a Workspace by its own name", () => {
  const rows = rowsOf({ query: "library" });
  assert.deepEqual(idsOf(rows), ["w-lib"]);
  assert.equal(rows[0].type, "node");
  assert.equal(rows[0].title, "Library");
});

test("a search finds a folder by name and keeps its ancestors", () => {
  const rows = rowsOf({ query: "drafts" });
  assert.deepEqual(idsOf(rows), ["w-lib", "f-drafts", "s-drafts"]);
  assert.equal(rows[1].type, "node");
  assert.equal(rows[1].title, "Drafts");
});

test("a search matches the directory a container stands for", () => {
  const rows = rowsOf({ query: "c:\\work\\library" });
  assert.deepEqual(idsOf(rows), ["w-lib"]);
});

test("a session match still draws the folder and Workspace holding it", () => {
  const rows = rowsOf({ query: "alpha" });
  assert.deepEqual(idsOf(rows), ["w-lib", "f-drafts", "s-alpha"]);
  assert.equal(rows[2].type, "session");
});

test("all-sessions and the bin are never search results", () => {
  const rows = rowsOf({ query: "所有" });
  assert.deepEqual(idsOf(rows), []);
});

test("the flat list leads with matching containers and marks them for a reveal", () => {
  const rows = rowsOf({ query: "library", layout: "list" });
  assert.deepEqual(idsOf(rows), ["w-lib"]);
  assert.equal(rows[0].type, "node");
  assert.equal(rows[0].depth, 0);
  assert.equal(rows[0].reveal, true);
});

test("a flat shortcut result keeps its jump-to-target press", () => {
  const rows = rowsOf({ query: "drafts", layout: "list" });
  const shortcut = rows.find((row) => row.id === "s-drafts");
  assert.equal(shortcut?.type, "node");
  assert.equal(shortcut.reveal, undefined);
});

test("a session-only match in the flat list adds no container rows", () => {
  const rows = rowsOf({ query: "alpha", layout: "list" });
  assert.deepEqual(idsOf(rows), ["s-alpha"]);
  assert.equal(rows[0].type, "session");
});

test("the flat list without a query is still sessions only", () => {
  const rows = rowsOf({ layout: "list" });
  assert.deepEqual(idsOf(rows).sort(), ["s-alpha", "s-beta"]);
  assert.equal(rows.every((row) => row.type === "session"), true);
});

test("a flat container row sends its press to the tree, not to a hidden branch", () => {
  const calls = [];
  const element = api.SidebarRow({
    row: { type: "node", id: "f-drafts", title: "Drafts", kind: "folder", count: 1, reveal: true },
    depth: 0,
    onToggle: (id) => calls.push("toggle:" + id),
    onReveal: (id) => calls.push("reveal:" + id),
    trigger: () => null,
  });
  element.props.onClick();
  assert.deepEqual(calls, ["reveal:f-drafts"]);
});

test("local search reads tags and notes in both layouts and respects visibility filters", () => {
  const data = contentFixture();
  const alpha = data.sessions.find((session) => session.id === "s-alpha");
  const body = data.sessions.find((session) => session.id === "s-body-only");
  alpha.tags = ["Launch", "Priority"];
  alpha.note = "First follow-up note";
  body.tags = ["Research"];
  body.note = "Follow the launch checklist";
  data.sessions.find((session) => session.id === "s-archived").tags = ["secret"];
  data.sessions.find((session) => session.id === "s-blank").tags = ["secret"];
  data.sessions.find((session) => session.id === "s-child").tags = ["secret"];
  const rowsOfData = (patch) => api.sidebarRowsOf({
    data, dshStatuses: null, query: "", layout: "list", archive: "hide", openIds: new Set([ROOT]), now: NOW, ...patch,
  });
  assert.deepEqual(idsOf(rowsOfData({ query: "LAUNCH" })), ["s-alpha", "s-body-only"], "a tag and a note both match case-insensitively");
  assert.deepEqual(idsOf(rowsOfData({ query: "priority" })), ["s-alpha"], "a non-title tag match enters the flat list");
  assert.deepEqual(idsOf(rowsOfData({ query: "checklist" })), ["s-body-only"], "a note-only match enters the flat list");
  const tree = rowsOfData({ query: "priority", layout: "tree", openIds: new Set([ROOT, "w-lib", "f-drafts"]) });
  assert.equal(tree.find((row) => row.id === "s-alpha")?.matches, true, "the tree layout shares the same predicate");
  assert.deepEqual(idsOf(rowsOfData({ query: "secret" })), [], "blank, subagent and archived matches stay hidden");
  assert.deepEqual(idsOf(rowsOfData({ query: "secret", archive: "all" })), ["s-archived"]);
  assert.deepEqual(idsOf(rowsOfData({ query: "secret", archive: "only" })), ["s-archived"]);
});

// ── Content search: official hits join the rail's own results ──────────────────────────────

test("each matching tag, the note, and official content each get their own highlighted row", () => {
  const data = contentFixture();
  const alpha = data.sessions.find((session) => session.id === "s-alpha");
  const body = data.sessions.find((session) => session.id === "s-body-only");
  alpha.tags = ["Launch", "Priority", "later"];
  alpha.note = "First follow-up note";
  body.tags = ["Research"];
  body.note = "Follow   the   launch checklist";
  data.sessions.push({ id: "s-content", title: "Gamma docs", home: "w-other", workspaceTitle: "Other", activityAt: 3_000_000 });
  const rows = api.sidebarSearchResultsOf({
    data, dshStatuses: null, query: "launch", layout: "tree", archive: "hide",
    openIds: new Set([ROOT]), now: NOW,
    contentItems: [
      contentHit("s-alpha", { match: { field: "prompt", snippet: "official alpha launch", highlights: [{ start: 15, end: 21 }] } }),
      contentHit("s-body-only", { match: { field: "response", snippet: "official beta launch", highlights: [{ start: 13, end: 19 }] } }),
      contentHit("s-content", { match: { field: "response", snippet: "official gamma launch", highlights: [{ start: 14, end: 20 }] } }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.id), ["s-alpha", "s-body-only", "s-alpha", "s-body-only", "s-content"], "tags precede notes, and both precede official content; one kind keeps its previous relative order");
  assert.deepEqual(rows.map((row) => row.field), ["tags", "note", "prompt", "response", "response"]);
  assert.equal(new Set(rows.map((row) => row.rowKey)).size, rows.length, "every separate hit needs its own stable key");
  assert.equal(rows[0].snippet, "Launch", "only the matching tag is evidence, not the whole tag list");
  assert.deepEqual(rows[0].highlights, [{ start: 0, end: 6 }]);
  assert.equal(rows[0].contentMatch, undefined, "a tag row is not a body hit");
  assert.equal(Object.hasOwn(rows[0], "jump"), false, "a tag row opens the session without pretending to locate a message");
  assert.equal(rows[2].field, "prompt");
  assert.equal(rows[2].snippet, "official alpha launch");
  assert.equal(rows[2].source, "content");
  assert.equal(rows[2].contentMatch, true);
  assert.deepEqual(rows[2].jump, { seq: 3, field: "prompt" }, "the body row carries the official jump target");
  assert.equal(rows[1].snippet, "Follow   the   launch checklist", "the raw note keeps offsets for the shared excerpt mapper");
  assert.deepEqual(rows[1].highlights, [{ start: 15, end: 21 }]);
  assert.equal(rows[1].contentMatch, undefined);
  assert.equal(Object.hasOwn(rows[1], "jump"), false);
  assert.equal(rows[3].field, "response");
  assert.equal(rows[3].source, "content");
  assert.deepEqual(rows[3].highlights, [{ start: 13, end: 19 }]);
  assert.equal(rows[4].field, "response");
  assert.equal(rows[4].source, "content");
  const tagResult = api.SidebarSearchResult({ result: rows[0], query: "launch", activeId: "", onActivate() {} });
  const tagCapsule = byClass(tagResult, "se-sbtree-result-tag")[0];
  assert.equal(textOf(tagCapsule), "Launch");
  assert.deepEqual(markTexts(tagCapsule), ["Launch"]);
  assert.equal(byClass(tagResult, "se-sbtree-result-snippet").length, 0, "the matched tag is evidence, not a plain excerpt");
  assert.equal(byClass(tagResult, "se-sbtree-result-workspace").length, 0);
  assert.equal(byClass(tagResult, "se-sbtree-result-source").length, 0, "a tag value replaces the generic type badge");
  assert.equal(tagResult.props.className.includes("is-source-tags"), true);
  const noteResult = api.SidebarSearchResult({ result: rows[1], query: "launch", activeId: "", onActivate() {} });
  assert.equal(textOf(byClass(noteResult, "se-sbtree-result-snippet")[0]), "Follow the launch checklist", "note whitespace collapses like content excerpts");
  assert.deepEqual(markTexts(byClass(noteResult, "se-sbtree-result-snippet")[0]), ["launch"]);
  assert.equal(textOf(byClass(noteResult, "se-sbtree-result-source")[0]), "备注", "a note hit is labeled separately from tags and content");
  assert.equal(noteResult.props.className.includes("is-source-note"), true);
});

test("one session can surface its title, several tags, its note and a body reply as distinct hits", () => {
  const data = contentFixture();
  const alpha = data.sessions.find((session) => session.id === "s-alpha");
  alpha.title = "Launch plans";
  alpha.tags = ["Launch", "Pre-launch", "Priority"];
  alpha.note = "Plan the launch";
  const rows = resultsOf({
    data, query: "launch",
    contentItems: [contentHit("s-alpha", { match: { field: "response", seq: 9, snippet: "reply to launch", highlights: [{ start: 9, end: 15 }] } })],
  });
  assert.deepEqual(rows.map((row) => row.field), [undefined, "tags", "tags", "note", "response"]);
  assert.deepEqual(rows.slice(1).map((row) => row.snippet), ["Launch", "Pre-launch", "Plan the launch", "reply to launch"]);
  assert.equal(new Set(rows.map((row) => row.rowKey)).size, 5);
  for (const metadata of rows.slice(1, 4)) {
    assert.equal(metadata.contentMatch, undefined);
    assert.equal(Object.hasOwn(metadata, "jump"), false);
  }
  assert.deepEqual(rows[4].jump, { seq: 9, field: "response" });
  const render = (result) => api.SidebarSearchResult({ result, query: "launch", activeId: "", onActivate() {} });
  const title = render(rows[0]);
  assert.equal(title.props.className.includes("has-source"), false, "a title keeps its plain highlighted heading");
  assert.equal(byClass(title, "se-sbtree-result-source").length, 0);
  assert.equal(byClass(title, "se-sbtree-result-workspace").length, 1);
  assert.deepEqual(markTexts(byClass(title, "se-sbtree-result-title")[0]), ["Launch"]);
  const typed = rows.slice(1).map(render);
  assert.deepEqual(typed.map((row) => byClass(row, "se-sbtree-result-source").map(textOf)[0] ?? ""), ["", "", "备注", "内容"], "only notes and official session content carry a type badge; content stays concise");
  assert.deepEqual(typed.slice(0, 2).map((row) => textOf(byClass(row, "se-sbtree-result-tag")[0])), ["Launch", "Pre-launch"]);
  assert.deepEqual(typed.slice(0, 2).map((row) => markTexts(byClass(row, "se-sbtree-result-tag")[0])), [["Launch"], ["launch"]]);
  assert.deepEqual(typed.map((row) => ["tags", "note", "content"].find((kind) => row.props.className.includes("is-source-" + kind))), ["tags", "tags", "note", "content"]);
  for (const row of typed) {
    assert.equal(row.props.className.includes("has-source"), true);
    assert.equal(row.props["data-se-resultid"], "s-alpha");
  }
  assert.deepEqual(markTexts(byClass(typed[2], "se-sbtree-result-snippet")[0]), ["launch"]);
  assert.deepEqual(markTexts(byClass(typed[3], "se-sbtree-result-snippet")[0]), ["launch"]);
});


const textOf = (node) => {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return textOf(node.children);
};
const collect = (node, match, out = []) => {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) { for (const child of node) collect(child, match, out); return out; }
  if (typeof node !== "object") return out;
  if (match(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, match, out);
  return out;
};
const byClass = (node, name) => collect(node, (element) => String(element.props?.className ?? "").split(" ").includes(name));
const markTexts = (node) => collect(node, (element) => element.type === "mark").map(textOf);

function contentFixture() {
  const data = fixture();
  data.sessions = data.sessions.map((session) => ({ ...session, workspaceTitle: session.id === "s-alpha" ? "Library" : "Other" }));
  data.sessions.push(
    { id: "s-body-only", title: "Beta notes", home: "w-other", workspaceTitle: "Other", activityAt: 4_000_000 },
    { id: "s-archived", title: "Old alpha", home: "w-other", workspaceTitle: "Other", archived: true },
    { id: "s-blank", title: "alpha blank", home: "w-other", blank: true },
    { id: "s-child", title: "alpha child", home: "w-other", isSubagent: true, parentSession: "s-body-only" },
  );
  return data;
}

function resultsOf(patch = {}) {
  return api.sidebarSearchResultsOf({
    data: contentFixture(), dshStatuses: null, query: "alpha", layout: "tree", archive: "hide",
    openIds: new Set([ROOT]), now: NOW, contentItems: [], ...patch,
  });
}

const contentHit = (sessionId, patch = {}) => ({
  sessionId,
  match: { field: "prompt", seq: 3, time: 1700000000000, snippet: "alpha is discussed here", highlights: [{ start: 0, end: 5 }], ...patch.match },
  ...patch.hit,
});

test("official content hits sit beside a matching title and keep their own evidence", () => {
  const rows = resultsOf({
    contentItems: [
      { sessionId: "s-alpha", title: "Official title", match: { field: "response", snippet: "an alpha reply", highlights: [{ start: 3, end: 8 }] } },
      { sessionId: "s-alpha", title: "Duplicate", match: { field: "prompt", snippet: "duplicate", highlights: [] } },
      contentHit("s-body-only", { hit: { title: "Official beta" } }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.id), ["s-alpha", "s-alpha", "s-body-only"]);
  assert.equal(rows[0].title, "Alpha notes", "the local title keeps priority");
  assert.equal(rows[0].workspaceTitle, "Library");
  assert.equal(rows[0].field, undefined, "the title row keeps its plain local presentation");
  assert.equal(rows[0].snippet, undefined);
  assert.equal(rows[0].source, undefined);
  assert.equal(rows[0].contentMatch, undefined);
  assert.equal(rows[0].rowKey, "session:s-alpha:title");
  assert.equal(rows[1].title, "Alpha notes");
  assert.equal(rows[1].workspaceTitle, "Library");
  assert.equal(rows[1].field, "response");
  assert.equal(rows[1].snippet, "an alpha reply", "the first official hit for a session wins");
  assert.deepEqual(rows[1].highlights, [{ start: 3, end: 8 }]);
  assert.equal(rows[1].source, "content");
  assert.equal(rows[1].contentMatch, true);
  assert.equal(rows[1].rowKey, "session:s-alpha:content");
  assert.equal(rows[2].title, "Beta notes", "a content-only row uses the session's own title");
  assert.equal(rows[2].source, "content");
  assert.equal(rows[2].workspaceTitle, "Other");
  assert.equal(rows[2].depth, 0);
});

test("content hits cannot resurrect blank, subagent, archived, or unknown sessions", () => {
  const items = ["s-block", "s-blank", "s-child", "s-archived", "s-missing"].map((id) => contentHit(id));
  assert.deepEqual(resultsOf({ query: "phrase", contentItems: items }).map((row) => row.id), []);
  const all = resultsOf({ archive: "all", contentItems: items });
  assert.equal(all.some((row) => row.id === "s-blank" || row.id === "s-child" || row.id === "s-missing"), false);
  assert.equal(all.find((row) => row.id === "s-archived")?.archived, true);
  const only = resultsOf({ archive: "only", contentItems: items });
  assert.equal(only.some((row) => row.id === "s-archived"), true);
  assert.equal(only.some((row) => row.id === "s-alpha"), false);
});

test("an id-only local row borrows the official title while an alias keeps its own", () => {
  const data = contentFixture();
  data.tree.nodes["ref-beta"] = { id: "ref-beta", kind: "shortcut", shortcutKind: "session", targetId: "s-body-only", name: "Beta launch notes", parent: ROOT, accepts: {} };
  data.tree.children[ROOT].push("ref-beta");
  const raw = data.sessions.find((session) => session.id === "s-alpha");
  raw.title = "s-alpha";
  raw.displayTitle = "";
  raw.workspaceTitle = "other";
  const rows = api.sidebarSearchResultsOf({
    data, dshStatuses: null, query: "beta", layout: "tree", archive: "hide", openIds: new Set([ROOT]), now: NOW,
    contentItems: [
      { sessionId: "ref-beta", match: { field: "prompt", snippet: "alpha launch", highlights: [] } },
      { sessionId: "s-body-only", title: "Official beta title", match: { field: "prompt", snippet: "beta launch", highlights: [] } },
    ],
  });
  // beta launch notes hits both the shortcut label and its target title; the target is in list only through that title.
  const shortcutTitle = rows.find((row) => row.id === "ref-beta" && row.field === undefined);
  assert.equal(shortcutTitle?.title, "Beta launch notes", "the alias title is its own hit");
  assert.equal(shortcutTitle?.contentMatch, undefined);
  const shortcut = rows.find((row) => row.id === "ref-beta" && row.field === "prompt");
  assert.equal(shortcut?.title, "Beta launch notes", "a session alias is not overwritten by an official title");
  assert.equal(shortcut?.field, "prompt");
  assert.equal(shortcut?.workspaceTitle, "Other");
  assert.equal(shortcut?.source, "content");
  assert.equal(rows.filter((row) => row.id === "ref-beta" && row.contentMatch === true).length, 1, "the shortcut and its real session share one body row");
  const alpha = api.sidebarSearchResultsOf({
    data, dshStatuses: null, query: "s-alpha", layout: "tree", archive: "hide", openIds: new Set([ROOT]), now: NOW,
    contentItems: [{ sessionId: "s-alpha", title: "Official fallback title", match: { field: "prompt", snippet: "s-alpha", highlights: [] } }],
  }).find((row) => row.id === "s-alpha" && row.contentMatch === true);
  assert.equal(alpha?.title, "Official fallback title");
  assert.equal(alpha?.workspaceTitle, "other", "a content-only row keeps the session's own workspace label");
});

test("local container results stay ahead of content-only sessions", () => {
  const rows = resultsOf({ query: "library", contentItems: [contentHit("s-body-only")] });
  assert.equal(rows[0].id, "w-lib");
  assert.equal(rows[0].type, "node");
  assert.equal(rows[0].contentMatch, undefined);
  assert.equal(rows[1].id, "s-body-only");
  assert.deepEqual(resultsOf({ query: "   ", contentItems: [contentHit("s-body-only")] }), []);
});

test("search evidence ranks globally and keeps its relative order inside one rank", () => {
  const original = [
    { type: "session", id: "content", field: "response", snippet: "alpha" },
    { type: "session", id: "note", field: "note", snippet: "alpha" },
    { type: "node", id: "session-ref", shortcut: true, shortcutKind: "session", title: "Alpha" },
    { type: "session", id: "tag", field: "tags", snippet: "alpha" },
    { type: "node", id: "folder-ref", shortcut: true, shortcutKind: "folder", presentationKind: "folder" },
    { type: "node", id: "workspace-ref", shortcut: true, shortcutKind: "workspace", presentationKind: "workspace" },
    { type: "session", id: "title", title: "Alpha" },
    { type: "node", id: "plain-folder", kind: "folder" },
    { type: "node", id: "real-workspace", kind: "workspace" },
    { type: "session", id: "content-2", contentMatch: true, field: "tool-call", snippet: "alpha" },
  ];
  const before = idsOf(original);
  const ranked = api.searchResultsByPriority(original);
  assert.deepEqual(idsOf(ranked), ["folder-ref", "plain-folder", "workspace-ref", "real-workspace", "session-ref", "title", "tag", "note", "content", "content-2"]);
  assert.deepEqual(ranked.map(api.searchResultKindOf), ["folder", "folder", "workspace", "workspace", "title", "title", "tags", "note", "content", "content"]);
  assert.deepEqual(ranked.map(api.searchResultPriorityOf), [0, 0, 1, 1, 2, 2, 3, 4, 5, 5]);
  assert.deepEqual(idsOf(original), before, "sorting never reorders the caller's array");
  assert.deepEqual(api.searchResultsByPriority(null), []);
});

test("sidebar search puts folders, workspaces, titles, tags, notes and content in that order", () => {
  const data = contentFixture();
  data.tree.nodes["f-drafts"].name = "alpha folder";
  data.tree.nodes["w-lib"].name = "alpha workspace";
  data.tree.nodes["w-other"].name = "Elsewhere";
  const alpha = data.sessions.find((session) => session.id === "s-alpha");
  Object.assign(alpha, { title: "Title alpha", displayTitle: "Title alpha", tags: [], note: "", home: "w-other", activityAt: 7_000_000 });
  data.sessions.push(
    { id: "s-tag", title: "Tag bearer", tags: ["alpha-tag"], home: "w-other", workspaceTitle: "Other", activityAt: 8_000_000 },
    { id: "s-note", title: "Note bearer", note: "alpha note", home: "w-other", workspaceTitle: "Other", activityAt: 9_000_000 },
  );
  const rows = resultsOf({ data, contentItems: [contentHit("s-body-only")] });
  // The old order put the workspace and folder first, then note/tag/title by activity, then content.
  assert.deepEqual(rows.map((row) => row.id), ["f-drafts", "s-drafts", "w-lib", "s-alpha", "s-tag", "s-note", "s-body-only"]);
  assert.deepEqual(rows.map(api.searchResultKindOf), ["folder", "folder", "workspace", "title", "tags", "note", "content"]);
});
test("official highlights are kept only when they address the returned excerpt", () => {
  const snippet = "0123456789";
  const row = api.sidebarContentHitOf({
    sessionId: "s-alpha",
    match: { field: "response", snippet, highlights: [
      { start: 0, end: 4 }, { start: -1, end: 2 }, { start: 2, end: 2 }, { start: 4, end: 2 },
      { start: 7, end: 11 }, { start: 1.5, end: 3 }, { start: "2", end: 3 }, { start: 8, end: 10 },
    ] },
  }, contentFixture().sessions[0], "alpha");
  assert.deepEqual(row.highlights, [{ start: 0, end: 4 }, { start: 8, end: 10 }]);
  assert.equal(api.sidebarContentHitOf({ sessionId: "s-alpha", match: {} }, null, "alpha"), null);
  assert.equal(api.sidebarContentHitOf(null, contentFixture().sessions[0], "alpha"), null);
});

test("titles lose a leading Markdown marker and query ranges merge overlapping terms", () => {
  assert.equal(api.sidebarPlainTitle("  ## Release notes"), "Release notes");
  assert.equal(api.sidebarPlainTitle("- item"), "item");
  assert.equal(api.sidebarPlainTitle("> quoted"), "quoted");
  assert.equal(api.sidebarPlainTitle("C# notes"), "C# notes");
  assert.deepEqual(api.sidebarQueryRanges("Alpha alpha alphabet", "ALPHA beta"), [{ start: 0, end: 5 }, { start: 6, end: 11 }, { start: 12, end: 17 }]);
  assert.deepEqual(api.sidebarQueryRanges("alphalpha", "alpha alph"), [{ start: 0, end: 9 }], "overlapping terms are marked once");
  assert.deepEqual(api.sidebarQueryRanges("Alpha beta", '"alpha"'), [{ start: 0, end: 5 }]);
  assert.deepEqual(api.sidebarQueryRanges("İstanbul alpha", "alpha"), [], "a case fold that changes length does not shift marks");
});

test("excerpts collapse whitespace and move highlights through the displayed offsets", () => {
  const snippet = "intro      alpha tail";
  const node = api.sidebarHighlightedSnippet(snippet, [{ start: snippet.indexOf("alpha"), end: snippet.indexOf("alpha") + 5 }], "prompt");
  assert.equal(textOf(node), "intro alpha tail");
  assert.deepEqual(markTexts(node), ["alpha"]);
  const spanning = api.sidebarHighlightedSnippet("intro      beta tail", [{ start: 5, end: 15 }], "prompt");
  assert.deepEqual(markTexts(spanning), [" beta"], "a match including the whitespace run marks its single displayed space");
  assert.equal(textOf(spanning), "intro beta tail");
  const escaped = api.sidebarReadableSnippet("a\\nb\\u0041", "tool-call");
  assert.equal(escaped.text, "a bA");
  assert.equal(api.sidebarReadableSnippet("a\\nb", "prompt").text, "a\\nb");
  assert.deepEqual(markTexts(api.sidebarHighlightedSnippet("short", [{ start: 6, end: 8 }], "prompt")), []);
});

test("a long excerpt starts shortly before its best matched phrase and never splits a surrogate pair", () => {
  const snippet = "x".repeat(30) + "alpha beta gamma delta";
  const start = snippet.indexOf("alpha");
  const ranges = [{ start, end: start + 5 }, { start: start + 6, end: start + 10 }, { start: start + 11, end: start + 16 }];
  const node = api.sidebarHighlightedSnippet(snippet, ranges, "response");
  assert.equal(textOf(node), "…" + "x".repeat(16) + "alpha beta gamma delta", "only sixteen leading characters are kept");
  assert.deepEqual(markTexts(node), ["alpha", "beta", "gamma"]);
  assert.equal(api.sidebarLeadingMatch("alpha ... beta", [{ start: 0, end: 5 }, { start: 10, end: 14 }]), 0);
  const emoji = "a".repeat(15) + "😀" + "b".repeat(15) + "alpha";
  const cut = emoji.indexOf("alpha");
  const clipped = textOf(api.sidebarHighlightedSnippet(emoji, [{ start: cut, end: cut + 5 }], "prompt"));
  assert.equal(clipped.includes("😀"), true, "the emoji survives at the cut edge");
  assert.equal(clipped.includes("\uFFFD"), false);
});

test("a content result draws a marked title and highlighted excerpt, or the workspace for a title hit", () => {
  const result = {
    type: "session", id: "s-alpha", title: "# Alpha notes", dot: "", pinned: false, archived: false,
    workspaceTitle: "Library", field: "prompt", snippet: "intro      alpha tail", highlights: [{ start: 11, end: 16 }],
  };
  const calls = [];
  const element = api.SidebarSearchResult({ result, query: "alpha", activeId: "s-alpha", onActivate: (hit) => calls.push(hit) });
  const classes = element.props.className.split(" ");
  assert.equal(classes.includes("se-sbtree-result"), true);
  assert.equal(classes.includes("is-active"), true);
  assert.equal(element.props.role, "treeitem");
  assert.equal(element.props["aria-selected"], "true");
  assert.equal(textOf(byClass(element, "se-sbtree-result-title")[0]), "Alpha notes");
  assert.equal(textOf(byClass(element, "se-sbtree-result-snippet")[0]), "intro alpha tail");
  assert.deepEqual(markTexts(byClass(element, "se-sbtree-result-snippet")[0]), ["alpha"]);
  assert.deepEqual(markTexts(byClass(element, "se-sbtree-result-title")[0]), ["Alpha"]);
  assert.equal(byClass(element, "se-sbtree-result-workspace").length, 0);
  assert.equal(textOf(byClass(element, "se-sbtree-result-source")[0]), "内容");
  assert.equal(classes.includes("is-source-content"), true);
  assert.equal(classes.includes("has-source"), true);
  element.props.onClick();
  let prevented = 0;
  element.props.onKeyDown({ key: "Enter", preventDefault: () => { prevented += 1; } });
  element.props.onKeyDown({ key: " ", preventDefault: () => { prevented += 1; } });
  element.props.onKeyDown({ key: "Tab", preventDefault: () => { prevented += 1; } });
  assert.equal(calls.length, 3);
  assert.equal(calls[0], result);
  assert.equal(prevented, 2);
  const titleHit = api.SidebarSearchResult({
    result: { ...result, field: "title", snippet: "alpha from a title", highlights: [] }, query: "alpha", activeId: "", onActivate() {},
  });
  assert.equal(textOf(byClass(titleHit, "se-sbtree-result-workspace")[0]), "Library");
  assert.equal(byClass(titleHit, "se-sbtree-result-snippet").length, 0, "a title hit shows where the session lives, not an excerpt");
  assert.equal(byClass(titleHit, "se-sbtree-result-source").length, 0, "a title hit borrows no evidence label");
  assert.equal(titleHit.props["aria-selected"], "false");
});

test("result evidence keeps single-layer source washes and capsule labels without mixing state colours", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const declarations = (selector) => css.match(new RegExp(selector.replace(/\./g, "\\.") + "\\{([^}]*)\\}"))?.[1] ?? "";
  const row = declarations(".se-sbtree-result");
  assert.equal(/box-shadow|background-image|--se-result-kind/.test(row), false, "the base row keeps its native geometry and no outer card frame");
  const kinds = ["tags", "note", "content"].map((name) => declarations(".se-sbtree-result.is-source-" + name).match(/--se-result-kind:([^;]+)/)?.[1]);
  assert.equal(kinds.every(Boolean), true, "each source supplies its own colour");
  assert.equal(new Set(kinds).size, 3, "tags, notes and content use distinct colours");
  const wash = declarations(".se-sbtree-result.has-source");
  assert.match(wash, /background-color:color-mix\(in srgb,var\(--se-result-kind\) 7%,transparent\)/, "the pale source-coloured row wash is painted directly, not layered over a neutral state fill");
  assert.equal(/background-image|linear-gradient/.test(wash), false, "the wash has no second background layer");
  for (const state of [":hover", ".is-active"]) {
    const tinted = declarations(".se-sbtree-result.has-source" + state);
    assert.match(tinted, /background-color:color-mix\(in srgb,var\(--se-result-kind\)/, "hover and selection strengthen only the row's own source hue");
    assert.equal(/background-image|linear-gradient|interactive-bg-hover/.test(tinted), false, "no neutral hover fill bleeds through the source wash");
  }
  assert.equal(/box-shadow|border/.test(wash), false, "the wash needs no rail or card border");
  assert.match(declarations(".se-sbtree-result-meta"), /(?:^|;)color:var\(--se-accent\);/, "supporting text, including paths and excerpts, uses the theme colour");
  const snippet = declarations(".se-sbtree-result-snippet");
  assert.equal(/(?:^|;)color:/.test(snippet), false, "excerpts inherit the theme colour instead of overriding it with a muted colour");
  const source = declarations(".se-sbtree-result-source");
  assert.match(source, /border-radius:999px;/, "the source label is a capsule");
  assert.match(source, /background:color-mix\(in srgb,var\(--se-result-kind\)/, "the capsule carries the source colour");
  assert.match(source, /white-space:nowrap/, "the capsule never wraps");
  assert.equal(/box-shadow/.test(source), false, "the capsule has no floating shadow");
  const tag = declarations(".se-sbtree-result-tag");
  assert.match(tag, /border-radius:999px;/, "the matched tag value itself is a capsule");
  assert.match(tag, /background:color-mix\(in srgb,var\(--se-result-kind\)/, "the tag capsule carries the tag-source colour");
  assert.match(tag, /max-width:100%/, "a long tag is bounded by the row");
  assert.match(tag, /text-overflow:ellipsis/, "a long tag is shortened inside its capsule");
  assert.match(tag, /white-space:nowrap/, "a tag capsule never wraps");
  assert.equal(/box-shadow/.test(tag), false, "the tag capsule has no floating shadow");
});

test("a session shortcut highlights with its target and a container result keeps its path label", () => {
  const shortcut = api.SidebarSearchResult({
    result: { type: "node", id: "ref-beta", shortcutKind: "session", targetId: "s-body-only", title: "Beta launch", workspaceTitle: "Other", field: "response", snippet: "beta", highlights: [] },
    query: "beta", activeId: "s-body-only", onActivate() {},
  });
  assert.equal(shortcut.props.className.includes("is-active"), true);
  assert.equal(shortcut.props["aria-selected"], "true");
  assert.equal(textOf(byClass(shortcut, "se-sbtree-result-snippet")[0]), "beta");
  const folder = api.SidebarSearchResult({
    result: { type: "node", id: "f-drafts", title: "Drafts", shortcutKind: "folder", targetId: "f-drafts", path: "C:\\work\\Library\\Drafts", glyph: "folder", pinned: false, archived: false },
    query: "drafts", activeId: "s-body-only", onActivate() {},
  });
  assert.equal(folder.props.className.includes("is-node"), true);
  assert.equal(folder.props.className.includes("is-active"), false);
  assert.equal(textOf(byClass(folder, "se-sbtree-result-path")[0]), "C:\\work\\Library\\Drafts");
  assert.deepEqual(markTexts(byClass(folder, "se-sbtree-result-path")[0]), ["Drafts"]);
  const archived = api.SidebarSearchResult({
    result: { type: "session", id: "old", title: "Old", dot: "running", archived: true, workspaceTitle: "Other", field: "", pinned: false },
    query: "old", activeId: "", onActivate() {},
  });
  assert.equal(archived.props.className.includes("is-archived"), true);
  const leading = byClass(archived, "se-sbtree-result-leading")[0];
  assert.equal(leading.children.filter((child) => child !== null && child !== undefined).length, 0, "archived rows have no status dot");
  assert.equal(textOf(byClass(archived, "se-sbtree-result-workspace")[0]), "Other");
});

test("the pending placeholder is one dot and two skeleton bars", () => {
  const node = api.SidebarSearchSkeleton();
  assert.equal(node.props.className, "se-sbtree-skeletonrow");
  assert.equal(node.props["aria-hidden"], "true");
  assert.equal(byClass(node, "se-sbtree-skeletondot").length, 1);
  const bars = byClass(node, "se-sbtree-skeletonbars")[0];
  assert.equal(bars.children.length, 2);
  assert.equal(bars.children[1].props.className.includes("is-wide"), true);
});
