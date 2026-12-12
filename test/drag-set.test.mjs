/**
 * A multi-select drag carries the whole check-set. A check-set is a flat list of
 * ids that look alike for sessions, folders and workspaces, and what a drop
 * target accepts differs per kind, so the set is split once before handover.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({ expose: ["splitDragIds"] });

const nodes = {
  "f-1": { id: "f-1", type: "folder", name: "文件夹" },
  "w-1": { id: "w-1", type: "workspace", name: "project" },
};
// A session id is opaque — never a prefix — so the index has to answer.
const sessionsById = new Map([["s-1", { id: "s-1" }], ["s-2", { id: "s-2" }]]);

test("the set is split by what the tree and the index say, not by the id", () => {
  const split = api.splitDragIds(["s-1", "f-1", "s-2", "w-1"], { nodes, sessionsById });
  assert.deepEqual(split.sessions, ["s-1", "s-2"]);
  assert.deepEqual(split.nodes, ["f-1", "w-1"]);
  // Containers first: a stable order is what makes a toast or a log readable.
  assert.deepEqual(split.ids, ["f-1", "w-1", "s-1", "s-2"]);
});

test("an id that nothing knows is dropped instead of being guessed at", () => {
  const split = api.splitDragIds(["s-1", "gone", "", null, undefined], { nodes, sessionsById });
  assert.deepEqual(split.ids, ["s-1"]);
  assert.deepEqual(split.nodes, []);
});

test("a duplicate id rides once", () => {
  const split = api.splitDragIds(["s-1", "f-1", "s-1", "f-1"], { nodes, sessionsById });
  assert.deepEqual(split.sessions, ["s-1"]);
  assert.deepEqual(split.nodes, ["f-1"]);
});

test("an id of a container never counts as a session, even when the index has it", () => {
  // A misplaced index is no reason to move a folder as a session: the tree is the authority on containers.
  const both = new Map([["f-1", { id: "f-1" }], ["s-1", { id: "s-1" }]]);
  const split = api.splitDragIds(["f-1", "s-1"], { nodes, sessionsById: both });
  assert.deepEqual(split.nodes, ["f-1"]);
  assert.deepEqual(split.sessions, ["s-1"]);
});

test("without a session index every non-container id is a session", () => {
  // A container-only list can drop the index, and the split must still be usable.
  const split = api.splitDragIds(["s-1", "f-1"], { nodes });
  assert.deepEqual(split.sessions, ["s-1"]);
  assert.deepEqual(split.nodes, ["f-1"]);
});

test("an empty set splits into an empty set", () => {
  assert.deepEqual(api.splitDragIds([], { nodes, sessionsById }), { ids: [], sessions: [], nodes: [] });
});
