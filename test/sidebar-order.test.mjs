/**
 * Unified sidebar row order: one atomic insertion beside a sibling, with pin groups fixed,
 * references kept as distinct rows, and hidden rows retained for later views.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FIXED_NODES } from "../src/constants.js";
import { ROUTES } from "../src/index.js";
import { applySidebarRowMove, normalizeSidebarOrder, parseSidebarRowKey, sidebarRowKey } from "../src/domain/sidebar-order.js";
import { SIDEBAR_SORTS, defaultSettings, mergeSettings, normalizeSettings } from "../src/domain/settings.js";

const ROOT = FIXED_NODES.root;
const ROUTE = ROUTES["POST /sidebar/order"];

function fixture() {
  const tree = {
    revision: 4,
    nodes: {
      [ROOT]: { id: ROOT, parent: "" },
      [FIXED_NODES.ungrouped]: { id: FIXED_NODES.ungrouped, fixed: true, parent: ROOT },
      "f-a": { id: "f-a", kind: "folder", type: "folder", name: "Alpha", parent: ROOT },
      "w-m": { id: "w-m", kind: "workspace", type: "workspace", workspaceId: "m", parent: ROOT },
      "s-z": { id: "s-z", kind: "shortcut", shortcutKind: "folder", targetId: "f-a", parent: ROOT },
      "s-s": { id: "s-s", kind: "shortcut", shortcutKind: "session", targetId: "p", parent: ROOT },
      "f-child": { id: "f-child", kind: "folder", type: "folder", name: "Child", parent: "f-a" },
    },
    children: {
      [ROOT]: [FIXED_NODES.ungrouped, "f-a", "w-m", "s-z", "s-s"],
      "f-a": ["f-child"],
      "f-child": [],
      "w-m": [],
      "s-z": [],
      "s-s": [],
    },
    pins: { "f-a": 101 },
    sessionHome: { p: "f-a", b: ROOT, c: ROOT, arch: ROOT },
    rowOrder: {},
  };
  const sessions = [
    { id: "p", pinned: true, home: "f-a", activityAt: 100 },
    { id: "b", home: ROOT, activityAt: 300 },
    { id: "c", home: ROOT, activityAt: 500 },
    { id: "arch", home: ROOT, activityAt: 400, archived: true },
  ];
  return { tree, sessions };
}

const move = (draft, tree, sessions, input) => applySidebarRowMove(draft, { parent: ROOT, ...input }, tree, sessions);

test("row keys parse only node and session identities with a non-empty id", () => {
  assert.equal(sidebarRowKey("node", "s-z"), "node:s-z");
  assert.equal(sidebarRowKey("session", "b"), "session:b");
  assert.deepEqual(parseSidebarRowKey("node:s-z"), { type: "node", id: "s-z" });
  for (const bad of ["", "node:", ":id", "folder:x", null, 3]) assert.equal(parseSidebarRowKey(bad), null);
  assert.deepEqual(normalizeSidebarOrder({ [ROOT]: ["node:f-a", "node:f-a", "bad", 7, "session:b"] }), { [ROOT]: ["node:f-a", "session:b"] });
});

test("a mixed insertion moves only the dragged row and keeps pins, references and hidden rows", () => {
  const { tree, sessions } = fixture();
  const draft = { ...structuredClone(tree) };
  const before = structuredClone(draft);
  const result = move(draft, tree, sessions, { item: "session:b", target: "node:w-m", position: "before" });
  const expected = ["node:f-a", "node:s-s", "session:b", "node:w-m", "node:s-z", "session:c", "session:arch"];
  assert.deepEqual(result.order, expected);
  assert.deepEqual(draft.rowOrder, { [ROOT]: expected });
  assert.ok(result.order.includes("session:arch"), "the archived row keeps its saved place");
  const { rowOrder: _rowOrder, ...afterRest } = draft;
  const { rowOrder: _beforeOrder, ...beforeRest } = before;
  assert.deepEqual(afterRest, beforeRest, "placement, shortcuts, pins and legacy order fields are untouched");
});

test("a session shortcut is a separate row from its target and can reorder without changing its target", () => {
  const { tree, sessions } = fixture();
  const draft = { ...structuredClone(tree), rowOrder: {} };
  const result = move(draft, tree, sessions, { item: "node:s-s", target: "node:f-a", position: "before" });
  assert.deepEqual(result.order.slice(0, 2), ["node:s-s", "node:f-a"]);
  assert.equal(draft.rowOrder[ROOT].filter((key) => key === "node:s-s").length, 1);
  assert.equal(draft.nodes["s-s"].targetId, "p");
  assert.deepEqual(draft.sessionHome, tree.sessionHome);
  assert.deepEqual(draft.pins, tree.pins);
});

test("pinned and unpinned rows never cross, even when both belong to the same parent", () => {
  const { tree, sessions } = fixture();
  const draft = { ...structuredClone(tree) };
  assert.throws(() => move(draft, tree, sessions, { item: "node:w-m", target: "node:f-a", position: "before" }), /pinned and unpinned/);
  assert.deepEqual(draft.rowOrder, {});
  const result = move(draft, tree, sessions, { item: "node:f-a", target: "node:s-s", position: "after" });
  assert.deepEqual(result.order.slice(0, 2), ["node:s-s", "node:f-a"]);
});

test("invalid, fixed and cross-parent rows are refused before touching the order", () => {
  const { tree, sessions } = fixture();
  const invalid = [
    { item: FIXED_NODES.ungrouped, target: "node:w-m", position: "after" },
    { item: "node:w-m", target: FIXED_NODES.ungrouped, position: "before" },
    { item: "session:c", target: "node:f-child", position: "before" },
    { item: "node:w-m", target: "node:w-m", position: "before" },
    { item: "node:w-m", target: "node:s-z", position: "inside" },
    { item: "session:missing", target: "node:w-m", position: "before" },
  ];
  for (const input of invalid) {
    const draft = { ...structuredClone(tree), rowOrder: { [ROOT]: ["node:w-m"] } };
    assert.throws(() => move(draft, tree, sessions, input), (error) => error.code === "bad-request");
    assert.deepEqual(draft.rowOrder, { [ROOT]: ["node:w-m"] });
  }
});

test("newcomers join the front of their own pin group without disturbing the saved arrangement", () => {
  const { tree, sessions } = fixture();
  tree.nodes["f-new"] = { id: "f-new", kind: "folder", type: "folder", name: "New", parent: ROOT };
  tree.children[ROOT].unshift("f-new");
  tree.children["f-new"] = [];
  const draft = { ...structuredClone(tree), rowOrder: { [ROOT]: ["node:f-a", "node:w-m", "node:s-z"] } };
  const result = move(draft, tree, sessions, { item: "node:w-m", target: "node:s-z", position: "after" });
  assert.deepEqual(result.order, [
    "node:s-s", "node:f-a",
    "node:f-new", "session:c", "session:arch", "session:b", "node:s-z", "node:w-m",
  ]);
});

function fakeApi() {
  const { tree, sessions } = fixture();
  const state = { revision: 4, tree, sessions, mutations: 0 };
  return {
    state,
    reader: {
      async snapshot() {
        return { tree: structuredClone(state.tree), sessions: structuredClone(state.sessions) };
      },
    },
    documents: {
      tree: {
        async mutate(fn, expected) {
          assert.equal(expected, 4);
          state.mutations += 1;
          const draft = structuredClone(state.tree);
          fn(draft);
          state.tree = draft;
          state.revision += 1;
          return { revision: state.revision };
        },
      },
    },
  };
}

test("POST /sidebar/order persists one revision and refuses a stale snapshot", async () => {
  const api = fakeApi();
  const result = await ROUTE(api, { body: { parent: ROOT, item: "session:b", target: "node:w-m", position: "before", revision: 4 }, headers: {} });
  assert.equal(result.revision, 5);
  assert.equal(api.state.mutations, 1);
  assert.deepEqual(api.state.tree.rowOrder[ROOT].slice(0, 4), ["node:f-a", "node:s-s", "session:b", "node:w-m"]);
  await assert.rejects(
    () => ROUTE(api, { body: { parent: ROOT, item: "session:b", target: "node:w-m", position: "after", revision: 3 }, headers: {} }),
    (error) => error.code === "revision-conflict",
  );
  assert.equal(api.state.mutations, 1);
});

test("sidebar sort is normalized in settings and preserved by unrelated patches", () => {
  assert.equal(defaultSettings().shell.sidebar.sort, "default");
  assert.deepEqual([...SIDEBAR_SORTS], ["default", "name", "created", "custom"]);
  for (const sort of SIDEBAR_SORTS) {
    assert.equal(normalizeSettings({ shell: { sidebar: { sort } } }).shell.sidebar.sort, sort);
  }
  for (const bad of ["manual", "", true, 1, null]) {
    assert.equal(normalizeSettings({ shell: { sidebar: { sort: bad } } }).shell.sidebar.sort, "default");
  }
  const merged = mergeSettings(defaultSettings(), { shell: { sidebar: { sort: "custom" } } });
  assert.equal(merged.shell.sidebar.sort, "custom");
  assert.equal(merged.shell.sidebar.layout, "tree");
  assert.equal(merged.shell.sidebar.archive, "hide");
});
