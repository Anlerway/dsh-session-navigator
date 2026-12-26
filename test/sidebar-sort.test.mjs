/**
 * Sidebar sort modes share one atomic row order: auto modes only project it, search and the flat
 * list stay on their established order, and pinned/fixed rows never leave their group.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const ROOT = FIXED_NODES.root;
const FIXED = FIXED_NODES.ungrouped;
const BOX = "box";
const { test: client } = loadClientBundle({ expose: ["sidebarRowsOf"] });

function fixture() {
  const tree = {
    revision: 4,
    nodes: {
      [ROOT]: { id: ROOT, parent: "" },
      [FIXED]: { id: FIXED, kind: "ungrouped", fixed: true, parent: ROOT },
      [BOX]: { id: BOX, kind: "folder", name: "Box", parent: ROOT, createdAt: 250 },
      "f-z": { id: "f-z", kind: "folder", name: "Zulu folder", parent: BOX, createdAt: 200 },
      "f-a": { id: "f-a", kind: "folder", name: "Alpha folder", parent: BOX, createdAt: 500 },
      "f-child": { id: "f-child", kind: "folder", name: "Child", parent: "f-a", createdAt: 80 },
      "w-m": { id: "w-m", kind: "workspace", name: "Middle work", workspaceId: "m", parent: BOX },
      "s-z": { id: "s-z", kind: "shortcut", shortcutKind: "folder", targetId: "f-z", name: "Delta link", parent: BOX },
      "s-s": { id: "s-s", kind: "shortcut", shortcutKind: "session", targetId: "p", name: "Charlie shortcut", parent: BOX, createdAt: 900 },
    },
    children: {
      [ROOT]: [FIXED, BOX],
      [FIXED]: [],
      [BOX]: ["f-z", "f-a", "w-m", "s-z", "s-s"],
      "f-z": [],
      "f-a": ["f-child"],
      "f-child": [],
      "w-m": [],
      "s-z": [],
      "s-s": [],
    },
    pins: { "f-a": 101 },
    rowOrder: {
      [BOX]: ["session:c", "node:w-m", "node:f-a", "session:arch", "node:f-z"],
    },
  };
  const workspaces = [{ id: "m", name: "Middle work", createdAt: "2026-01-01T00:00:00.000Z" }];
  const sessions = [
    { id: "p", title: "Bravo pinned", pinned: true, home: BOX, activityAt: 100, createdAt: 1000 },
    { id: "c", title: "Echo session", home: BOX, activityAt: 500, createdAt: 600 },
    { id: "b", title: "Foxtrot session", home: BOX, activityAt: 300, createdAt: 300 },
    { id: "arch", title: "Hidden archived", home: BOX, activityAt: 400, createdAt: 700, archived: true },
  ];
  return { data: { tree, workspaces, sessions }, dshStatuses: new Map() };
}

const ids = (source, patch = {}) => client.sidebarRowsOf({
  ...source,
  layout: "tree",
  archive: "hide",
  query: "",
  sortMode: "default",
  openIds: new Set([ROOT, BOX]),
  ...patch,
}).map((row) => row.id);

test("default remains the established tree walk and list stays flat regardless of sort mode", () => {
  assert.deepEqual(ids(fixture()), [FIXED, BOX, "f-z", "f-a", "w-m", "s-z", "s-s", "p", "c", "b"]);
  const list = ids(fixture(), { layout: "list", sortMode: "name" });
  assert.deepEqual(list, ids(fixture(), { layout: "list", sortMode: "default" }));
  assert.ok(!list.includes(BOX) && !list.includes("f-z"), "the flat list remains sessions only");
});

test("name order mixes folders, workspaces, shortcuts and sessions inside the same container", () => {
  assert.deepEqual(ids(fixture(), { sortMode: "name" }), [
    FIXED, BOX, "f-a", "p", "s-s", "s-z", "c", "b", "w-m", "f-z",
  ]);
});

test("created order is newest first, uses workspace timestamps, and leaves timeless rows last", () => {
  assert.deepEqual(ids(fixture(), { sortMode: "created" }), [
    FIXED, BOX, "p", "s-s", "f-a", "w-m", "c", "b", "f-z", "s-z",
  ]);
});

test("custom order restores the saved arrangement, fronts newcomers per pin group and keeps hidden slots", () => {
  assert.deepEqual(ids(fixture(), { sortMode: "custom" }), [
    FIXED, BOX, "s-s", "p", "f-a", "s-z", "b", "c", "w-m", "f-z",
  ]);
  assert.deepEqual(ids(fixture(), { sortMode: "custom", archive: "all" }), [
    FIXED, BOX, "s-s", "p", "f-a", "s-z", "b", "c", "w-m", "arch", "f-z",
  ]);
});

test("a shortcut and its pinned target session remain distinct rows in every order", () => {
  const rows = client.sidebarRowsOf({
    ...fixture(), layout: "tree", archive: "all", query: "", sortMode: "custom", openIds: new Set([ROOT, BOX]),
  });
  const shortcut = rows.find((row) => row.id === "s-s");
  const target = rows.find((row) => row.id === "p");
  assert.equal(shortcut.rowKey, "node:s-s");
  assert.equal(target.rowKey, "session:p");
  assert.equal(shortcut.targetId, "p");
  assert.equal(shortcut.pinned, true);
  assert.equal(target.pinned, true);
  assert.notEqual(shortcut, target);
});

test("automatic modes never rewrite manual order; returning to custom restores it", () => {
  const fixtureState = fixture();
  const snapshot = JSON.stringify(fixtureState.data.tree.rowOrder);
  const before = ids(fixtureState, { sortMode: "custom" });
  for (const sortMode of ["default", "name", "created"]) ids(fixtureState, { sortMode });
  assert.equal(JSON.stringify(fixtureState.data.tree.rowOrder), snapshot);
  assert.deepEqual(ids(fixtureState, { sortMode: "custom" }), before);
});

test("search disables auto sorting so off-screen matches cannot imply a different row order", () => {
  const base = ids(fixture(), { query: "session" });
  assert.deepEqual(base, [BOX, "c", "b"]);
  for (const sortMode of ["name", "created", "custom"]) {
    assert.deepEqual(ids(fixture(), { query: "session", sortMode }), base);
  }
});
