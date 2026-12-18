/**
 * Shared fake React hooks, timers, clipboard and DOM facade for the sidebar hover-preview tests.
 */
import { FIXED_NODES } from "../../src/constants.js";
import { loadClientBundle } from "./client-bundle.mjs";

export const ROOT = FIXED_NODES.root;
export const tick = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

export function createClock() {
  let now = 0;
  let nextId = 0;
  const tasks = new Map();
  return {
    get now() { return now; },
    get size() { return tasks.size; },
    setTimeout(fn, ms = 0) {
      const id = ++nextId;
      tasks.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) { tasks.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...tasks.entries()].filter(([, task]) => task.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
        if (!due.length) break;
        const [id, task] = due[0];
        tasks.delete(id);
        now = task.at;
        task.fn();
      }
      now = target;
    },
  };
}

let domEnvironment = { rect: null, cardHeight: 104 };
function createHoverHooks() {
  const slots = [];
  let cursor = 0;
  let pending = [];
  let dirty = false;
  let mounted = false;
  let tree = null;
  let props = {};
  let component = null;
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
  function draw() {
    cursor = 0;
    pending = [];
    tree = component(props);
    for (const slot of pending) {
      const cleanup = slot.cleanup;
      slot.cleanup = null;
      if (typeof cleanup === "function") cleanup();
      const result = slot.effect();
      if (typeof result === "function") slot.cleanup = result;
    }
  }
  const React = {
    Component: class { constructor(initialProps) { this.props = initialProps; } },
    Fragment: Symbol("Fragment"),
    memo: (type) => type,
    createPortal: (node) => node,
    createElement(type, elementProps, ...children) {
      const ref = elementProps?.ref;
      if (ref && typeof ref === "object") {
        const classes = String(elementProps.className ?? "").split(/\s+/);
        const kind = classes.includes("se-sbhover-anchor") ? "se-sbhover-anchor" : classes.includes("se-sbhover-card") ? "se-sbhover-card" : classes.join(" ");
        if (!ref.current || ref.current.fakeKind !== kind) {
          if (kind === "se-sbhover-anchor") {
            ref.current = { fakeKind: kind, getBoundingClientRect: () => domEnvironment.rect, contains: (target) => target === ref.current };
          } else if (kind === "se-sbhover-card") {
            ref.current = { fakeKind: kind, get offsetHeight() { return domEnvironment.cardHeight; }, contains: (target) => target === ref.current };
          } else {
            ref.current = { fakeKind: kind };
          }
        }
      }
      return { type, props: elementProps ?? {}, children };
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
  return {
    React,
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

const hooks = createHoverHooks();
export const clipboard = [];
export const { test: api } = loadClientBundle({
  react: hooks.React,
  navigator: { clipboard: { writeText: async (text) => { clipboard.push(text); } } },
  expose: [
    "T", "sidebarRowsOf", "SidebarRow", "SidebarHoverCard",
    "sidebarHoverPreviewOfSession", "sidebarHoverPreviewOfWorkspace", "sidebarHoverPreviewOfFolder", "sidebarHoverPreviewOfSpecialFolder", "sidebarHoverStatusesOf",
    "sidebarAggregateStatusesOf", "sidebarRollupKindOf",
    "sidebarHoverRelativeTime", "sidebarHoverCreatedTime", "sidebarCompactHoverPosition",
    "sidebarHoverDot", "alignSidebarSpinner",
    "createSidebarHoverGroup", "createSidebarHoverController",
  ],
});

function fakeTimers(t) {
  const clock = createClock();
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = clock.setTimeout;
  globalThis.clearTimeout = clock.clearTimeout;
  t.after(() => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; });
  return clock;
}

export function collect(node, match, out = []) {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    for (const child of node) collect(child, match, out);
    return out;
  }
  if (typeof node !== "object") return out;
  if (match(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, match, out);
  return out;
}
export const byClass = (node, name) => collect(node, (el) => String(el.props?.className ?? "").split(/\s+/).includes(name));
export const textOf = (node) => {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
};

export function mountCard(t, preview, options = {}) {
  const clock = fakeTimers(t);
  clipboard.length = 0;
  const rect = options.rect ?? { left: 24, top: 120, right: 264, bottom: 152 };
  domEnvironment = { rect, cardHeight: options.cardHeight ?? 104 };
  globalThis.window.matchMedia = () => ({ matches: true });
  const listeners = new Map();
  globalThis.window.addEventListener = (type, fn) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); };
  globalThis.window.removeEventListener = (type, fn) => { listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry !== fn)); };
  const mounted = hooks.mount(api.SidebarHoverCard, {
    preview, now: options.now ?? Date.now(), group: options.group ?? null, disabled: options.disabled ?? false, children: "row content",
  });
  t.after(() => mounted.unmount());
  const enter = () => mounted.tree().props.onPointerEnter({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => rect } });
  const card = () => byClass(mounted.tree(), "se-sbhover-card")[0] ?? null;
  return { clock, mounted, listeners, enter, card };
}
