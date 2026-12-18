/**
 * Shared fake React hooks, timers, DOM surface and bundle loaders for opened-mode tab strip tests.
 */
import assert from "node:assert/strict";
import { loadClientBundle } from "./client-bundle.mjs";

const EXPOSE = [
  "stripRows", "stripPrefs", "RecentStrip", "openedTabs", "closeOpenedTab", "stripTab",
  "moveStripTabIds", "stripCloseTargets", "stripMenuPosition", "moveOpenedTab", "closeOpenedTabs",
];

export const tick = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

export const session = (id, extra = {}) => ({
  id, title: id, updatedAt: 0, origin: "user", blank: false, retainedBy: { mainView: 0 }, ...extra,
});

/** Open `ids` from left to right and leave `current` on screen, as the host's live hooks would. */
export function openInOrder(api, ids, current) {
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

export const itemNodes = (tree) => tree.children.filter((child) => String(child?.props?.className ?? "").split(" ")[0] === "se-recent-item");
export const tabNodes = (tree) => itemNodes(tree).map((item) => item.children[0]);
export const ghostNode = (tree) => tree.children.find((child) => String(child?.props?.className ?? "").split(" ").includes("se-recent-ghost")) ?? null;
export const titlesOf = (tree) => tabNodes(tree).map((tab) => tab.children[1].children[0]);
export const menuNode = (tree) => tree.children.find((child) => child?.props?.className === "se-recent-menu") ?? null;
export const menuItems = (menu) => menu.children.filter((child) => child?.props?.role === "menuitem");

// ── pure reordering ────────────────────────────────────────────────────────────────────────────────────────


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

export function loadInteractive(options = {}) {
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

export function loadClassic(options = {}) {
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

export const event = (init = {}) => ({
  defaultPrevented: false,
  propagationStopped: false,
  preventDefault() { this.defaultPrevented = true; },
  stopPropagation() { this.propagationStopped = true; },
  ...init,
});

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function mountOpened(options = {}, ids = ["a", "b", "c", "d"], current = "d") {
  const loaded = loadInteractive(options);
  const row = openInOrder(loaded.api, ids, current);
  const strip = loaded.mountStrip(loaded.api, row.list);
  await tick();
  return { ...loaded, ...row, mounted: strip.mounted };
}

export const rightClick = (item, x = 400, y = 300) => {
  const ev = event({ clientX: x, clientY: y, currentTarget: item });
  item.props.onContextMenu(ev);
  return ev;
};

export const pressTab = (surface, tree, index, x, y = 20, init = {}) => {
  const tab = tabNodes(tree)[index];
  const ev = event({
    pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true,
    clientX: x, clientY: y, currentTarget: tab, target: tab, ...init,
  });
  tab.props.onPointerDown(ev);
  return ev;
};

export const movePointer = (surface, x, y, init = {}) => {
  const ev = event({ pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, ...init });
  surface.emitDocument("pointermove", ev);
  return ev;
};

export const releasePointer = (surface, x, y, init = {}) => {
  const ev = event({ pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true, clientX: x, clientY: y, ...init });
  surface.emitDocument("pointerup", ev);
  return ev;
};

export const stripClass = (tree) => tree.props.className;

export const assertGestureFinished = (surface, mounted) => {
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
