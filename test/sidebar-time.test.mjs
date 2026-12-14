/**
 * Sidebar container rows print the newest Session beneath them (issue #7): the folding
 * rule, the shortcut rule and the row that draws it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: ["latestTimesOf", "containerAt", "activityAtOf", "timeLabelOf", "SidebarRow", "ContainerRow"],
});

function byClass(element, name) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const classes = String(node.props?.className ?? "").split(" ");
    if (classes.includes(name)) out.push(node);
    walk(node.props?.children ?? node.children);
  };
  walk(element);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children ?? node.children);
}

test("a container reads the newest Session anywhere under it", () => {
  const nodes = {
    root: { parent: "" },
    "w-a": { parent: "root" },
    "f-1": { parent: "w-a" },
    "f-2": { parent: "w-a" },
    "f-empty": { parent: "w-a" },
    "w-b": { parent: "root" },
  };
  const byHome = new Map([
    ["f-1", [{ at: 1000 }, { at: 5000 }]],
    ["f-2", [{ at: 4000 }]],
    ["w-b", [{ at: 200 }]],
    ["", [{ at: 9999 }]],
    ["missing", [{ at: 8888 }]],
  ]);
  const times = api.latestTimesOf(byHome, nodes);
  assert.equal(times.get("f-1"), 5000);
  assert.equal(times.get("f-2"), 4000);
  assert.equal(times.get("w-a"), 5000);
  assert.equal(times.get("w-b"), 200);
  assert.equal(times.get("root"), 5000);
  assert.equal(times.has("f-empty"), false);
});

test("a parent cycle is walked once, not forever", () => {
  const times = api.latestTimesOf(new Map([["a", [{ at: 9 }]]]), { a: { parent: "b" }, b: { parent: "a" } });
  assert.equal(times.get("a"), 9);
  assert.equal(times.get("b"), 9);
});

test("no Session activity means no time", () => {
  const times = api.latestTimesOf(new Map([["a", [{ at: 0 }, {}]]]), { a: { parent: "root" }, root: {} });
  assert.equal(times.size, 0);
});

test("a shortcut mirrors its target's time; a dead one has none", () => {
  const nodes = {
    "w-b": { parent: "root" },
    "f-1": { parent: "root" },
    "s-ws": { kind: "shortcut", shortcutKind: "workspace", targetId: "b" },
    "s-folder": { kind: "shortcut", shortcutKind: "folder", targetId: "f-1" },
    "s-session": { kind: "shortcut", shortcutKind: "session", targetId: "s1" },
    "s-dead": { kind: "shortcut", shortcutKind: "folder", targetId: "gone" },
  };
  const times = new Map([["w-b", 500], ["f-1", 700]]);
  const sessionAt = (sid) => (sid === "s1" ? 900 : 0);
  assert.equal(api.containerAt("s-ws", nodes, times, sessionAt), 500);
  assert.equal(api.containerAt("s-folder", nodes, times, sessionAt), 700);
  assert.equal(api.containerAt("s-session", nodes, times, sessionAt), 900);
  assert.equal(api.containerAt("s-dead", nodes, times, sessionAt), 0);
  assert.equal(api.containerAt("f-1", nodes, times, sessionAt), 700);
  assert.equal(api.containerAt("w-b", nodes, times, sessionAt), 500);
});

test("the activity expression and the relative label ride the same rule", () => {
  const now = 1_000_000_000;
  assert.equal(api.activityAtOf({ activityAt: 10, lastPromptAt: 20 }), 10);
  assert.equal(api.activityAtOf({ activityAt: null, lastPromptAt: 20, createdAt: 5 }), 20);
  assert.equal(api.activityAtOf(null), 0);
  assert.equal(api.timeLabelOf(0, now), "");
  assert.equal(api.timeLabelOf(now - 30 * 60000, now), "30分钟");
});

test("the row draws the time at its right edge, and an empty container draws none", () => {
  const filled = api.SidebarRow({
    row: { type: "node", id: "f1", title: "文件夹", kind: "folder", count: 2, time: "3小时" },
    depth: 0,
    onToggle() {},
    trigger: () => null,
  });
  const cells = byClass(filled, "se-sbtree-time");
  assert.equal(cells.length, 1);
  assert.equal(textOf(cells[0]), "3小时");
  assert.equal(textOf(byClass(filled, "se-sbtree-count")[0]), "(2)");
  const empty = api.SidebarRow({
    row: { type: "node", id: "f2", title: "空文件夹", kind: "folder", count: 0, time: "" },
    depth: 0,
    onToggle() {},
    trigger: () => null,
  });
  assert.equal(byClass(empty, "se-sbtree-time").length, 0);
});

test("a panel folder row prints its newest Session date in the date column", () => {
  const node = { id: "f-panel", type: "folder", name: "文件夹", fixed: false, kind: "folder", parent: "f-root" };
  const row = api.ContainerRow({
    node,
    count: 2,
    time: "3小时",
    selected: false,
    onOpen() {},
    checked: false,
    onCheck() {},
    onSelect() {},
    onBeginRename() {},
  });
  assert.equal(String(row.props?.className ?? "").split(" ").includes("has-date"), true);
  const cells = byClass(row, "col-date");
  assert.equal(cells.length, 1);
  assert.equal(textOf(cells[0]), "3小时");
  const empty = api.ContainerRow({
    node: { ...node, id: "f-empty-panel", name: "空文件夹" },
    count: 0,
    time: "",
    selected: false,
    onOpen() {},
    checked: false,
    onCheck() {},
    onSelect() {},
    onBeginRename() {},
  });
  assert.equal(String(empty.props?.className ?? "").split(" ").includes("has-date"), false);
  assert.equal(byClass(empty, "col-date").length, 1);
  assert.equal(textOf(byClass(empty, "col-date")[0]), "");
});

test("the panel shows a container's date column only when it has a date", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.equal(css.includes(".se-shell .row.frow:not(.has-date) .col-date,.se-shell .row.frow .col-status{display:none}"), true);
  const source = readFileSync(new URL("../src/client/09-building-blocks-and-tree-pane.js", import.meta.url), "utf8");
  assert.equal(source.includes("ttime"), false);
});

test("the trailing strip answers hover and keyboard focus, not a clicked row's focus", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.equal(css.includes(".se-sbtree-row:hover .se-sbtree-actions,.se-sbtree-row:focus-within .se-sbtree-actions"), false);
  assert.equal(css.includes(".se-sbtree-row:focus-visible .se-sbtree-actions"), true);
  assert.equal(css.includes(".se-sbtree-row:has(:focus-visible) .se-sbtree-actions"), true);
  assert.equal(css.includes(".se-sbtree-row:focus-within"), false);
});
