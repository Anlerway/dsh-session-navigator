/**
 * Opened-mode tab organization: reordering by drag and the tab context menu. Pure list/menu rules are exercised
 * directly; the React strip is also mounted in a small stateful hook driver so pointer, drag and keyboard events
 * run through the shipped component and effects, not only the helpers behind them.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = [
  "stripRows", "stripPrefs", "RecentStrip", "openedTabs", "closeOpenedTab", "stripTab",
  "moveStripTabIds", "stripCloseTargets", "stripMenuPosition", "moveOpenedTab", "closeOpenedTabs",
];

const tick = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const session = (id, extra = {}) => ({
  id, title: id, updatedAt: 0, origin: "user", blank: false, retainedBy: { mainView: 0 }, ...extra,
});

/** Open `ids` from left to right and leave `current` on screen, as the host's live hooks would. */
function openInOrder(api, ids, current) {
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const byId = Object.fromEntries(ids.map((id) => [id, session(id, { title: id.toUpperCase() })]));
  const list = { ids, byId };
  for (const id of ids) {
    for (const other of ids) byId[other].retainedBy = { mainView: other === id ? 1 : 0 };
    api.stripRows(list, {}, api.stripPrefs.snapshot());
  }
  const show = (id) => {
    for (const other of ids) byId[other].retainedBy = { mainView: other === id ? 1 : 0 };
    return api.stripRows(list, {}, api.stripPrefs.snapshot());
  };
  if (current) show(current);
  return { list, show };
}

const itemNodes = (tree) => tree.children.filter((child) => String(child?.props?.className ?? "").split(" ")[0] === "se-recent-item");
const tabNodes = (tree) => itemNodes(tree).map((item) => item.children[0]);
const ghostNode = (tree) => tree.children.find((child) => String(child?.props?.className ?? "").split(" ").includes("se-recent-ghost")) ?? null;
const titlesOf = (tree) => tabNodes(tree).map((tab) => tab.children[1].children[0]);
const menuNode = (tree) => tree.children.find((child) => child?.props?.className === "se-recent-menu") ?? null;
const menuItems = (menu) => menu.children.filter((child) => child?.props?.role === "menuitem");

// ── pure reordering ────────────────────────────────────────────────────────────────────────────────────────

test("dragging places a tab on either half of a target without mutating the stored order", () => {
  const { api } = loadClassic();
  const ids = ["a", "b", "c", "d"];
  const original = ids.slice();
  assert.deepEqual(api.moveStripTabIds(ids, "d", "b", false), ["a", "d", "b", "c"], "left half inserts before");
  assert.deepEqual(api.moveStripTabIds(ids, "a", "c", true), ["b", "c", "a", "d"], "right half inserts after");
  assert.deepEqual(api.moveStripTabIds(ids, "b", "d", false), ["a", "c", "b", "d"], "moving rightwards goes before the target");
  assert.deepEqual(ids, original, "the preview never edits the caller's row");
  for (const [id, target, after] of [["b", "a", true], ["c", "d", false], ["d", "c", true], ["a", "b", false]]) {
    assert.equal(api.moveStripTabIds(ids, id, target, after), null, "the half already occupied is not a move: " + id + " on " + target);
  }
  assert.equal(api.moveStripTabIds(ids, "a", "a", true), null, "self drop");
  assert.equal(api.moveStripTabIds(ids, "missing", "a", true), null, "unknown source");
  assert.equal(api.moveStripTabIds(ids, "a", "missing", true), null, "unknown target");
  assert.equal(api.moveStripTabIds([], "a", "b", true), null, "empty row");
});

test("moving an opened tab changes only its place: the current session does not switch or append again", () => {
  const { api, opened } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b", "c", "d"], "d");
  const before = api.openedTabs.version;
  assert.equal(api.moveOpenedTab("a", "d", true), true);
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.current, "d", "rearranging is not navigation");
  assert.equal(api.openedTabs.version, before + 1);
  assert.deepEqual(opened, [], "no session was opened");
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"]);
  for (const id of ["b", "c", "d", "a"]) list.byId[id].retainedBy = { mainView: id === "b" ? 1 : 0 };
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"], "the current tab stays where it was put instead of joining on the right");
  for (const id of ["b", "c", "d", "a"]) list.byId[id].retainedBy = { mainView: id === "a" ? 1 : 0 };
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"], "returning to a moved tab does not duplicate it");
  const stable = api.openedTabs.version;
  assert.equal(api.moveOpenedTab("a", "d", true), false, "already immediately after d");
  assert.equal(api.openedTabs.version, stable, "a no-op does not redraw or touch the row");
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
});

// ── pure bulk close rules ──────────────────────────────────────────────────────────────────────────────────

test("menu targets follow row order and never include the anchor", () => {
  const { api } = loadClassic();
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(api.stripCloseTargets("b", "others", ids), ["a", "c", "d"]);
  assert.deepEqual(api.stripCloseTargets("b", "left", ids), ["a"]);
  assert.deepEqual(api.stripCloseTargets("b", "right", ids), ["c", "d"]);
  assert.deepEqual(api.stripCloseTargets("a", "left", ids), [], "leftmost has nothing on its left");
  assert.deepEqual(api.stripCloseTargets("d", "right", ids), [], "rightmost has nothing on its right");
  assert.deepEqual(api.stripCloseTargets("a", "others", ids), ["b", "c", "d"]);
  assert.deepEqual(api.stripCloseTargets("x", "others", ids), [], "a vanished tab has no targets");
  assert.deepEqual(api.stripCloseTargets("b", "all", ids), [], "unknown command");
  assert.deepEqual(api.stripCloseTargets(undefined, "left", ids), []);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
});

test("closing other tabs on a background anchor keeps the tab on screen", () => {
  const { api, opened } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b", "c", "d"], "b");
  const before = api.openedTabs.version;
  const targets = api.closeOpenedTabs("b", "others", "b");
  assert.deepEqual(targets, ["a", "c", "d"]);
  assert.deepEqual(api.openedTabs.ids, ["b"]);
  assert.equal(api.openedTabs.version, before + 1, "one redraw for the whole bulk command");
  assert.deepEqual(opened, [], "the current tab was the anchor, so nothing needed opening");
  assert.deepEqual(Object.keys(list.byId), ["a", "b", "c", "d"], "the sessions themselves are untouched");
});

test("closing tabs to a side walks to the anchor when the current session lies among them", () => {
  const { api, opened } = loadInteractive();
  openInOrder(api, ["a", "b", "c", "d"], "b");
  assert.deepEqual(api.closeOpenedTabs("c", "left", "b"), ["a", "b"]);
  assert.deepEqual(api.openedTabs.ids, ["c", "d"], "c survives, d was on the other side");
  assert.deepEqual(opened, ["c"], "the anchor takes the screen before c's left neighbours leave");
  const before = api.openedTabs.version;
  assert.deepEqual(api.closeOpenedTabs("c", "left", "c"), [], "now nothing is on its left");
  assert.deepEqual(api.openedTabs.ids, ["c", "d"]);
  assert.equal(api.openedTabs.version, before, "an already-empty command does not publish a change");
  assert.deepEqual(api.closeOpenedTabs("c", "right", "c"), ["d"]);
  assert.deepEqual(api.openedTabs.ids, ["c"]);
  assert.deepEqual(opened, ["c"], "closing the right side while c is on screen does not navigate");
  assert.deepEqual(api.closeOpenedTabs("c", "others", "c"), []);
  assert.deepEqual(api.openedTabs.ids, ["c"], "the anchor is always kept");
});

test("a refused switch makes a bulk close atomic", () => {
  const { api, opened } = loadInteractive({ openSession: false });
  openInOrder(api, ["a", "b", "c", "d"], "d");
  const before = api.openedTabs.version;
  assert.deepEqual(api.closeOpenedTabs("b", "others", "d"), [], "d is on screen and would be closed, but b cannot open");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "not even a stays closed after the refusal");
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);
  assert.deepEqual(api.closeOpenedTabs("d", "right", "d"), [], "nothing to close anyway");
});

test("the popup opens beside the pointer, flips before an edge, and clamps to the viewport margin", () => {
  const { api } = loadClassic();
  const viewport = { width: 1280, height: 800 };
  const size = { width: 188, height: 98 };
  assert.deepEqual(api.stripMenuPosition(100, 100, viewport, size), { left: 100, top: 100 });
  assert.deepEqual(api.stripMenuPosition(1200, 300, viewport, size), { left: 1012, top: 300 }, "no room on the right, so flip left of the pointer");
  assert.deepEqual(api.stripMenuPosition(300, 750, viewport, size), { left: 300, top: 652 }, "no room below, so flip above the pointer");
  assert.deepEqual(api.stripMenuPosition(1279, 799, viewport, size), { left: 1084, top: 694 }, "a pointer on the last pixel still leaves an 8px margin");
  assert.deepEqual(api.stripMenuPosition(1200, 750, viewport, { width: 220, height: 110 }), { left: 980, top: 640 }, "the measured box decides the flip");
  assert.deepEqual(api.stripMenuPosition(2, 2, viewport, size), { left: 8, top: 8 }, "cannot hang off the top or left");
  assert.deepEqual(api.stripMenuPosition(undefined, NaN, viewport, size), { left: 8, top: 8 }, "missing coordinates fall back to the margin");
});

// ── rendered bindings ──────────────────────────────────────────────────────────────────────────────────────

test("only an opened row of several tabs arms the press gesture; the chip and its close button stay ordinary buttons", () => {
  const { api } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b"], "b");
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const opened = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const items = itemNodes(opened);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(typeof item.props.onContextMenu, "function");
    assert.match(item.props["data-se-tab-id"], /^[ab]$/);
    assert.equal(item.props.onPointerDown, undefined, "the gesture belongs to the tab button, not the wider item wrapper");
    assert.equal(typeof item.children[0].props.onPointerDown, "function");
    assert.equal(item.children[0].props.draggable, undefined, "no native HTML drag ghost is exposed");
    assert.equal(item.children[1].props.draggable, undefined, "the close button is never a drag handle");
    assert.equal(item.children[1].props.onPointerDown, undefined);
    assert.equal(typeof item.children[1].props.onClick, "function", "a plain press on × still closes the tab");
    assert.equal(item.children[1].props.onContextMenu, undefined, "it does not own the menu either");
  }

  api.stripPrefs.set({ enabled: true, mode: "recent" });
  const recent = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  for (const item of itemNodes(recent)) {
    assert.equal(item.props.onContextMenu, undefined, "recent mode is a ranking, not a curated row");
    assert.equal(item.props["data-se-tab-id"], undefined);
    assert.equal(item.children[0].props.draggable, undefined);
    assert.equal(item.children[0].props.onPointerDown, undefined, "recent mode is a ranking and cannot be rearranged");
    assert.equal(item.children.length, 1, "and it still has no close button");
  }
});

test("a lone opened tab has neither a drag gesture nor close button, but still opens its disabled-safe menu", () => {
  const { api } = loadInteractive();
  const { list } = openInOrder(api, ["a"], "a");
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const [item] = itemNodes(tree);
  assert.equal(item.children[0].props.draggable, undefined);
  assert.equal(item.children[0].props.onDragStart, undefined);
  assert.equal(item.children[0].props.onPointerDown, undefined);
  assert.equal(typeof item.props.onContextMenu, "function", "right-click still opens the popup so all three unavailable commands can be discovered");
});

// ── stateful strip driver ──────────────────────────────────────────────────────────────────────────────────

function createSurface() {
  const documentListeners = new Map();
  const windowListeners = new Map();
  const rafQueue = new Map();
  const bodyClasses = new Set();
  let nextRaf = 0;
  const bucket = (map, type) => {
    if (!map.has(type)) map.set(type, new Set());
    return map.get(type);
  };
  const add = (map, type, listener) => { if (typeof listener === "function") bucket(map, type).add(listener); };
  const remove = (map, type, listener) => { bucket(map, type).delete(listener); };
  const emit = (map, type, event) => { for (const listener of [...(bucket(map, type))]) listener(event); };
  const surface = {
    tree: null,
    menuRect: { left: 0, top: 0, width: 188, height: 98, right: 188, bottom: 98 },
    itemRect: { left: 100, top: 10, width: 148, height: 32, right: 248, bottom: 42 },
    stripRect: { left: 92, top: 4, width: 620, height: 44, right: 712, bottom: 48 },
    stripScrollLeft: 0,
    stripScrollWidth: 620,
    stripClientWidth: 620,
    bodyClasses,
    rafQueue,
    focused: [],
    documentListeners,
    windowListeners,
    emitDocument(type, event) { emit(documentListeners, type, event); },
    emitWindow(type, event) { emit(windowListeners, type, event); },
    listenerCount(map, type) { return bucket(map, type).size; },
    tabRect(index) {
      const left = 100 + index * 148 - surface.stripScrollLeft;
      return { left, top: 10, width: 148, height: 32, right: left + 148, bottom: 42 };
    },
    queueRaf(callback) { const id = ++nextRaf; surface.rafQueue.set(id, callback); return id; },
    cancelRaf(id) { surface.rafQueue.delete(id); },
    flushRaf() {
      const batch = [...surface.rafQueue];
      surface.rafQueue.clear();
      for (const [, callback] of batch) callback(16);
    },
    walk(node, out = []) {
      if (!node || typeof node !== "object") return out;
      out.push(node);
      for (const child of node.children ?? []) {
        if (Array.isArray(child)) for (const nested of child) surface.walk(nested, out);
        else surface.walk(child, out);
      }
      return out;
    },
  };
  const root = { style: {}, setAttribute() {}, appendChild() {}, contains: () => true };
  const body = {
    classList: {
      add(...names) { for (const name of names) bodyClasses.add(name); },
      remove(...names) { for (const name of names) bodyClasses.delete(name); },
      contains(name) { return bodyClasses.has(name); },
    },
    appendChild: () => root,
    contains: () => true,
  };
  const document = {
    activeElement: null,
    get defaultView() { return globalThis.window; },
    addEventListener(type, listener, capture) { if (capture === true || capture?.capture === true) add(documentListeners, type, listener); },
    removeEventListener(type, listener, capture) { if (capture === true || capture?.capture === true) remove(documentListeners, type, listener); },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    createTextNode: () => ({}),
    head: { appendChild() {} },
    body,
    getElementById: () => null,
    documentElement: { getAttribute: () => null },
  };
  surface.document = document;
  return surface;
}

function createStripHooks(surface) {
  const slots = [];
  const trackedRefs = new Set();
  let cursor = 0;
  let pending = [];
  let dirty = false;
  let mounted = false;
  let component = null;
  let props = {};
  let tree = null;
  const changed = (slot, deps) => {
    if (!slot.initialized || deps === undefined) return true;
    return !Array.isArray(slot.deps) || slot.deps.length !== deps.length || deps.some((value, index) => !Object.is(value, slot.deps[index]));
  };
  const schedule = () => {
    if (dirty || !mounted) return;
    dirty = true;
    queueMicrotask(() => {
      dirty = false;
      if (mounted) draw();
    });
  };
  const slotAt = () => {
    const index = cursor++;
    if (!slots[index]) slots[index] = {};
    return slots[index];
  };
  const enqueueEffect = (fn, deps) => {
    const slot = slotAt();
    if (!changed(slot, deps)) return;
    slot.initialized = true;
    slot.deps = deps;
    slot.effect = fn;
    pending.push(slot);
  };
  const React = {
    Component: class { constructor(initialProps) { this.props = initialProps; } },
    Fragment: Symbol("Fragment"),
    memo: (type) => type,
    createPortal: (node) => node,
    createElement(type, elementProps, ...children) {
      const nodeProps = elementProps ?? {};
      const node = { type, props: nodeProps, children, style: { ...(nodeProps.style ?? {}) } };
      if (typeof type === "string") {
        node.getAttribute = (name) => node.props[name] ?? null;
        node.getBoundingClientRect = () => {
          const items = surface.tree ? itemNodes(surface.tree) : [];
          const index = items.findIndex((item) => item === node || item.children[0] === node);
          return index >= 0 ? surface.tabRect(index) : { ...surface.itemRect };
        };
        node.focus = (options) => {
          surface.document.activeElement = node;
          surface.focused.push({ node, options });
        };
        node.contains = (target) => target === node || surface.walk(node).includes(target);
        node.querySelectorAll = (selector) => selector.includes("menuitem")
          ? surface.walk(node).filter((entry) => entry.props?.role === "menuitem" && entry.props?.disabled !== true)
          : [];
        node.querySelector = (selector) => {
          if (selector.includes("menuitem")) return node.querySelectorAll(selector)[0] ?? null;
          if (selector === ".se-recent-tab") return surface.walk(node).find((entry) => String(entry.props?.className ?? "").split(" ").includes("se-recent-tab")) ?? null;
          return null;
        };
      }
      const ref = nodeProps.ref;
      if (ref && typeof ref === "object") {
        trackedRefs.add(ref);
        const classes = String(nodeProps.className ?? "").split(" ");
        if (classes.includes("se-recent-strip")) {
          ref.current = {
            getBoundingClientRect: () => ({ ...surface.stripRect }),
            get scrollLeft() { return surface.stripScrollLeft; },
            set scrollLeft(value) { surface.stripScrollLeft = Number(value) || 0; },
            get scrollWidth() { return surface.stripScrollWidth; },
            get clientWidth() { return surface.stripClientWidth; },
            querySelectorAll(selector) {
              if (selector !== "[data-se-tab-id]") return [];
              return surface.walk(surface.tree).filter((entry) => entry.props && Object.prototype.hasOwnProperty.call(entry.props, "data-se-tab-id"));
            },
          };
        } else if (classes.includes("se-recent-ghost")) {
          ref.current = node;
        } else if (classes.includes("se-recent-menu")) {
          const buttons = children.flat(Infinity).filter((entry) => entry?.props?.role === "menuitem");
          ref.current = {
            getBoundingClientRect: () => ({ ...surface.menuRect }),
            contains: (target) => target === ref.current || buttons.includes(target),
            querySelectorAll: (selector) => selector.includes("menuitem") ? buttons.filter((entry) => entry.props.disabled !== true) : [],
            querySelector: (selector) => selector.includes("menuitem") ? buttons.find((entry) => entry.props.disabled !== true) ?? null : null,
          };
        }
      }
      return node;
    },
    useState(initial) {
      const slot = slotAt();
      if (!("value" in slot)) slot.value = typeof initial === "function" ? initial() : initial;
      return [slot.value, (next) => {
        const value = typeof next === "function" ? next(slot.value) : next;
        if (Object.is(value, slot.value)) return;
        slot.value = value;
        schedule();
      }];
    },
    useRef(initial) {
      const slot = slotAt();
      if (!("current" in slot)) slot.current = initial;
      return slot;
    },
    useMemo(compute) { return compute(); },
    useCallback(fn) { return fn; },
    useEffect: enqueueEffect,
    useLayoutEffect: enqueueEffect,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  function draw() {
    cursor = 0;
    pending = [];
    for (const ref of trackedRefs) ref.current = null;
    tree = component(props);
    surface.tree = tree;
    // React keeps the DOM node of an already-focused menu command when it re-renders. Mirror that identity so
    // the roving-focus handler recognizes the still-focused first command after the measuring pass.
    const active = surface.document.activeElement;
    if (active?.props?.role === "menuitem") {
      const replacement = surface.walk(tree).find((entry) => entry.props?.role === "menuitem" && entry.props?.key === active.props?.key);
      if (replacement) surface.document.activeElement = replacement;
    }
    for (const slot of pending) {
      const cleanup = slot.cleanup;
      slot.cleanup = null;
      if (typeof cleanup === "function") cleanup();
      const result = slot.effect();
      if (typeof result === "function") slot.cleanup = result;
    }
  }
  return {
    React,
    redraw: draw,
    scheduleDraw: schedule,
    mount(Child, initialProps) {
      component = Child;
      props = initialProps;
      mounted = true;
      draw();
      return {
        tree: () => tree,
        unmount() {
          if (!mounted) return;
          mounted = false;
          for (const slot of slots) {
            if (typeof slot.cleanup === "function") slot.cleanup();
            slot.cleanup = null;
          }
          slots.length = 0;
        },
      };
    },
  };
}

function makeClassicHost({ openSession = true } = {}) {
  const opened = [];
  const registered = [];
  const host = {
    locale: { register: () => () => {}, bind: () => () => (key) => key },
    slots: {
      inject: (_name, factory) => { factory(); return () => {}; },
      register: (options, component) => { registered.push({ options, component }); return () => {}; },
    },
    effect: (fn) => { fn(); return () => {}; },
    inject: () => () => {},
    get: (name) => name === "uiWorkspace" && openSession ? { openSession: (id) => opened.push(id) } : undefined,
  };
  return { host, opened, registered };
}

function loadInteractive(options = {}) {
  const surface = createSurface();
  const hooks = createStripHooks(surface);
  const harness = makeClassicHost(options);
  const { bundle, test: api } = loadClientBundle({ document: surface.document, react: hooks.React, expose: EXPOSE });
  bundle.apply(harness.host);
  // loadClientBundle installs a fresh window with no-op listeners; point them at this test's event buckets.
  globalThis.window.addEventListener = (type, listener) => { if (typeof listener === "function") surface.windowListeners.set(type, new Set([...(surface.windowListeners.get(type) ?? []), listener])); };
  globalThis.window.removeEventListener = (type, listener) => { surface.windowListeners.get(type)?.delete(listener); };
  globalThis.window.requestAnimationFrame = (callback) => surface.queueRaf(callback);
  globalThis.window.cancelAnimationFrame = (id) => surface.cancelRaf(id);
  const outside = api.openedTabs.subscribe(() => surface.mountedDraw?.());
  const mountStrip = (apiObject, list) => {
    apiObject.stripPrefs.readAt = Date.now();
    const mounted = hooks.mount(apiObject.RecentStrip, {
      t: (key) => key,
      useSessions: () => list,
      useWorkspaces: () => ({ archivedSessionIds: [] }),
    });
    surface.mountedDraw = hooks.scheduleDraw;
    return { mounted, unsubscribe: outside };
  };
  return { api, opened: harness.opened, surface, hooks, mountStrip };
}

function loadClassic(options = {}) {
  const harness = makeClassicHost(options);
  const dom = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, textContent: "" }),
    head: { appendChild() {} },
    getElementById: () => null,
    body: { appendChild() {}, contains: () => true },
    documentElement: { getAttribute: () => null },
  };
  const { bundle, test: api } = loadClientBundle({ document: dom, expose: EXPOSE });
  bundle.apply(harness.host);
  return { api, opened: harness.opened };
}

// ── stateful pointer, drag and keyboard tests ──────────────────────────────────────────────────────────────

const event = (init = {}) => ({
  defaultPrevented: false,
  propagationStopped: false,
  preventDefault() { this.defaultPrevented = true; },
  stopPropagation() { this.propagationStopped = true; },
  ...init,
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function mountOpened(options = {}, ids = ["a", "b", "c", "d"], current = "d") {
  const loaded = loadInteractive(options);
  const row = openInOrder(loaded.api, ids, current);
  const strip = loaded.mountStrip(loaded.api, row.list);
  await tick();
  return { ...loaded, ...row, mounted: strip.mounted };
}

const rightClick = (item, x = 400, y = 300) => {
  const ev = event({ clientX: x, clientY: y, currentTarget: item });
  item.props.onContextMenu(ev);
  return ev;
};

const pressTab = (surface, tree, index, x, y = 20, init = {}) => {
  const tab = tabNodes(tree)[index];
  const ev = event({
    pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true,
    clientX: x, clientY: y, currentTarget: tab, target: tab, ...init,
  });
  tab.props.onPointerDown(ev);
  return ev;
};

const movePointer = (surface, x, y, init = {}) => {
  const ev = event({ pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, ...init });
  surface.emitDocument("pointermove", ev);
  return ev;
};

const releasePointer = (surface, x, y, init = {}) => {
  const ev = event({ pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true, clientX: x, clientY: y, ...init });
  surface.emitDocument("pointerup", ev);
  return ev;
};

const stripClass = (tree) => tree.props.className;

const assertGestureFinished = (surface, mounted) => {
  assert.equal(ghostNode(mounted.tree()), null, "the travelling ghost leaves no copy behind");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip");
  assert.equal(surface.bodyClasses.size, 0, "the page-wide grabbing cursor and selection lock are released");
  assert.ok(itemNodes(mounted.tree()).every((item) => !/is-dragging/.test(item.props.className) && item.props.style === undefined), "no drag marker or FLIP transform survives");
  for (const type of ["pointermove", "pointerup", "pointercancel", "keydown"]) {
    assert.equal(surface.listenerCount(surface.documentListeners, type), 0, "document " + type + " is released");
  }
  assert.equal(surface.listenerCount(surface.windowListeners, "blur"), 0, "window blur is released");
  assert.equal(surface.rafQueue.size, 0, "no scroll animation frame is left queued");
};

test("a mouse drag lifts one ghost under the pointer, previews travelling neighbours, then lands once without navigating", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B", "C", "D"]);
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;

  pressTab(surface, mounted.tree(), 0, 174, 20);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1);
  assert.equal(surface.listenerCount(doc, "pointerup"), 1);
  assert.equal(surface.listenerCount(doc, "pointercancel"), 1);
  assert.equal(surface.listenerCount(doc, "keydown"), 1);
  assert.equal(surface.listenerCount(surface.windowListeners, "blur"), 1);
  assert.equal(ghostNode(mounted.tree()), null, "pressing a tab only arms a possible gesture");
  assert.equal(surface.bodyClasses.size, 0);

  const small = movePointer(surface, 176, 22);
  assert.equal(small.defaultPrevented, false);
  await tick(3);
  assert.equal(ghostNode(mounted.tree()), null, "below five pixels nothing is lifted or painted");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip");
  assert.equal(surface.bodyClasses.size, 0);

  const lifted = movePointer(surface, 180, 23);
  assert.equal(lifted.defaultPrevented, true, "once the threshold is crossed the page stops selecting text");
  await tick();
  let items = itemNodes(mounted.tree());
  let ghost = ghostNode(mounted.tree());
  assert.ok(ghost, "the portalled ghost now exists");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
  assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true, "the grabbing cursor stays held beyond the tab itself");
  assert.match(items[0].props.className, / is-dragging$/);
  assert.equal(items[0].children[0].props.style, undefined, "the original button is hidden by the drag state, not moved");
  assert.ok(items.slice(1).every((item) => item.props.style === undefined), "at the origin no neighbour needs to make room");
  assert.match(ghost.props.className, /^se-recent-tab se-recent-ghost has-close$/);
  assert.equal(ghost.props["aria-hidden"], "true");
  assert.equal(ghost.children[1].children[0], "A");
  assert.equal(ghost.children.length, 3, "dot, title and the visual-only close glyph");
  for (const key of ["position", "left", "top", "width", "height"]) assert.ok(ghost.props.style[key], "ghost carries its own " + key);
  assert.equal(ghost.props.style.position, "fixed");
  assert.equal(ghost.props.style.left, "100px");
  assert.equal(ghost.props.style.top, "10px");
  assert.equal(ghost.props.style.width, "148px");
  assert.equal(ghost.props.style.height, "32px");
  assert.equal(ghost.props.style.transition, "none");
  assert.equal(ghost.props.style.transform, "translate3d(6px, 3px, 0) scale(1.025)");
  assert.equal(ghost.style.transform, ghost.props.style.transform);

  movePointer(surface, 190, 28);
  assert.equal(ghost.style.transform, "translate3d(16px, 8px, 0) scale(1.025)", "an in-slot move updates the live ghost without waiting for a redraw");
  assert.equal(ghost.props.style.transform, "translate3d(6px, 3px, 0) scale(1.025)", "the old rendered position is only a snapshot");
  await tick(3);
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(16px, 8px, 0) scale(1.025)", "the redrawn ghost keeps the latest pointer offset");
  assert.notEqual(ghostNode(mounted.tree()), ghost, "the harness rebuilds nodes on redraw; the position, not node identity, is the observable");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
  assert.equal(api.openedTabs.version, before, "nothing in the store changed while dragging");

  movePointer(surface, 330, 25);
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(156px, 5px, 0) scale(1.025)", "the state snapshot catches up to the pointer");
  assert.deepEqual(items[1].props.style, { transform: "translate3d(-148px, 0, 0)" }, "B slides into the empty first slot");
  assert.equal(items[2].props.style, undefined);
  assert.equal(items[3].props.style, undefined);
  assert.match(items[0].props.className, / is-dragging$/, "the source still owns the gesture after a redraw");
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B", "C", "D"], "preview order is not DOM or store order");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);

  movePointer(surface, 680, 24);
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(506px, 4px, 0) scale(1.025)");
  for (const index of [1, 2, 3]) assert.deepEqual(items[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "B, C and D each step left one column");
  assert.equal(api.openedTabs.version, before, "hovering still only previews");

  const up = releasePointer(surface, 680, 24);
  assert.equal(up.defaultPrevented, true);
  // The browser's click tail fires in the same task as mouseup. Even the tab now under the pointer must ignore it.
  tabNodes(mounted.tree())[3].props.onClick(event({}));
  assert.deepEqual(opened, [], "the click synthesized by releasing a drag never navigates");
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering", "the mode stays exclusive while the ghost travels");
  assert.match(ghost.props.style.transition, /^transform 180ms cubic-bezier\(\.2,\.8,\.2,1\), box-shadow 180ms ease, opacity 180ms ease$/);
  assert.equal(ghost.props.style.transform, "translate3d(444px, 0px, 0)", "scale is released and the ghost aims at A's landing column");
  assert.equal(ghost.style.transition, ghost.props.style.transition);
  assert.match(items[0].props.className, / is-dragging$/, "the source remains the placeholder until arrival");
  for (const index of [1, 2, 3]) assert.deepEqual(items[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "neighbours hold the preview while the ghost lands");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "no early publication");
  assert.equal(api.openedTabs.version, before, "the store is still untouched before the animation ends");
  assert.deepEqual(opened, []);
  assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1, "the gesture guard is still held during the landing animation");

  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.version, before + 1, "one arrival, one publication");
  assert.equal(api.openedTabs.current, "d", "reordering did not switch sessions");
  assert.deepEqual(opened, []);
  assert.deepEqual(titlesOf(mounted.tree()), ["B", "C", "D", "A"], "the DOM follows the committed order only after the ghost has landed");
  assertGestureFinished(surface, mounted);

  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, ["b"], "ordinary clicks work again once the gesture and its click tail are over");
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.version, before + 1);
});

test("a mouse press under the threshold stays a normal click; other buttons and pointers never arm a drag", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;
  for (const init of [{ button: 2 }, { pointerType: "touch" }, { pointerType: "pen" }, { isPrimary: false }, { clientX: NaN }]) {
    const x = Number.isFinite(init.clientX) ? init.clientX : 174;
    pressTab(surface, mounted.tree(), 0, x, 20, init);
    assert.equal(surface.listenerCount(doc, "pointermove"), 0, "ignored press: " + JSON.stringify(init));
  }

  pressTab(surface, mounted.tree(), 0, 174, 20);
  const move = movePointer(surface, 176, 22);
  assert.equal(move.defaultPrevented, false);
  await tick(3);
  const up = releasePointer(surface, 176, 22);
  assert.equal(up.defaultPrevented, false, "a press that never became a drag does not swallow its click");
  await tick();
  assert.equal(ghostNode(mounted.tree()), null);
  assert.equal(surface.bodyClasses.size, 0);
  assert.equal(stripClass(mounted.tree()), "se-recent-strip");
  assertGestureFinished(surface, mounted);
  assert.deepEqual(opened, []);

  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, ["a"], "the ordinary click reaches the tab");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);
});

test("releasing on the slot a tab already occupies flies home, commits nothing and swallows only the drag's click", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened({}, ["a", "b"], "b");
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 260, 20);
  await tick();
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(86px, 0px, 0) scale(1.025)");
  assert.equal(itemNodes(mounted.tree())[1].props.style, undefined, "the neighbour already on the right has nowhere to move");
  releasePointer(surface, 260, 20);
  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  const settling = ghostNode(mounted.tree());
  assert.equal(settling.props.style.transform, "translate3d(0px, 0px, 0)");
  assert.match(settling.props.style.transition, /^transform 180ms /);
  assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
  assert.equal(api.openedTabs.version, before);
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
  assert.equal(api.openedTabs.version, before, "a no-op drop does not bump or redraw the store");
  assert.deepEqual(opened, [], "the drag's trailing click was consumed");
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B"]);
  assertGestureFinished(surface, mounted);
});

test("only one gesture owns the row: Escape animates back, blocks presses while landing, then unlocks a fresh drag", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 680, 20);
  await tick();
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A");
  assert.deepEqual(itemNodes(mounted.tree())[1].props.style, { transform: "translate3d(-148px, 0, 0)" });

  pressTab(surface, mounted.tree(), 1, 322, 20);
  for (const type of ["pointermove", "pointerup", "pointercancel", "keydown"]) assert.equal(surface.listenerCount(doc, type), 1, "a second tab cannot open another gesture: " + type);
  await tick(3);
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A", "the first drag still owns the only ghost");
  assert.deepEqual(itemNodes(mounted.tree()).map((item) => / is-dragging$/.test(item.props.className)), [true, false, false, false]);

  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true, "cancelling a drag does not also dismiss host UI behind it");
  await tick();
  let ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(0px, 0px, 0)", "Escape sends the ghost back to its own origin");
  assert.match(ghost.props.style.transition, /^transform 180ms /);
  let items = itemNodes(mounted.tree());
  assert.ok(items.slice(1).every((item) => item.props.style === undefined), "the previewed neighbours travel back as the ghost does");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);

  pressTab(surface, mounted.tree(), 1, 322, 20);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1, "a press during the return animation is ignored");
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before, "a cancelled drag never publishes");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);

  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 330, 20);
  await tick();
  items = itemNodes(mounted.tree());
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering", "after the guard is released, another drag can begin");
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A");
  assert.deepEqual(items[1].props.style, { transform: "translate3d(-148px, 0, 0)" });
  releasePointer(surface, 330, 20);
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "a", "c", "d"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.equal(api.openedTabs.current, "d");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("pointercancel and window blur cancel the active drag back home; another pointer's cancel does not", async (t) => {
  for (const kind of ["pointercancel", "blur"]) {
    const { api, opened, surface, mounted } = await mountOpened({}, ["a", "b"], "b");
    try {
      const before = api.openedTabs.version;
      pressTab(surface, mounted.tree(), 0, 174, 20);
      movePointer(surface, 330, 20);
      await tick();
      assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(156px, 0px, 0) scale(1.025)");
      assert.deepEqual(itemNodes(mounted.tree())[1].props.style, { transform: "translate3d(-148px, 0, 0)" });
      if (kind === "pointercancel") {
        surface.emitDocument("pointercancel", event({ pointerId: 2 }));
        await tick(3);
        assert.equal(ghostNode(mounted.tree()).props.style.transition, "none", "a different pointer cannot abort this one");
        assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
        surface.emitDocument("pointercancel", event({ pointerId: 1 }));
      } else {
        surface.emitWindow("blur", event({}));
      }
      await tick();
      const ghost = ghostNode(mounted.tree());
      assert.equal(ghost.props.style.transform, "translate3d(0px, 0px, 0)", kind + " returns to the origin");
      assert.match(ghost.props.style.transition, /^transform 180ms /, kind + " uses the same landing transition");
      assert.equal(itemNodes(mounted.tree())[1].props.style, undefined, kind + " removes the preview shift");
      assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
      assert.equal(api.openedTabs.version, before);
      assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true, "the mode remains held until the return animation finishes");
      await wait(240);
      await tick();
      assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
      assert.equal(api.openedTabs.version, before, kind + " never publishes");
      assert.deepEqual(opened, []);
      assertGestureFinished(surface, mounted);
    } finally {
      mounted.unmount();
    }
  }
});

test("with reduced motion requested, landing commits without an animated wait or transition", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  const previous = globalThis.window.matchMedia;
  globalThis.window.matchMedia = (query) => ({ matches: query.includes("prefers-reduced-motion") });
  t.after(() => {
    mounted.unmount();
    if (previous === undefined) delete globalThis.window.matchMedia;
    else globalThis.window.matchMedia = previous;
  });
  const before = api.openedTabs.version;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 330, 20);
  await tick();
  releasePointer(surface, 330, 20);
  await Promise.resolve();
  const ghost = ghostNode(mounted.tree());
  assert.ok(ghost, "the zero-duration landing frame still exists");
  assert.match(ghost.props.style.transition, /^transform 0ms /);
  assert.equal(ghost.props.style.transform, "translate3d(148px, 0px, 0)");
  await wait(20);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "a", "c", "d"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.equal(api.openedTabs.current, "d");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("holding a dragged tab near the row edge scrolls it, lets the preview follow the scroll, then drops into the scrolled slot", async (t) => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { api, opened, surface, mounted } = await mountOpened({}, ids, "f");
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  surface.stripScrollWidth = 1040;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 690, 20);
  await tick();
  assert.equal(surface.stripScrollLeft, 0);
  assert.equal(surface.rafQueue.size, 1, "the right edge armed one animation loop");
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(516px, 0px, 0) scale(1.025)");
  for (const index of [1, 2, 3]) assert.deepEqual(itemNodes(mounted.tree())[index].props.style, { transform: "translate3d(-148px, 0, 0)" });
  assert.equal(itemNodes(mounted.tree())[4].props.style, undefined, "E is still to the right of the pointer at scroll zero");

  let frames = 0;
  while (surface.stripScrollLeft < 90 && frames < 30) {
    surface.flushRaf();
    frames += 1;
  }
  assert.ok(surface.stripScrollLeft >= 90 && surface.stripScrollLeft <= 1040 - 620, "the row advanced by its own clamped frames: " + surface.stripScrollLeft);
  await tick();
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(516px, 0px, 0) scale(1.025)", "the ghost remains fixed under the unmoving pointer while the row scrolls beneath it");
  for (const index of [1, 2, 3, 4]) assert.deepEqual(itemNodes(mounted.tree())[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "E has now crossed the pointer as well");
  assert.equal(itemNodes(mounted.tree())[5].props.style, undefined);
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);

  releasePointer(surface, 690, 20);
  await tick();
  const ghost = ghostNode(mounted.tree());
  assert.match(ghost.props.style.transition, /^transform 180ms /);
  assert.equal(surface.stripScrollLeft, 90, "at ten pixels inside the hot zone each frame advances by five pixels");
  assert.equal(ghost.props.style.transform, "translate3d(502px, 0px, 0)", "the landing column is measured after the row's scroll: 692 - 90 - 100");
  assert.equal(surface.rafQueue.size, 0, "the edge loop stops at release");
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "e", "a", "f"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("right-click opens an accessible menu, walks enabled commands, and Escape returns focus to the tab", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  const docPointers = surface.listenerCount(surface.documentListeners, "pointerdown");
  const version = api.openedTabs.version;
  const anchor = itemNodes(mounted.tree())[1];

  const open = rightClick(anchor, 400, 300);
  assert.equal(open.defaultPrevented, true, "the host does not paint its own menu over ours");
  assert.equal(open.propagationStopped, true);
  await tick();
  let menu = menuNode(mounted.tree());
  assert.ok(menu, "the popup is rendered");
  assert.equal(menu.props.role, "menu");
  assert.deepEqual(menu.props.style, { left: "400px", top: "300px" });
  let commands = menuItems(menu);
  assert.deepEqual(commands.map((command) => command.children[0]), ["stripCloseOthers", "stripCloseLeft", "stripCloseRight"]);
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, false, false], "on B all three directions have work");
  assert.ok(commands.every((command) => command.props.type === "button" && command.props.className === "se-recent-menu-item"));
  assert.equal(surface.document.activeElement, commands[0], "opening moves focus to the first available command");
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1);
  assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers + 1);

  surface.emitDocument("pointerdown", event({ target: commands[1] }));
  await tick();
  assert.ok(menuNode(mounted.tree()), "a press inside the popup does not dismiss it");

  const down = event({ key: "ArrowDown" });
  surface.emitDocument("keydown", down);
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.propagationStopped, true);
  assert.equal(surface.document.activeElement, commands[1], "ArrowDown moves to the next command");
  surface.emitDocument("keydown", event({ key: "End" }));
  assert.equal(surface.document.activeElement, commands[2]);
  surface.emitDocument("keydown", event({ key: "ArrowDown" }));
  assert.equal(surface.document.activeElement, commands[0], "ArrowDown wraps");
  surface.emitDocument("keydown", event({ key: "ArrowUp" }));
  assert.equal(surface.document.activeElement, commands[2], "ArrowUp wraps too");
  surface.emitDocument("keydown", event({ key: "Home" }));
  assert.equal(surface.document.activeElement, commands[0]);

  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true);
  assert.equal(surface.document.activeElement.type, "button", "focus goes to the button inside the anchor item, not the wrapper");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "B");
  await tick();
  assert.equal(menuNode(mounted.tree()), null, "Escape closes the popup");
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys, "document key listener is removed");
  assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers);
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, version, "opening and dismissing never edit tabs");
  assert.deepEqual(opened, []);
});

test("closing left from the menu keeps its anchor, then closing right walks to it; a lone tab still offers the menu", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");

  // D is on screen. C's menu closes A and B behind it and must not navigate.
  rightClick(itemNodes(mounted.tree())[2], 450, 200);
  await tick();
  let commands = menuItems(menuNode(mounted.tree()));
  const version = api.openedTabs.version;
  const anchorButton = itemNodes(mounted.tree())[2].children[0];
  const clickLeft = event({});
  commands[1].props.onClick(clickLeft);
  assert.equal(clickLeft.defaultPrevented, true);
  assert.equal(clickLeft.propagationStopped, true);
  assert.equal(surface.document.activeElement, anchorButton, "the chosen command returns focus before the row shrinks");
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["c", "d"]);
  assert.equal(api.openedTabs.version, version + 1);
  assert.deepEqual(opened, [], "D stayed on screen because it was not closed");
  assert.equal(menuNode(mounted.tree()), null);
  let tree = mounted.tree();
  assert.deepEqual(tabNodes(tree).map((tab) => tab.children[1].children[0]), ["C", "D"]);
  assert.equal(surface.document.activeElement.type, "button");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "C");

  // C now has nothing on its left, so that one command is disabled. D is on screen and lies on the right.
  rightClick(itemNodes(tree)[0], 300, 180);
  await tick();
  commands = menuItems(menuNode(mounted.tree()));
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, true, false]);
  assert.equal(surface.document.activeElement, commands[0], "disabled commands are skipped when choosing initial focus");
  const clickRight = event({});
  commands[2].props.onClick(clickRight);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["c"]);
  assert.deepEqual(opened, ["c"], "the current session was among the targets, so the anchor opened first");
  assert.equal(api.openedTabs.version, version + 2, "one bump for each effective command");
  tree = mounted.tree();
  const [sole] = itemNodes(tree);
  assert.equal(itemNodes(tree).length, 1);
  assert.equal(sole.children[0].props.draggable, undefined, "a lone chip no longer carries the draggable attribute");
  assert.equal(typeof sole.props.onContextMenu, "function");
  assert.equal(sole.children.length, 1);

  // Right-click remains available on that last tab, with every direction visibly unavailable.
  rightClick(sole, 280, 160);
  await tick();
  const loneMenu = menuNode(mounted.tree());
  assert.ok(loneMenu);
  assert.deepEqual(menuItems(loneMenu).map((command) => command.props.disabled), [true, true, true]);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1, "the menu can still be dismissed with the keyboard");
  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(surface.document.activeElement.type, "button");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "C");
  await tick();
  assert.equal(menuNode(mounted.tree()), null);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
  assert.deepEqual(api.openedTabs.ids, ["c"]);
});

test("closing other tabs opens a background anchor first and leaves exactly that tab", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  rightClick(itemNodes(mounted.tree())[1], 320, 250);
  await tick();
  const commands = menuItems(menuNode(mounted.tree()));
  const anchorButton = itemNodes(mounted.tree())[1].children[0];
  const version = api.openedTabs.version;
  const click = event({});
  commands[0].props.onClick(click);
  assert.equal(surface.document.activeElement, anchorButton);
  await tick();
  assert.deepEqual(opened, ["b"], "the background anchor became the next session");
  assert.deepEqual(api.openedTabs.ids, ["b"]);
  assert.equal(api.openedTabs.version, version + 1, "the whole other side disappears in one publication");
  assert.equal(menuNode(mounted.tree()), null);
  assert.deepEqual(tabNodes(mounted.tree()).map((tab) => tab.children[1].children[0]), ["B"]);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
});

test("when the host refuses to open the anchor, closing other tabs changes neither the row nor its version", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened({ openSession: false });
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  rightClick(itemNodes(mounted.tree())[1], 320, 250);
  await tick();
  const menu = menuNode(mounted.tree());
  const commands = menuItems(menu);
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, false, false], "the command is available; the host decides whether the switch succeeds");
  const version = api.openedTabs.version;
  commands[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, [], "the host refused");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "not one background tab was closed");
  assert.equal(api.openedTabs.version, version, "no publication at all");
  assert.deepEqual(tabNodes(mounted.tree()).map((tab) => tab.children[1].children[0]), ["A", "B", "C", "D"]);
  assert.equal(menuNode(mounted.tree()), null);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys, "listeners are cleaned even when the command is refused");
});

test("the popup measures itself, flips at the lower-right edge, and dismisses on outside input, scroll, resize, blur or Tab", async (t) => {
  const { surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  const docPointers = surface.listenerCount(surface.documentListeners, "pointerdown");
  const docScrolls = surface.listenerCount(surface.documentListeners, "scroll");
  const winResize = surface.listenerCount(surface.windowListeners, "resize");
  const winBlur = surface.listenerCount(surface.windowListeners, "blur");
  surface.menuRect = { left: 0, top: 0, width: 220, height: 110, right: 220, bottom: 110 };
  const reopen = async (x = 1200, y = 750) => {
    rightClick(itemNodes(mounted.tree())[0], x, y);
    await tick(12);
    const menu = menuNode(mounted.tree());
    assert.ok(menu, "menu should be open");
    assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1);
    assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers + 1);
    assert.equal(surface.listenerCount(surface.documentListeners, "scroll"), docScrolls + 1);
    assert.equal(surface.listenerCount(surface.windowListeners, "resize"), winResize + 1);
    assert.equal(surface.listenerCount(surface.windowListeners, "blur"), winBlur + 1);
    return menu;
  };
  const expectClosed = async () => {
    await tick();
    assert.equal(menuNode(mounted.tree()), null);
    assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
    assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers);
    assert.equal(surface.listenerCount(surface.documentListeners, "scroll"), docScrolls);
    assert.equal(surface.listenerCount(surface.windowListeners, "resize"), winResize);
    assert.equal(surface.listenerCount(surface.windowListeners, "blur"), winBlur);
  };

  let menu = await reopen();
  assert.deepEqual(menu.props.style, { left: "980px", top: "640px" }, "the real 220x110 box flips above and left of the pointer");
  surface.emitDocument("pointerdown", event({ target: { outside: true } }));
  await expectClosed();

  await reopen();
  surface.emitDocument("scroll", event({ target: {} }));
  await expectClosed();

  menu = await reopen();
  surface.emitWindow("resize", event({}));
  await expectClosed();

  await reopen();
  surface.emitWindow("blur", event({}));
  await expectClosed();

  menu = await reopen();
  menu.props.onKeyDown(event({ key: "Tab" }));
  await expectClosed();
});

test("tabs keep the ordinary pointer until reordering begins, then ship a fixed grabbing ghost and reduced-motion rules; all dictionaries name the menu commands", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const tabRule = css.match(/\.se-recent-tab\{([^}]*)\}/)?.[1] ?? "";
  assert.match(tabRule, /cursor:pointer/, "an idle tab keeps the pointer, never the grab hand");
  assert.match(tabRule, /user-select:none;-webkit-user-select:none/, "presses on tabs never select their label");
  assert.doesNotMatch(tabRule, /cursor:grab|draggable|user-drag/);
  assert.doesNotMatch(css, /\.se-recent-tab\[draggable|\.se-recent-item\.is-drop-(?:before|after)/, "no native HTML drag-and-drop or insertion-line styling survives on recent tabs");
  assert.match(css, /\.se-recent-item\.is-dragging \.se-recent-tab,\.se-recent-item\.is-dragging \.se-recent-close\{opacity:0\}/, "the whole source, including its close glyph, is hidden behind the ghost");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-item\{pointer-events:none\}/, "tabs and close targets beneath the moving ghost cannot be clicked while reordering");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-tab,\.se-recent-strip\.is-reordering \.se-recent-close\{cursor:grabbing\}/, "grabbing appears only inside the exclusive reordering mode");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-item:not\(\.is-dragging\)\{transition:transform 180ms cubic-bezier\(\.2,\.8,\.2,1\);will-change:transform\}/, "neighbours make room with the landing animation");
  const ghostRule = css.match(/\.se-recent-ghost\{([^}]*)\}/)?.[1] ?? "";
  assert.match(ghostRule, /position:fixed/);
  assert.match(ghostRule, /z-index:130/);
  assert.match(ghostRule, /pointer-events:none/);
  assert.match(ghostRule, /cursor:grabbing/);
  assert.match(ghostRule, /box-shadow:/, "the lifted tab reads as a separate surface");
  assert.match(ghostRule, /will-change:transform/);
  assert.match(css, /body\.se-rtab-dragging,body\.se-rtab-dragging \*\{cursor:grabbing!important;user-select:none!important;-webkit-user-select:none!important\}/, "the grabbing cursor and selection lock cover the whole page during a drag");
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\s*\.se-recent-strip\.is-reordering \.se-recent-item:not\(\.is-dragging\)\{transition:none;will-change:auto\}\s*\.se-recent-ghost\{transition:none!important\}\s*\}/, "reduced motion removes both the neighbour glide and the ghost landing transition");
  assert.match(css, /\.se-recent-menu\{[^}]*position:fixed;[^}]*pointer-events:auto\}/);
  assert.match(css, /\.se-recent-menu-item:disabled\{[^}]*cursor:default\}/);
  const expected = {
    en: ["Close tabs to the left", "Close other tabs", "Close tabs to the right"],
    zh: ["关闭左侧标签页", "关闭其他标签页", "关闭右侧标签页"],
  };
  for (const lang of ["de", "en", "es", "fr", "ja", "ko", "pt", "ru", "zh", "zh-hant"]) {
    const dictionary = JSON.parse(readFileSync(new URL("../assets/i18n/" + lang + ".json", import.meta.url), "utf8")).settings;
    for (const key of ["stripCloseLeft", "stripCloseOthers", "stripCloseRight"]) {
      assert.equal(typeof dictionary[key], "string", lang + " " + key);
      assert.ok(dictionary[key].trim().length > 0, lang + " " + key + " is not blank");
      assert.notEqual(dictionary[key], key);
    }
    if (expected[lang]) assert.deepEqual(expected[lang], [dictionary.stripCloseLeft, dictionary.stripCloseOthers, dictionary.stripCloseRight]);
  }
});
