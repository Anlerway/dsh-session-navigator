/**
 * Entering a folder or workspace from the floating panel leaves search itself: the
 * query must be cleared before the target renders, or its contents remain hidden
 * behind the result list under the new breadcrumb.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const ROOT = FIXED_NODES.root;
const WORKSPACE = "w-alpha";
const FOLDER = "n-archive";
const SHORTCUT = "n-shortcut";
const SESSION = "s-alpha";
const TREE = {
  nodes: {
    [ROOT]: { id: ROOT, parent: "", fixed: true },
    [WORKSPACE]: { id: WORKSPACE, type: "workspace", kind: "workspace", name: "演示工作区", path: "C:\\work\\alpha", workspaceId: "alpha", homeWorkspaceId: "alpha", parent: ROOT, accepts: {} },
    [FOLDER]: { id: FOLDER, type: "folder", kind: "folder", name: "归档资料", parent: WORKSPACE, accepts: {} },
    [SHORTCUT]: { id: SHORTCUT, type: "folder", kind: "shortcut", shortcutKind: "folder", targetId: FOLDER, name: "快捷归档", parent: ROOT, accepts: {} },
  },
  children: { [ROOT]: [WORKSPACE, SHORTCUT], [WORKSPACE]: [FOLDER], [FOLDER]: [], [SHORTCUT]: [] },
};
const SESSIONS = [{ id: SESSION, workspaceId: "alpha", title: "示例会话", displayTitle: "示例会话", cwd: "C:\\work\\alpha", home: WORKSPACE, createdAt: 1700000000000, activityAt: 1700000000000, blank: false, archived: false, isSubagent: false }];

const tick = async (turns = 30) => { for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/** Walk the rendered output, including text held in a single child rather than an array. */
const collect = (node, match, out = []) => {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) { for (const child of node) collect(child, match, out); return out; }
  if (typeof node !== "object") return out;
  if (match(node)) out.push(node);
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children];
  for (const child of children) collect(child, match, out);
  return out;
};

/** A small stateful React runtime: each component owns its own hooks and the real footer, Panel and its children all render. */
function mountPanel(t, { openSession }) {
  const fibers = new Map();
  let live = new Set();
  let pending = [];
  let active = null;
  let mounted = false;
  let scheduled = false;
  let rootElement = null;
  let tree = null;
  let lastPane = null;
  let resultElements = [];
  const schedule = () => {
    if (!mounted || scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; if (mounted) draw(); });
  };
  const hookSlot = () => {
    if (!active) throw new Error("a hook ran outside a component render");
    const index = active.cursor++;
    if (!active.slots[index]) active.slots[index] = {};
    return active.slots[index];
  };
  const changed = (slot, deps) => !slot.initialized || deps === undefined || !Array.isArray(deps) || !Array.isArray(slot.deps) || deps.length !== slot.deps.length || deps.some((value, index) => !Object.is(value, slot.deps[index]));
  const enqueue = (fn, deps) => {
    const slot = hookSlot();
    if (!changed(slot, deps)) return;
    slot.initialized = true;
    slot.deps = deps;
    pending.push({ slot, fn });
  };
  class Component {
    constructor(initialProps) { this.props = initialProps ?? {}; this.state = {}; }
    setState(patch) { this.state = { ...this.state, ...(typeof patch === "function" ? patch(this.state, this.props) : patch) }; schedule(); }
  }
  const React = {
    Component, Fragment: Symbol("Fragment"), memo: (type) => type, createPortal: (node) => node,
    createElement(type, rawProps, ...children) {
      const props = { ...(rawProps ?? {}) };
      if (children.length === 1) props.children = children[0];
      else if (children.length > 1) props.children = children;
      return { type, props };
    },
    useState(initial) {
      const slot = hookSlot();
      if (!("value" in slot)) slot.value = typeof initial === "function" ? initial() : initial;
      const set = (next) => {
        const value = typeof next === "function" ? next(slot.value) : next;
        if (Object.is(value, slot.value)) return;
        slot.value = value;
        schedule();
      };
      return [slot.value, set];
    },
    useRef(initial) { const slot = hookSlot(); if (!("current" in slot)) slot.current = initial; return slot; },
    useMemo(compute, deps) { const slot = hookSlot(); if (changed(slot, deps)) { slot.value = compute(); slot.initialized = true; slot.deps = deps; } return slot.value; },
    useCallback(fn, deps) { const slot = hookSlot(); if (changed(slot, deps)) { slot.value = fn; slot.initialized = true; slot.deps = deps; } return slot.value; },
    useEffect: enqueue, useLayoutEffect: enqueue,
    useSyncExternalStore(_subscribe, getSnapshot) { hookSlot(); return getSnapshot(); },
  };
  const document = {
    visibilityState: "visible", addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, addEventListener() {} }), createTextNode: () => ({}),
    head: { appendChild() {} }, body: { appendChild() {}, contains: () => false }, documentElement: { getAttribute: () => null },
  };
  const fetch = recordingFetch(async (call) => {
    const path = call.url.replace(/^.*\/session-navigator\/api/, "");
    if (call.method === "GET" && path === "/settings") return { ok: true, result: { revision: 1, settings: { shell: { sidebar: { mode: "list", layout: "list", archive: "hide", entry: true, expanded: [ROOT, WORKSPACE] } } } } };
    if (call.method === "GET" && path.startsWith("/bootstrap")) return { ok: true, result: { tree: TREE, sessions: SESSIONS, workspaces: { workspaces: [{ id: "alpha", title: "演示工作区", path: "C:\\work\\alpha", createdAt: "2026-12-01T04:05:06.000Z" }] } } };
    return { ok: true, result: {} };
  });
  const { bundle, test: api } = loadClientBundle({ react: React, document, fetch, expose: ["ListPane", "SidebarSearchResult"] });
  const registered = [];
  const disposers = [];
  bundle.apply({
    locale: { register: () => () => {}, bind: () => () => "" },
    effect(fn) { const dispose = fn(); if (typeof dispose === "function") disposers.push(dispose); return () => {}; },
    slots: { inject: (name, factory) => { registered.push([name, factory()]); return () => {}; }, register: (meta, child) => ({ name: meta.name, component: child }), registerFactory: () => () => {} },
    get: (name) => name === "uiWorkspace" ? { openSession } : undefined,
  });
  const footer = registered.find(([name]) => name === "sidebar.footer.action")?.[1];
  const typeIds = new WeakMap();
  let nextTypeId = 1;
  const idOf = (type) => { if (!typeIds.has(type)) typeIds.set(type, nextTypeId++); return typeIds.get(type); };
  const childKey = (child, index) => child && typeof child === "object" && child.props?.key !== undefined ? "k:" + String(child.props.key) : "i:" + index;
  function renderNode(node, path) {
    if (node === null || node === undefined || node === false || node === true) return null;
    if (typeof node === "string" || typeof node === "number") return node;
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, path + "/" + childKey(child, index)));
    if (typeof node !== "object") return node;
    const { type } = node;
    const props = node.props ?? {};
    if (type === React.Fragment) return renderNode(props.children, path + "/fragment");
    if (typeof type === "string") {
      const children = renderNode(props.children, path + "/children");
      return { type, props: { ...props, children }, children };
    }
    if (typeof type !== "function") return node;
    if (type.prototype && typeof type.prototype.render === "function") {
      const instance = new type(props);
      return renderNode(instance.render(), path + "/class:" + idOf(type));
    }
    const key = path + ":" + idOf(type);
    let fiber = fibers.get(key);
    if (!fiber) { fiber = { slots: [], cursor: 0 }; fibers.set(key, fiber); }
    live.add(fiber);
    fiber.cursor = 0;
    if (type === api.ListPane) lastPane = node;
    if (type === api.SidebarSearchResult) resultElements.push(node);
    const previous = active;
    active = fiber;
    let output;
    try { output = type(props); } finally { active = previous; }
    return renderNode(output, key);
  }
  function draw() {
    if (!mounted) return;
    pending = [];
    live = new Set();
    lastPane = null;
    resultElements = [];
    tree = renderNode(rootElement, "root");
    const effects = pending;
    pending = [];
    for (const { slot } of effects) { if (typeof slot.cleanup === "function") { const cleanup = slot.cleanup; slot.cleanup = null; cleanup(); } }
    for (const { slot, fn } of effects) { const result = fn(); if (typeof result === "function") slot.cleanup = result; }
    for (const [key, fiber] of fibers) {
      if (live.has(fiber)) continue;
      for (const slot of fiber.slots) { if (typeof slot.cleanup === "function") { const cleanup = slot.cleanup; slot.cleanup = null; cleanup(); } }
      fibers.delete(key);
    }
  }
  bundle.panelStore.set(true);
  rootElement = { type: footer.component, props: { wide: true, t: (key) => key } };
  mounted = true;
  draw();
  t.after(() => {
    mounted = false;
    for (const fiber of fibers.values()) for (const slot of fiber.slots) { if (typeof slot.cleanup === "function") slot.cleanup(); slot.cleanup = null; }
    fibers.clear();
    for (const dispose of disposers.splice(0)) dispose();
  });
  const searchBox = () => collect(tree, (element) => element.type === "input" && typeof element.props.onKeyDown === "function")[0];
  return {
    tree: () => tree,
    pane: () => lastPane?.props,
    searchBox,
    search(query) {
      const input = searchBox();
      assert.ok(input, "the list owns a search box");
      input.props.onChange({ target: { value: query } });
      input.props.onKeyDown({ key: "Enter", target: { value: query } });
    },
    results() { return resultElements.slice(); },
  };
}

const event = { preventDefault() {}, stopPropagation() {} };
function pressTwice(row) { row.props.onActivate(row.props.result, event); row.props.onActivate(row.props.result, event); }
const clearButton = (panel) => collect(panel.tree(), (element) => element.type === "button" && String(element.props?.className ?? "").split(" ").includes("se-searchclear"))[0];

test("opening a folder from panel search clears the query and shows that folder's contents", async (t) => {
  const opened = [];
  const panel = mountPanel(t, { openSession: (id) => opened.push(id) });
  await tick();
  panel.search("归档资料");
  await tick();
  assert.equal(panel.pane().query, "归档资料");
  const folder = panel.results().find((row) => row.props.dataId === FOLDER);
  assert.ok(folder, "the folder appears in the result list");
  pressTwice(folder);
  await tick();
  assert.equal(panel.pane().scope, FOLDER);
  assert.equal(panel.pane().query, "", "entering the folder leaves search");
  assert.equal(panel.searchBox().props.value, "", "the search box clears with the panel state");
  assert.deepEqual(panel.results(), [], "the result view is gone");
  assert.deepEqual(opened, [], "opening a directory is not opening a session");
});

test("opening a workspace or a directory shortcut from search also leaves the result view", async (t) => {
  const opened = [];
  const panel = mountPanel(t, { openSession: (id) => opened.push(id) });
  await tick();
  panel.search("演示工作区");
  await tick();
  const workspace = panel.results().find((row) => row.props.dataId === WORKSPACE);
  assert.ok(workspace, "the workspace appears in the result list");
  pressTwice(workspace);
  await tick();
  assert.equal(panel.pane().scope, WORKSPACE);
  assert.equal(panel.pane().query, "");
  assert.equal(panel.searchBox().props.value, "");
  assert.deepEqual(panel.results(), []);

  // Shortcut rows stand for an alias; landing on the alias would hide the target under search.
  panel.search("快捷归档");
  await tick();
  const shortcut = panel.results().find((row) => row.props.dataId === SHORTCUT);
  assert.ok(shortcut, "the shortcut appears in the result list");
  pressTwice(shortcut);
  await tick();
  assert.equal(panel.pane().scope, FOLDER, "the shortcut navigates to the folder it names");
  assert.equal(panel.pane().query, "");
  assert.equal(panel.searchBox().props.value, "");
  assert.deepEqual(panel.results(), []);
  assert.deepEqual(opened, []);
});

test("the clear button immediately empties the search and cancels a pending query", async (t) => {
  const panel = mountPanel(t, { openSession: () => {} });
  await tick();
  assert.equal(clearButton(panel), undefined, "an empty box has nothing to clear");
  panel.search("示例会话");
  await tick();
  assert.equal(panel.pane().query, "示例会话");
  assert.ok(panel.results().length > 0, "the committed query shows results");

  // Change the draft without Enter: the panel still owns the older query until the debounce fires.
  panel.searchBox().props.onChange({ target: { value: "归档资料" } });
  await tick();
  assert.equal(panel.searchBox().props.value, "归档资料");
  assert.equal(panel.pane().query, "示例会话", "the typed draft is not committed yet");
  const button = clearButton(panel);
  assert.ok(button, "non-empty input exposes the clear button");
  assert.equal(button.props.type, "button");
  assert.ok(button.props["aria-label"], "the icon button has an accessible name");
  assert.equal(button.props["aria-label"], button.props.title);
  button.props.onClick();
  await tick();
  assert.equal(panel.pane().query, "", "one click clears the panel query without waiting for debounce");
  assert.equal(panel.searchBox().props.value, "", "the input empties in the same paint");
  assert.deepEqual(panel.results(), [], "the result view gives way to the ordinary list");
  assert.equal(clearButton(panel), undefined, "the button disappears again on an empty box");
  await new Promise((resolve) => setTimeout(resolve, 180));
  await tick();
  assert.equal(panel.pane().query, "", "the cancelled debounce cannot restore the older draft");
  assert.equal(panel.searchBox().props.value, "");
  assert.deepEqual(panel.results(), []);
});
