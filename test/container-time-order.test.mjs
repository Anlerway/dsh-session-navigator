/**
 * Container ordering by newest Session time, composed with the same latestTimes/containerAt
 * projection ContainerRow prints. Folders and workspaces each keep their own band; these are the
 * rows that can sit in one band.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({ expose: ["latestTimesOf", "containerAt", "orderContainersByTime"] });

const nodes = {
  root: { parent: "" },
  "w-a": { id: "w-a", parent: "root", type: "workspace" },
  "w-b": { id: "w-b", parent: "root", type: "workspace" },
  "w-empty": { id: "w-empty", parent: "root", type: "workspace" },
  "f-a": { id: "f-a", parent: "root", type: "folder", kind: "folder" },
  "f-b": { id: "f-b", parent: "root", type: "folder", kind: "folder" },
  "f-empty": { id: "f-empty", parent: "root", type: "folder", kind: "folder" },
  "s-ws": { id: "s-ws", kind: "shortcut", shortcutKind: "workspace", targetId: "b" },
};
const times = api.latestTimesOf(
  new Map([
    ["w-a", [{ at: 300 }]],
    ["f-a", [{ at: 900 }]],
    ["w-b", [{ at: 1000 }]],
    ["f-b", [{ at: 200 }]],
  ]),
  nodes,
);
const timeOf = (node) => api.containerAt(node.mapped?.openId ?? node.id, nodes, times, () => 0);
const ids = (list) => list.map((node) => node.id);

test("updated desc puts the folder or workspace with the newest Session first", () => {
  const folders = [nodes["f-b"], nodes["f-empty"], nodes["f-a"]];
  assert.deepEqual(ids(api.orderContainersByTime(folders, timeOf, "updated", "desc")), ["f-a", "f-b", "f-empty"]);
  const workspaces = [nodes["w-a"], nodes["w-empty"], nodes["w-b"]];
  assert.deepEqual(ids(api.orderContainersByTime(workspaces, timeOf, "updated", "desc")), ["w-b", "w-a", "w-empty"]);
  assert.deepEqual(folders, [nodes["f-b"], nodes["f-empty"], nodes["f-a"]], "the tree's candidate array is not reordered in place");
});

test("updated asc is exactly the reverse time order, including rows with no Session", () => {
  const rows = [nodes["f-b"], nodes["f-empty"], nodes["f-a"]];
  assert.deepEqual(ids(api.orderContainersByTime(rows, timeOf, "updated", "asc")), ["f-empty", "f-b", "f-a"]);
});

test("equal times keep the owner's tree order; other sorts are untouched", () => {
  const tied = nodes["w-a"];
  const same = new Map([["w-a", 500], ["w-b", 500]]);
  const at = (node) => same.get(node.id) ?? 0;
  assert.deepEqual(ids(api.orderContainersByTime([nodes["w-b"], tied], at, "updated", "desc")), ["w-b", "w-a"]);
  const input = [nodes["w-a"], nodes["w-b"]];
  assert.equal(api.orderContainersByTime(input, timeOf, "name", "asc"), input);
  assert.equal(api.orderContainersByTime(input, timeOf, "size", "desc"), input);
});

test("a shortcut is ordered by the target time it displays", () => {
  const shortcut = { id: "s-ws", mapped: { openId: "w-b" }, kind: "shortcut" };
  const ordered = api.orderContainersByTime([nodes["w-a"], shortcut], timeOf, "updated", "desc");
  assert.deepEqual(ids(ordered), ["s-ws", "w-a"]);
});
