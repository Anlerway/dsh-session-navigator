/**
 * Sidebar search: folders and Workspaces are results in their own right, not only a way to the
 * sessions under them. Both layouts read one predicate, so the tree and the flat list agree.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({ expose: ["sidebarRowsOf", "SidebarRow"] });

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
