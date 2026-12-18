/**
 * The swapped sidebar's compact hover preview: DSH's 800 ms dwell, warm hand-offs, pointer grace,
 * StateDot-like statuses, viewport placement, and click / keyboard title copy.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const ROOT = FIXED_NODES.root;
const tick = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function createClock() {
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
const clipboard = [];
const { test: api } = loadClientBundle({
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

function collect(node, match, out = []) {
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
const byClass = (node, name) => collect(node, (el) => String(el.props?.className ?? "").split(/\s+/).includes(name));
const textOf = (node) => {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
};

function mountCard(t, preview, options = {}) {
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

test("previews read the session and raw workspace facts without inventing missing values", () => {
  const dsh = { pending: "question", running: true, completed: false, subagents: 0 };
  const session = api.sidebarHoverPreviewOfSession({
    id: "s1", title: "fallback", displayTitle: "修复预览", cwd: "  C:\\work\\demo  ", createdAt: 100, lastPromptAt: 200, activityAt: 300,
    blank: false, archived: true, running: true, dsh,
  });
  assert.deepEqual(session, { kind: "session", title: "修复预览", cwd: "  C:\\work\\demo  ", at: 300, blank: false, archived: true, running: true, dsh });
  assert.equal(session.dsh, dsh);
  assert.deepEqual(api.sidebarHoverPreviewOfSession({ id: "s2", title: "只有标题", cwd: "   ", lastPromptAt: 200, createdAt: 100 }), {
    kind: "session", title: "只有标题", cwd: undefined, at: 200, blank: false, archived: false, running: false, dsh: null,
  });
  assert.equal(api.sidebarHoverPreviewOfSession({ title: "no id" }), null);
  assert.equal(api.sidebarHoverPreviewOfSession(null), null);

  const node = { kind: "workspace", name: "工作区", path: "C:\\tree\\demo", workspaceId: "ws", fixed: false };
  const raw = { id: "ws", title: "raw", path: "C:\\registry\\demo", createdAt: "2026-12-01T04:05:06.000Z" };
  assert.deepEqual(api.sidebarHoverPreviewOfWorkspace(node, raw), { kind: "workspace", title: "工作区", cwd: "C:\\registry\\demo", createdAt: Date.parse(raw.createdAt) });
  assert.deepEqual(api.sidebarHoverPreviewOfWorkspace(node, { path: "C:\\fallback" }), { kind: "workspace", title: "工作区", cwd: "C:\\fallback", createdAt: null });
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, fixed: true }, raw), null);
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, kind: "shortcut", shortcut: true }, raw), null);
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, kind: "folder" }, raw), null);

  const folder = { id: "f1", kind: "folder", name: "发布资料", parent: "w-ws", fixed: false };
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder, { count: 3, at: 987654 }), { kind: "folder", title: "发布资料", count: 3, at: 987654 });
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder), { kind: "folder", title: "发布资料", count: 0, at: null });
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder, { count: -2, at: NaN }), { kind: "folder", title: "发布资料", count: 0, at: null });
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, fixed: true }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, kind: "shortcut", shortcut: true }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, kind: "workspace" }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder(null, { count: 3, at: 987654 }), null);
});

test("status rows follow DSH priority: interaction, live work, subagents, unread, then idle", () => {
  const T = api.T;
  const idle = { kind: "idle", label: T("presentation.idle") };
  assert.deepEqual(api.sidebarHoverStatusesOf({}), [idle]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ running: true }), [{ kind: "run", label: T("presentation.running") }]);
  const pending = { kind: "warn", label: T("presentation.waitingApproval") };
  const subagents = { kind: "run", label: T("presentation.subagentsRunning", { n: 2 }) };
  const unread = { kind: "done", label: T("hover.unread") };
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "approval", running: true, completed: true, subagents: 2 } }), [pending, subagents, unread]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "plan-review", running: true, completed: false, subagents: 0 } }), [
    { kind: "warn", label: T("presentation.planAwaitingReview") },
  ], "pending interaction is the only status shown when no subagent or unread row follows it");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "question", running: false, completed: false, subagents: 0 } }), [
    { kind: "warn", label: T("presentation.waitingAnswer") },
  ], "a pending question supersedes idle too");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: null, running: true, completed: true, subagents: 0 } }), [
    { kind: "run", label: T("presentation.running") }, unread,
  ]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ running: true, dsh: { pending: null, running: false, completed: false, subagents: 0 } }), [idle],
    "an authoritative false from DSH wins over the plugin's own running flag");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: null, running: undefined, completed: false, subagents: 1 } }), [
    { kind: "run", label: T("presentation.subagentsRunning", { n: 1 }) },
  ]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ archived: true, running: true, dsh: { pending: null, running: false, completed: true, subagents: 0 } }), []);
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { completed: true } }), [unread]);
});

test("relative and creation time labels cover the native intervals", () => {
  const T = api.T;
  const ago = (value, unit, n) => T("hover.ago", { t: T(unit, { n }) });
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  assert.equal(api.sidebarHoverRelativeTime(now - 59_999, now), T("hover.justNow"));
  assert.equal(api.sidebarHoverRelativeTime(now - 60_000, now), ago(1, "hover.minute", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 59 * 60_000, now), ago(59, "hover.minute", 59));
  assert.equal(api.sidebarHoverRelativeTime(now - 60 * 60_000, now), ago(1, "hover.hour", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 24 * 3600_000, now), ago(1, "hover.day", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 30 * 86400_000, now), ago(1, "hover.month", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 364 * 86400_000, now), ago(12, "hover.month", 12));
  assert.equal(api.sidebarHoverRelativeTime(now - 365 * 86400_000, now), ago(1, "hover.year", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 800 * 86400_000, now), ago(2, "hover.year", 2));
  assert.equal(api.sidebarHoverRelativeTime(null, now), "");
  assert.equal(api.sidebarHoverRelativeTime(0, now), "");
  const created = new Date(2026, 11, 5, 7, 3).getTime();
  assert.equal(api.sidebarHoverCreatedTime(created), T("hover.created", { time: "2026-12-05 07:03" }));
  assert.equal(api.sidebarHoverCreatedTime(null), "");
});

test("compact placement sits beside the row, then flips, stacks, and clamps inside the viewport", () => {
  const vw = 1280, vh = 800, rect = { left: 24, top: 120, right: 264, bottom: 152 };
  assert.deepEqual(api.sidebarCompactHoverPosition(rect, 104, { width: vw, height: vh }), { left: 272, top: 120, placement: "right" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 24, top: 794, right: 264, bottom: 826 }, 104, { width: vw, height: 900 }), { left: 272, top: 788, placement: "right" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 300, top: 120, right: 500, bottom: 152 }, 104, { width: 500, height: vh }), { left: 48, top: 120, placement: "left" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 200, top: 100, right: 300, bottom: 132 }, 104, { width: 500, height: vh }), { left: 200, top: 140, placement: "below" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 300, right: 300, bottom: 332 }, 104, { width: 500, height: 400 }), { left: 100, top: 188, placement: "above" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 100, right: 200, bottom: 132 }, 150, { width: 300, height: 200 }), { left: 48, top: 42, placement: "held" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 100, right: 200, bottom: 132 }, 150, { width: 100, height: 100 }), { left: 8, top: 8, placement: "held" });
});

test("one dwell timer, mouse-only opening, cancellation on leave, and cancellation on destroy", () => {
  const clock = createClock();
  const rect = { left: 24, top: 120, right: 264, bottom: 152 };
  let changes = 0;
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes += 1; } });
  const enter = (pointerType = "mouse", box = rect) => controller.enterAnchor({ pointerType, currentTarget: { getBoundingClientRect: () => box } });
  globalThis.window.matchMedia = () => ({ matches: false });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => rect } });
  assert.equal(clock.size, 0, "a mouse on a device without hover waits for nothing");
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "touch", currentTarget: { getBoundingClientRect: () => rect } });
  assert.equal(clock.size, 0, "touch never opens the preview");
  enter("pen");
  assert.equal(clock.size, 1, "pen hovers like a mouse");
  clock.advance(799);
  assert.equal(controller.state.phase, "closed");
  clock.advance(1);
  assert.equal(controller.state.phase, "open");
  assert.deepEqual(controller.state, { phase: "open", copied: false, left: 272, top: 120, placement: "right" });
  assert.equal(changes, 1);

  controller.leave();
  assert.equal(controller.state.phase, "open");
  clock.advance(199);
  assert.equal(controller.state.phase, "open");
  clock.advance(1);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);

  enter();
  clock.advance(500);
  controller.leave();
  assert.equal(clock.size, 0, "leaving before the dwell cancels the timer");
  clock.advance(1000);
  assert.equal(controller.state.phase, "closed");
  const emitted = changes;
  enter();
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  controller.destroy();
  assert.equal(clock.size, 0);
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => rect } });
  clock.advance(2000);
  assert.equal(controller.state.phase, "closed");
  assert.equal(changes, emitted + 1);
});

test("a cold row restarts its dwell on re-entry while an open preview keeps hovering", () => {
  const clock = createClock();
  let changes = 0;
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes += 1; } });
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = () => controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  enter();
  clock.advance(500);
  enter();
  assert.equal(clock.size, 1, "only one dwell survives repeated entry");
  clock.advance(300);
  assert.equal(controller.state.phase, "closed");
  clock.advance(500);
  assert.equal(controller.state.phase, "open");
  enter();
  assert.equal(clock.size, 0, "re-entering an already open preview arms nothing");
  assert.equal(changes, 1);
  controller.leave();
  assert.equal(clock.size, 1);
  enter();
  assert.equal(clock.size, 0, "returning to the anchor cancels the grace timer");
  clock.advance(300);
  assert.equal(controller.state.phase, "open");
});

test("the grace window lets the pointer cross the gap to the card; a click outside dismisses it", () => {
  const clock = createClock();
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }) });
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = () => controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  enter();
  clock.advance(800);
  controller.leave();
  clock.advance(100);
  controller.enterCard();
  assert.equal(clock.size, 0, "entering the card cancels the close grace");
  clock.advance(500);
  assert.equal(controller.state.phase, "open");
  controller.leave();
  clock.advance(199);
  assert.equal(controller.state.phase, "open");
  clock.advance(1);
  assert.equal(controller.state.phase, "closed");

  enter();
  clock.advance(800);
  const child = { inside: true };
  const portalCard = { contains: (target) => target === child };
  controller.dismissFromAnchor({ target: child }, portalCard);
  assert.equal(controller.state.phase, "open", "events from the portalled card do not dismiss it as a row press");
  controller.enterCard();
  controller.dismissFromAnchor({ target: { row: true } }, portalCard);
  assert.equal(controller.state.phase, "closed");
  controller.enterCard();
  clock.advance(200);
  assert.equal(controller.state.phase, "closed");
});

test("the group is warm only while a preview is shown; the next row opens at once and closes after grace", () => {
  const clock = createClock();
  const group = api.createSidebarHoverGroup();
  const changes = [0, 0];
  const opts = (index) => ({ timers: clock, group, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes[index] += 1; } });
  const a = api.createSidebarHoverController(opts(0));
  const b = api.createSidebarHoverController(opts(1));
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = (ctrl) => ctrl.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  assert.equal(group.isWarm(), false);
  enter(a);
  assert.equal(group.isWarm(), false, "hovering, without a shown preview, does not warm neighbours");
  clock.advance(800);
  assert.equal(a.state.phase, "open");
  assert.equal(group.isWarm(), true);
  a.leave();
  clock.advance(100);
  enter(b);
  assert.equal(b.state.phase, "open", "the neighbouring row skips its dwell while the group is warm");
  assert.equal(a.state.phase, "closed", "only one compact preview stays shown");
  b.leave();
  clock.advance(199);
  assert.equal(b.state.phase, "open");
  clock.advance(1);
  assert.equal(b.state.phase, "closed");
  assert.equal(group.isWarm(), false);
  const c = api.createSidebarHoverController(opts(1));
  enter(c);
  assert.equal(c.state.phase, "closed");
  clock.advance(799);
  assert.equal(c.state.phase, "closed");
  clock.advance(1);
  assert.equal(c.state.phase, "open");
  assert.equal(changes[0], 2, "A emits for opening and for yielding to B");
  assert.equal(changes[1], 3, "B emits for opening and closing; C emits for opening");
});

test("disabled previews never open; enabling waits out the dwell and disabling closes immediately", () => {
  const clock = createClock();
  const controller = api.createSidebarHoverController({ timers: clock, disabled: true, getViewport: () => ({ width: 1280, height: 800 }) });
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(2000);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);
  controller.setDisabled(false);
  assert.equal(clock.size, 1, "the still-hovered row arms its dwell once enabled");
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  controller.setDisabled(true);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);
  controller.setDisabled(false);
  clock.advance(799);
  assert.equal(controller.state.phase, "closed");
  clock.advance(1);
  assert.equal(controller.state.phase, "open");
  controller.leave();
  controller.setDisabled(true);
  controller.setDisabled(false);
  clock.advance(1000);
  assert.equal(controller.state.phase, "closed", "a row the pointer already left does not reopen");
});

test("copy is single-flight, keeps the card's height for feedback, and forgets a result after closing", async () => {
  const clock = createClock();
  const calls = [];
  const writes = [];
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  let changes = 0;
  const controller = api.createSidebarHoverController({
    timers: clock,
    getViewport: () => ({ width: 1280, height: 800 }),
    onChange: () => { changes += 1; },
    writeText: (text) => { calls.push(text); const next = deferred(); writes.push(next); return next.promise; },
    cardElement: () => ({ offsetHeight: 92 }),
  });
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  const initialChanges = changes;
  const first = controller.copy("标题甲");
  const duplicate = controller.copy("标题甲");
  assert.equal(await duplicate, false);
  assert.deepEqual(calls, ["标题甲"], "a second trigger while the clipboard call is pending writes nothing");
  assert.equal(controller.getMinHeight(), null);
  writes[0].resolve(true);
  assert.equal(await first, true);
  assert.equal(controller.state.copied, true);
  assert.equal(controller.getMinHeight(), 92);
  assert.equal(changes, initialChanges + 1);
  assert.equal(await controller.copy("标题乙"), false, "pressing again while Copied is shown is ignored");
  assert.deepEqual(calls, ["标题甲"]);
  clock.advance(999);
  assert.equal(controller.state.copied, true);
  clock.advance(1);
  assert.equal(controller.state.copied, false);
  assert.equal(controller.getMinHeight(), null);
  assert.equal(changes, initialChanges + 2);

  const second = controller.copy("标题乙");
  assert.deepEqual(calls, ["标题甲", "标题乙"]);
  writes[1].resolve(false);
  assert.equal(await second, false, "a refused clipboard write shows no success state");
  assert.equal(controller.state.copied, false);
  assert.equal(controller.getMinHeight(), null);

  const third = controller.copy("标题丙");
  assert.deepEqual(calls, ["标题甲", "标题乙", "标题丙"]);
  controller.dismiss();
  writes[2].resolve(true);
  assert.equal(await third, false, "closing the card while the write is pending cancels its feedback");
  assert.equal(controller.state.phase, "closed");
  assert.equal(controller.state.copied, false);
  assert.equal(clock.size, 0);

  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(800);
  const failed = controller.copy("失败的复制");
  writes[3].resolve(true);
  controller.destroy();
  assert.equal(await failed, false);
  assert.equal(clock.size, 0);
});

test("SidebarHoverCard portals a real preview, cancels grace on the card, and closes on card leave", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const session = {
    id: "s1", title: "旧标题", displayTitle: "修复悬停预览", cwd: "C:\\work\\demo", activityAt: now - 5 * 60_000, blank: false, archived: false, running: true,
    dsh: { pending: "approval", running: true, completed: true, subagents: 2 },
  };
  const preview = api.sidebarHoverPreviewOfSession(session);
  const page = mountCard(t, preview, { now });
  assert.equal(page.card(), null);
  assert.equal(textOf(page.mounted.tree()), "row content");
  page.enter();
  page.clock.advance(799);
  await tick();
  assert.equal(page.card(), null);
  page.clock.advance(1);
  await tick();
  const card = page.card();
  assert.ok(card, "the docked preview is portalled as part of the anchor subtree");
  assert.equal(card.props.role, "button");
  assert.equal(card.props.tabIndex, 0);
  assert.equal(card.props["aria-label"], api.T("common.copy") + ": 修复悬停预览");
  assert.equal(card.props["data-placement"], "right");
  assert.equal(card.props.style.left, "272px");
  assert.equal(card.props.style.top, "120px");
  assert.equal(card.props.style.minHeight, undefined);
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "修复悬停预览");
  assert.equal(textOf(byClass(card, "se-sbhover-path")[0]), "C:\\work\\demo");
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(session.activityAt, now));
  assert.deepEqual(byClass(card, "se-sbhover-status").map(textOf), api.sidebarHoverStatusesOf(preview).map((status) => status.label));
  assert.equal(byClass(card, "se-sbhover-dot").length, 3);
  assert.equal(byClass(card, "is-run").length, 1, "the subagent row carries the running mark while pending supersedes the parent running row");
  assert.equal(byClass(card, "se-sbhover-spinner-track").length, 1);
  assert.equal(byClass(card, "se-sbhover-spinner-rotor").length, 1);
  assert.equal(byClass(card, "se-sbhover-spinner-clip").length, 2);
  assert.equal(byClass(card, "se-sbhover-spinner-arc").length, 2);
  assert.equal(page.listeners.get("scroll")?.length, 1);
  assert.equal(page.listeners.get("resize")?.length, 1);

  page.mounted.tree().props.onPointerLeave();
  page.clock.advance(100);
  page.card().props.onPointerEnter();
  page.clock.advance(500);
  await tick();
  assert.ok(page.card(), "entering the card cancels the close grace");
  page.card().props.onPointerLeave();
  page.clock.advance(199);
  await tick();
  assert.ok(page.card());
  page.clock.advance(1);
  await tick();
  assert.equal(page.card(), null);
  assert.equal(page.listeners.get("scroll")?.length ?? 0, 0);
  assert.equal(page.listeners.get("resize")?.length ?? 0, 0);
});

test("SidebarHoverCard copies with click and keyboard, reports Copied, and preserves its measured height", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const preview = api.sidebarHoverPreviewOfSession({ id: "s1", displayTitle: "复制这个标题", cwd: "C:\\work\\demo", activityAt: now - 60_000 });
  const page = mountCard(t, preview, { now, cardHeight: 108 });
  page.enter();
  page.clock.advance(800);
  await tick();
  assert.equal(page.card().props.style.top, "120px");
  page.card().props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题"]);
  let card = page.card();
  assert.ok(card.props.className.split(" ").includes("is-copied"));
  assert.equal(card.props.style.minHeight, "108px");
  assert.equal(textOf(byClass(card, "se-sbhover-copied")[0]), api.T("hover.copied"));
  assert.equal(byClass(card, "se-sbhover-title").length, 0, "the confirmation replaces the card body");
  assert.equal(textOf(byClass(page.mounted.tree(), "se-sbhover-live")[0]), api.T("hover.copied"));
  page.clock.advance(999);
  await tick();
  assert.equal(byClass(page.card(), "se-sbhover-copied").length, 1);
  page.clock.advance(1);
  await tick();
  card = page.card();
  assert.ok(card);
  assert.equal(card.props.className.split(" ").includes("is-copied"), false);
  assert.equal(card.props.style.minHeight, undefined);
  assert.equal(byClass(card, "se-sbhover-title").length, 1);

  let prevented = 0;
  card.props.onKeyDown({ key: " ", preventDefault() { prevented += 1; } });
  await tick();
  assert.equal(prevented, 1);
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题"]);
  page.clock.advance(1000);
  await tick();
  globalThis.window.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) });
  page.card().props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题"], "a selected range on the card suppresses the copy activation");
  delete globalThis.window.getSelection;
  page.card().props.onKeyDown({ key: "Enter", preventDefault() {} });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题", "复制这个标题"]);
  page.mounted.unmount();
  assert.equal(page.clock.size, 0, "unmounting clears pending copy and pointer timers");
});

test("a real workspace preview shows its directory and creation stamp; a blank session is informational only", async (t) => {
  const created = new Date(2026, 11, 1, 9, 5).getTime();
  const workspace = api.sidebarHoverPreviewOfWorkspace(
    { kind: "workspace", name: "发布工作区", path: "C:\\tree", fixed: false },
    { id: "ws", path: "C:\\work\\release", createdAt: new Date(created).toISOString() },
  );
  clipboard.length = 0;
  const page = mountCard(t, workspace, { now: created + 60_000, rect: { left: 24, top: 794, right: 264, bottom: 826 } });
  page.clock.advance(800);
  await tick();
  assert.equal(page.card(), null, "nothing opens before the pointer enters");
  page.enter();
  page.clock.advance(800);
  await tick();
  let card = page.card();
  assert.equal(card.props.style.left, "272px");
  assert.equal(card.props.style.top, "688px", "a low row pulls the preview up to the bottom viewport margin");
  assert.equal(card.props["data-placement"], "right");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "发布工作区");
  assert.equal(textOf(byClass(card, "se-sbhover-path")[0]), "C:\\work\\release");
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverCreatedTime(created));
  assert.equal(byClass(card, "se-sbhover-status").length, 0);
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["C:\\work\\release"]);
  page.mounted.unmount();
  assert.equal(page.clock.size, 0);

  const blank = api.sidebarHoverPreviewOfSession({ id: "new", title: "新会话", createdAt: created, blank: true });
  const blankPage = mountCard(t, blank, { now: created });
  blankPage.enter();
  blankPage.clock.advance(800);
  await tick();
  const info = blankPage.card();
  assert.ok(info);
  assert.equal(info.props.role, undefined);
  assert.equal(info.props.tabIndex, undefined);
  assert.equal(info.props.className.split(" ").includes("is-copyable"), false);
  assert.equal(byClass(info, "se-sbhover-time").length, 0);
  assert.equal(byClass(info, "se-sbhover-path").length, 0);
  assert.equal(byClass(info, "se-sbhover-status").length, 1);
  assert.equal(textOf(byClass(info, "se-sbhover-status")[0]), api.T("presentation.idle"));
  blankPage.mounted.unmount();
});

test("a folder preview shows its full name, visible session count and newest activity, and copies its name", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const folder = api.sidebarHoverPreviewOfFolder({ id: "f1", kind: "folder", name: "发布资料与历史会话归档", parent: "w-ws" }, { count: 3, at: now - 300000 });
  const page = mountCard(t, folder, { now });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  assert.equal(card.props.role, "button");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "发布资料与历史会话归档");
  assert.equal(textOf(byClass(card, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "3" }));
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 300000, now));
  assert.equal(byClass(card, "se-sbhover-path").length, 0, "a plugin folder is not a directory on disk");
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "a folder does not inherit a child's status");
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["发布资料与历史会话归档"]);
  assert.equal(textOf(byClass(page.mounted.tree(), "se-sbhover-copied")[0]), api.T("hover.copied"));
  page.mounted.unmount();
  assert.equal(page.clock.size, 0);

  const empty = api.sidebarHoverPreviewOfFolder({ kind: "folder", name: "空文件夹" }, {});
  const emptyPage = mountCard(t, empty, { now });
  emptyPage.enter();
  emptyPage.clock.advance(800);
  await tick();
  const emptyCard = emptyPage.card();
  assert.ok(emptyCard);
  assert.equal(textOf(byClass(emptyCard, "se-sbhover-title")[0]), "空文件夹");
  assert.equal(textOf(byClass(emptyCard, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "0" }));
  assert.equal(byClass(emptyCard, "se-sbhover-time").length, 0, "no session activity means no invented timestamp");
  assert.equal(emptyCard.props.role, "button", "the folder name remains useful even while the folder is empty");
});

test("sidebar rows preview sessions, real workspaces and plugin folders from their existing facts, dropping only the duplicate title tooltip", () => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const workspaceNode = { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} };
  const folderNode = { id: "f-1", kind: "folder", name: "Folder", parent: "w-ws", createdAt: 123 };
  const nodes = {
    [ROOT]: { id: ROOT, parent: "" }, "w-ws": workspaceNode, "f-1": folderNode,
    f2: { id: "f2", kind: "folder", name: "Empty", parent: "w-ws" },
  };
  const data = {
    tree: { nodes, children: { [ROOT]: ["w-ws"], "w-ws": ["f-1", "f2"], "f-1": [], f2: [] } },
    sessions: [{ id: "sess-1", workspaceId: "ws", title: "回退标题", displayTitle: "会话标题", cwd: "C:\\work\\demo", home: "f-1", createdAt: now - 90000, activityAt: now - 300000, blank: false, archived: false, isSubagent: false }],
    workspaces: { workspaces: [{ id: "ws", title: "Work", path: "C:\\work\\release", createdAt: "2026-12-01T04:05:06.000Z" }] },
  };
  const dshStatuses = new Map([["sess-1", { running: true, pendingInteraction: null, completionUnread: true }]]);
  const rows = api.sidebarRowsOf({ data, dshStatuses, query: "", layout: "tree", archive: "all", openIds: new Set(["w-ws", "f-1"]), now });
  const workspace = rows.find((row) => row.id === "w-ws");
  const folder = rows.find((row) => row.id === "f-1");
  const emptyFolder = rows.find((row) => row.id === "f2");
  const session = rows.find((row) => row.id === "sess-1");
  const run = { key: "running", kind: "run", label: api.T("presentation.running"), count: 1 };
  const done = { key: "done", kind: "done", label: api.T("hover.unread"), count: 1 };
  assert.deepEqual(workspace.preview, { kind: "workspace", title: "Work", cwd: "C:\\work\\release", createdAt: Date.parse("2026-12-01T04:05:06.000Z"), statuses: [run, done] });
  assert.deepEqual(folder.preview, { kind: "folder", title: "Folder", count: 1, at: now - 300000, statuses: [run, done] });
  assert.deepEqual(emptyFolder.preview, { kind: "folder", title: "Empty", count: 0, at: null, statuses: [] });
  assert.equal(workspace.status, "done", "green completed outranks the running ring on the single container icon");
  assert.equal(folder.status, "done");
  assert.equal(emptyFolder.status, undefined, "an idle container has no status icon");
  assert.equal(session.status, undefined, "a session keeps its own single StateDot");
  assert.equal(session.preview.kind, "session");
  assert.equal(session.preview.title, "会话标题");
  assert.equal(session.preview.cwd, "C:\\work\\demo");
  assert.equal(session.preview.at, now - 300000);
  assert.equal(session.preview.dsh.running, true);
  assert.equal(session.preview.dsh.completed, true);

  const render = (row) => api.SidebarRow({ row, depth: 0, open: true, activeId: "", onToggle() {}, onOpen() {}, trigger: () => null });
  assert.equal(render(session).props.title, undefined, "the custom card replaces the browser's duplicate title bubble");
  assert.equal(render(workspace).props.title, undefined);
  assert.equal(render(folder).props.title, undefined, "a folder with a preview also drops the browser title bubble");
  assert.equal(render(emptyFolder).props.title, undefined, "even an empty folder still explains itself on hover");
  const plain = { ...session, id: "plain", preview: undefined };
  assert.equal(render(plain).props.title, "会话标题");
  const rollup = (row) => byClass(render(row), "se-sbtree-rollup");
  assert.equal(rollup(workspace).length, 1);
  assert.equal(rollup(workspace)[0].props.className, "se-sbtree-dot se-sbtree-rollup is-done");
  assert.equal(rollup(workspace)[0].props.role, "img");
  assert.equal(rollup(workspace)[0].props["aria-label"], api.T("presentation.running") + " · " + api.T("hover.unread"));
  assert.equal(rollup(folder)[0].props.className, "se-sbtree-dot se-sbtree-rollup is-done");
  assert.equal(rollup(emptyFolder).length, 0);
  assert.equal(rollup(session).length, 0);
  assert.equal(rollup({ ...workspace, status: "warn" })[0].props.className, "se-sbtree-dot se-sbtree-rollup is-warn");
  assert.equal(rollup({ ...workspace, status: "run" })[0].props.className, "se-sbtree-dot se-sbtree-rollup is-run");
});

test("aggregate statuses count every effective non-idle state and choose one icon by priority", () => {
  const T = api.T;
  const preview = (dsh, extra = {}) => api.sidebarHoverPreviewOfSession({ id: "s", title: "Session", ...extra, dsh });
  const idle = preview({ pending: null, running: false, completed: false, subagents: 0 });
  const archived = preview({ pending: null, running: false, completed: true, subagents: 0 }, { archived: true });
  const approval = preview({ pending: "approval", running: true, completed: true, subagents: 2 });
  const approvalAgain = preview({ pending: "approval", running: true, completed: false, subagents: 0 });
  assert.deepEqual(api.sidebarAggregateStatusesOf([approval, approvalAgain]), [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 2 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 2 }), count: 1, subagents: 2 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 1 },
  ], "pending sessions still report their effective subagent and unread states; the shared pending state counts two sessions");

  const rolled = api.sidebarAggregateStatusesOf([
    idle, archived, approval,
    preview({ pending: "question", running: true, completed: true, subagents: 1 }),
    preview({ pending: "plan-review", running: false, completed: false, subagents: 0 }),
    preview({ pending: null, running: true, completed: true, subagents: 0 }),
    preview({ pending: null, running: false, completed: true, subagents: 3 }),
  ]);
  assert.deepEqual(rolled, [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 1 },
    { key: "pending:plan-review", kind: "warn", label: T("presentation.planAwaitingReview"), count: 1 },
    { key: "pending:question", kind: "warn", label: T("presentation.waitingAnswer"), count: 1 },
    { key: "running", kind: "run", label: T("presentation.running"), count: 1 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 6 }), count: 3, subagents: 6 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 4 },
  ]);
  assert.deepEqual(api.sidebarAggregateStatusesOf([]), []);
  assert.deepEqual(api.sidebarAggregateStatusesOf([idle, archived]), [], "idle and archived-unread sessions add no line");
  assert.deepEqual(rolled.map((status) => status.label).includes(T("presentation.idle")), false);

  const kind = (previews) => api.sidebarRollupKindOf(api.sidebarAggregateStatusesOf(previews));
  const running = preview({ pending: null, running: true, completed: false, subagents: 0 });
  const done = preview({ pending: null, running: false, completed: true, subagents: 0 });
  assert.equal(kind([idle, archived]), "");
  assert.equal(kind([running]), "run");
  assert.equal(kind([preview({ pending: null, running: false, completed: false, subagents: 2 })]), "run", "only subagents running still spins");
  assert.equal(kind([api.sidebarHoverPreviewOfSession({ id: "legacy", title: "Legacy", running: true })]), "run", "the legacy running flag still works when no live status is attached");
  assert.equal(kind([preview({ pending: null, running: false, completed: false, subagents: 0 }, { running: true })]), "", "the live status map takes priority over the stale legacy flag");
  assert.equal(kind([running, done]), "done", "green beats the spinning ring");
  assert.equal(kind([done, approval]), "warn", "orange pending beats green");
  for (const pending of ["approval", "plan-review", "question"]) {
    assert.equal(kind([preview({ pending, running: false, completed: false, subagents: 0 })]), "warn");
  }
});

function rollupFixture() {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const nodes = {
    [ROOT]: { id: ROOT, parent: "" },
    "w-ws": { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} },
    "w-empty": { id: "w-empty", type: "workspace", kind: "workspace", name: "Empty", path: "C:\\empty", workspaceId: "empty", homeWorkspaceId: "empty", parent: ROOT, accepts: {} },
    "f-1": { id: "f-1", kind: "folder", name: "Release", parent: "w-ws", createdAt: 123 },
    "g-1": { id: "g-1", kind: "folder", name: "Nested", parent: "f-1", createdAt: 456 },
    "fixed-f": { id: "fixed-f", type: "folder", kind: "favorites", name: "Fixed view", parent: ROOT, fixed: true },
    // The host stores a workspace target's raw registry id; only its tree node is prefixed with w-.
    "sc-1": { id: "sc-1", type: "shortcut", kind: "shortcut", name: "", parent: ROOT, ref: "w-ws", shortcutKind: "workspace", targetId: "ws" },
  };
  const session = (id, home, extra = {}) => ({
    id, title: id, displayTitle: id, workspaceId: "ws", cwd: "C:\\work\\demo", home,
    createdAt: now - 90000, activityAt: now - 60000, blank: false, archived: false, isSubagent: false, ...extra,
  });
  const sessions = [
    session("s-wait", "f-1"),
    session("s-work", "f-1"),
    session("s-answer", "g-1"),
    session("s-plan", "g-1"),
    session("s-done", "g-1"),
    session("s-idle", "f-1"),
    session("s-old", "g-1", { archived: true }),
    session("s-blank", "f-1", { blank: true }),
    session("sub-hidden", "f-1", { isSubagent: true, parentSession: "s-work" }),
    session("sub-wait", "f-1", { isSubagent: true, parentSession: "s-wait" }),
  ];
  const dshStatuses = new Map([
    ["s-wait", { running: true, pendingInteraction: "approval", completionUnread: false }],
    ["s-work", { running: true, pendingInteraction: null, completionUnread: false }],
    ["s-answer", { running: false, pendingInteraction: { kind: "question" }, completionUnread: true }],
    ["s-plan", { running: false, pendingInteraction: "plan-review", completionUnread: false }],
    ["s-done", { running: false, pendingInteraction: null, completionUnread: true }],
    ["s-idle", { running: false, pendingInteraction: null, completionUnread: false }],
    ["s-old", { running: false, pendingInteraction: null, completionUnread: true }],
    ["s-blank", { running: true, pendingInteraction: "approval", completionUnread: true }],
    ["sub-hidden", { running: true, pendingInteraction: null, completionUnread: true }],
    ["sub-wait", { running: true, pendingInteraction: null, completionUnread: false }],
  ]);
  const data = {
    tree: {
      nodes,
      children: {
        [ROOT]: ["w-ws", "w-empty", "fixed-f", "sc-1"], "w-ws": ["f-1"], "f-1": ["g-1"], "g-1": [], "w-empty": [], "fixed-f": [], "sc-1": [],
      },
    },
    sessions,
    workspaces: [
      { id: "ws", title: "Work", path: "C:\\work\\demo", createdAt: "2026-12-01T04:05:06.000Z" },
      { id: "empty", title: "Empty", path: "C:\\empty", createdAt: "2026-12-02T04:05:06.000Z" },
    ],
  };
  return { data, dshStatuses, now };
}

function rollupRows(options = {}) {
  const fixture = rollupFixture();
  return api.sidebarRowsOf({
    data: fixture.data, dshStatuses: fixture.dshStatuses, now: fixture.now,
    query: "", layout: "tree", archive: "all", openIds: new Set(["w-ws", "f-1", "g-1"]), ...options,
  });
}

test("workspace and folder rows aggregate their visible descendants bottom-up, even while collapsed", () => {
  const T = api.T;
  const rows = rollupRows();
  const rowOf = (id, list = rows) => list.find((row) => row.id === id);
  const full = [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 1 },
    { key: "pending:plan-review", kind: "warn", label: T("presentation.planAwaitingReview"), count: 1 },
    { key: "pending:question", kind: "warn", label: T("presentation.waitingAnswer"), count: 1 },
    { key: "running", kind: "run", label: T("presentation.running"), count: 1 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 2 }), count: 2, subagents: 2 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 2 },
  ];
  for (const id of ["w-ws", "f-1"]) {
    assert.deepEqual(rowOf(id).preview.statuses, full, id + " includes direct, nested, and subagent activity");
    assert.equal(rowOf(id).status, "warn", "pending approval outranks green and running");
  }
  assert.deepEqual(rowOf("g-1").preview.statuses, [full[1], full[2], full[5]], "a nested folder only reports its own subtree");
  assert.equal(rowOf("g-1").status, "warn");
  assert.equal(rowOf("s-wait").dot, "warn", "the child session keeps its own StateDot");
  assert.equal(rowOf("s-idle").dot, "", "idle children add neither line nor icon");
  assert.equal(rows.some((row) => row.id === "s-blank"), false);
  assert.equal(rows.some((row) => row.id === "sub-hidden"), false);

  assert.equal(rowOf("w-empty").status, undefined);
  assert.deepEqual(rowOf("w-empty").preview.statuses, []);
  assert.equal(rowOf("fixed-f").status, undefined);
  assert.deepEqual(rowOf("fixed-f").preview, { kind: "folder", title: "Fixed view", count: 0, at: null, statuses: [] }, "a fixed folder still has a folder card, with no invented sessions");
  assert.equal(rowOf("sc-1").status, "warn", "a shortcut mirrors the target's aggregate instead of collecting a second status itself");
  assert.deepEqual(rowOf("sc-1").preview, {
    kind: "workspace", title: "Work", cwd: "C:\\work\\demo", createdAt: Date.parse("2026-12-01T04:05:06.000Z"), statuses: full,
  }, "its card describes the real workspace, never a shortcut-kind pseudo folder");

  const collapsed = rollupRows({ openIds: new Set(["w-ws"]) });
  assert.equal(rowOf("g-1", collapsed), undefined, "the nested folder is not drawn while its parent is closed");
  assert.deepEqual(rowOf("w-ws", collapsed).preview.statuses, full);
  assert.deepEqual(rowOf("f-1", collapsed).preview.statuses, full, "a closed folder still summarizes every descendant");

  const hiddenArchive = rollupRows({ archive: "hide" });
  assert.deepEqual(rowOf("w-ws", hiddenArchive).preview.statuses, full);
  const archivedOnly = rollupRows({ archive: "only" });
  for (const id of ["w-ws", "f-1", "g-1"]) {
    assert.equal(rowOf(id, archivedOnly).status, undefined, "an archived unread reminder does not color its container");
    assert.deepEqual(rowOf(id, archivedOnly).preview.statuses, []);
  }

  const only = (id, entry) => rowOf("w-ws", rollupRows({ dshStatuses: new Map([[id, entry]]) }));
  assert.equal(only("s-done", { running: false, pendingInteraction: null, completionUnread: true }).status, "done", "completed alone turns the container icon green");
  assert.equal(only("s-work", { running: true, pendingInteraction: null, completionUnread: false }).status, "run", "live work alone shows the spinning ring");
  const idleRows = rollupRows({ dshStatuses: new Map() });
  assert.equal(rowOf("w-ws", idleRows).status, undefined);
  assert.deepEqual(rowOf("w-ws", idleRows).preview.statuses, []);
});

test("workspace and folder hover cards list all aggregated non-idle statuses with their counts", async (t) => {
  const previews = new Map(rollupRows().map((row) => [row.id, row.preview]));
  const labels = [
    api.T("presentation.waitingApproval"), api.T("presentation.planAwaitingReview"), api.T("presentation.waitingAnswer"),
    api.T("presentation.running"), api.T("presentation.subagentsRunning", { n: 2 }), api.T("hover.unread"),
  ];
  for (const id of ["w-ws", "f-1"]) {
    const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const page = mountCard(t, previews.get(id), { now });
    page.enter();
    page.clock.advance(800);
    await tick();
    const card = page.card();
    assert.ok(card);
    const statusRows = byClass(card, "se-sbhover-status");
    assert.equal(statusRows.length, 6, id + " shows all six aggregated statuses");
    assert.deepEqual(statusRows.map((row) => row.props["data-status"]), ["pending:approval", "pending:plan-review", "pending:question", "running", "subagents", "done"]);
    assert.deepEqual(byClass(card, "se-sbhover-status-label").map(textOf), labels);
    assert.deepEqual(statusRows.map((row) => byClass(row, "se-sbhover-dot")[0].props.className), [
      "se-sbhover-dot is-warn", "se-sbhover-dot is-warn", "se-sbhover-dot is-warn",
      "se-sbhover-dot is-run", "se-sbhover-dot is-run", "se-sbhover-dot is-done",
    ]);
    assert.deepEqual(byClass(card, "se-sbhover-status-count").map(textOf), ["2"], "only a repeated state needs a right-aligned session count; subagents already shows its total");
    assert.equal(textOf(statusRows[5]), api.T("hover.unread") + "2");
    assert.equal(byClass(card, "se-sbhover-spinner-rotor").length, 2, "both running and the subagent line spin");
  assert.equal(textOf(card).includes(api.T("presentation.idle")), false);
    page.mounted.unmount();
  }

  const idle = rollupRows({ dshStatuses: new Map() }).find((row) => row.id === "w-ws").preview;
  const page = mountCard(t, idle, { now: new Date(2026, 11, 18, 12, 0, 0).getTime() });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  assert.equal(byClass(card, "se-sbhover-title").length, 1);
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "an idle container card has no status lines, not even an idle line");
});

const nodeChildren = (node) => (node?.children ?? []).flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false);
const classesIn = (node) => collect(node, (el) => typeof el.props?.className === "string").map((el) => el.props.className);
const spinnerShape = (dot) => classesIn(dot);
const RUNNING_SPINNER_SHAPE = [
  "se-sbhover-dot is-run", "se-sbhover-spinner-track", "se-sbhover-spinner-rotor",
  "se-sbhover-spinner-clip", "se-sbhover-spinner-arc", "se-sbhover-spinner-clip", "se-sbhover-spinner-arc",
];
const runningOnly = () => new Map([["s-work", { running: true, pendingInteraction: null, completionUnread: false }]]);
const renderTreeRow = (row) => api.SidebarRow({ row, depth: 0, open: true, activeId: "", onToggle() {}, onOpen() {}, trigger: () => null });

test("container status hugs the title after its glyph and before the trailing count and time", () => {
  const rows = rollupRows({ dshStatuses: runningOnly() });
  const rowOf = (id) => rows.find((row) => row.id === id);
  for (const [id, kind, title] of [["w-ws", "run", "Work"], ["f-1", "run", "Release"]]) {
    const row = rowOf(id);
    assert.equal(row.status, kind);
    const view = renderTreeRow(row);
    const [label] = byClass(view, "se-sbtree-label");
    assert.ok(label, id + " groups its title and status");
    const children = nodeChildren(label);
    assert.deepEqual(children.map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-" + kind]);
    assert.equal(textOf(children[0]), title);
    assert.equal(byClass(children[1], "se-sbhover-dot").length, 1, "the rollup reuses the shared StateDot primitive");
    const classes = classesIn(view);
    const at = (name) => classes.findIndex((value) => value.split(/\s+/).includes(name));
    assert.ok(at("se-sbtree-glyph") < at("se-sbtree-label"), "the leading status slot is gone: glyph comes first");
    assert.ok(at("se-sbtree-label") < at("se-sbtree-name") && at("se-sbtree-name") < at("se-sbtree-rollup"), "the status follows the title");
    assert.ok(at("se-sbtree-rollup") < at("se-sbtree-count") && at("se-sbtree-count") < at("se-sbtree-time"), "count and time stay trailing");
    assert.equal(byClass(view, "se-sbtree-rollup")[0].props["aria-label"], row.preview.statuses.map((status) => status.label).join(" · "));
  }
  for (const status of ["warn", "done"]) {
    const view = renderTreeRow({ ...rowOf("w-empty"), status, preview: { ...rowOf("w-empty").preview, statuses: [{ kind: status, label: status }] } });
    assert.deepEqual(nodeChildren(byClass(view, "se-sbtree-label")[0]).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-" + status]);
    assert.equal(byClass(byClass(view, "se-sbtree-rollup")[0], "se-sbhover-dot")[0].props.className, "se-sbhover-dot is-" + status);
  }
  const empty = renderTreeRow(rowOf("w-empty"));
  assert.equal(byClass(empty, "se-sbtree-label").length, 0, "an idle or empty container keeps its plain name without a status slot");
  assert.equal(nodeChildren(empty).some((child) => child.props.className === "se-sbtree-name"), true);
});

test("sidebar sessions, container rollups and hover cards share one running spinner and one document-timeline phase", async (t) => {
  const rows = rollupRows({ dshStatuses: runningOnly() });
  const rowOf = (id) => rows.find((row) => row.id === id);
  const sessionDot = byClass(renderTreeRow(rowOf("s-work")), "se-sbhover-dot")[0];
  const workspaceRollup = byClass(renderTreeRow(rowOf("w-ws")), "se-sbtree-rollup")[0];
  const folderRollup = byClass(renderTreeRow(rowOf("f-1")), "se-sbtree-rollup")[0];
  const workspaceDot = byClass(workspaceRollup, "se-sbhover-dot")[0];
  const folderDot = byClass(folderRollup, "se-sbhover-dot")[0];
  for (const dot of [sessionDot, workspaceDot, folderDot]) {
    assert.ok(dot);
    assert.deepEqual(spinnerShape(dot), RUNNING_SPINNER_SHAPE, "the track, rotor and two clipped breathing arcs are the only spinner DOM");
    assert.equal(dot.props["data-state"], "ongoing");
    assert.equal(dot.props.ref, api.alignSidebarSpinner, "every run dot mounts the same stable clock ref");
  }
  assert.equal(workspaceDot, nodeChildren(workspaceRollup)[0], "the workspace dot is inside its title group");
  assert.equal(folderDot, nodeChildren(folderRollup)[0], "the folder dot is inside its title group");
  const warn = byClass(renderTreeRow(rollupRows().find((row) => row.id === "s-wait")), "se-sbhover-dot")[0];
  assert.equal(warn.props.className, "se-sbhover-dot is-warn", "solid row dots also come from the shared primitive");

  const preview = rowOf("w-ws").preview;
  const page = mountCard(t, preview, { now: new Date(2026, 11, 18, 12, 0, 0).getTime() });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  const cardDots = byClass(card, "se-sbhover-dot");
  assert.equal(cardDots.length, 1);
  assert.deepEqual(spinnerShape(cardDots[0]), RUNNING_SPINNER_SHAPE, "the card renders exactly the row spinner markup");
  assert.equal(cardDots[0].props.ref, sessionDot.props.ref, "card, session and rollup share the same clock entry point");
});

test("spinner alignment pins each running animation to timeline zero, with a negative shared-phase fallback", () => {
  const animations = [{ startTime: 97.5 }, { startTime: null }, { startTime: 42 }];
  const calls = [];
  let styleWrites = 0;
  api.alignSidebarSpinner({ getAnimations(options) { calls.push(options); return animations; }, style: { setProperty() { styleWrites += 1; } } });
  assert.deepEqual(calls, [{ subtree: true }]);
  assert.deepEqual(animations.map((animation) => animation.startTime), [0, 0, 0], "rotor and both arcs start at document time zero, regardless of mount time");
  assert.equal(styleWrites, 0, "the fallback delay must not be layered on top of an aligned start time");

  let lockedWrites = 0;
  const partlyLocked = [{ get startTime() { return 10; }, set startTime(_value) { throw new Error("not ready"); } }, { startTime: 6 }];
  assert.doesNotThrow(() => api.alignSidebarSpinner({ getAnimations: () => partlyLocked, style: { setProperty() { lockedWrites += 1; } } }));
  assert.equal(partlyLocked[1].startTime, 0, "one locked animation does not prevent the others from aligning");
  assert.equal(lockedWrites, 0);

  for (const root of [
    { style: { setProperty(name, value) { calls.push([name, value]); } } },
    { getAnimations: () => [], style: { setProperty(name, value) { calls.push([name, value]); } } },
  ]) {
    calls.length = 0;
    api.alignSidebarSpinner(root);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "--se-sbhover-phase");
    const match = /^-([\d.]+)ms$/.exec(calls[0][1]);
    assert.ok(match, "the fallback delay is expressed in milliseconds: " + calls[0][1]);
    assert.ok(Number(match[1]) >= 0 && Number(match[1]) < 1500, "the negative delay lies inside the 1.5s cycle");
  }
  assert.doesNotThrow(() => api.alignSidebarSpinner(null));
  assert.doesNotThrow(() => api.alignSidebarSpinner({ getAnimations() { throw new Error("not styled yet"); }, style: { setProperty() { throw new Error("read only"); } } }));
});


test("fixed folder views use the same folder-card facts with their localised label", () => {
  const node = { id: "f-favorites", type: "folder", kind: "folder", fixed: true, name: "收藏" };
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, { title: "Favorites", count: 3.9, at: 987654 }),
    { kind: "folder", title: "Favorites", count: 3, at: 987654 });
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, { title: "Favorites", count: -1, at: Infinity }),
    { kind: "folder", title: "Favorites", count: 0, at: null });
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, {}), { kind: "folder", title: "", count: 0, at: null });
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, fixed: false }, { title: "Favorites" }), null, "ordinary folders go through the folder helper");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, shortcut: true }, { title: "Favorites" }), null, "a shortcut must be described from its target, not as a fixed folder");
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder({ ...node, kind: "favorites" }, { title: "Favorites" }), { kind: "folder", title: "Favorites", count: 0, at: null }, "real fixed views name their role in kind, not the word folder");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, type: "workspace", kind: "workspace" }, { title: "Favorites" }), null, "a Workspace is never described as a folder view");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder(null, { title: "Favorites" }), null);
});

function shortcutFixture() {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const folder = (id, kind, name, parent, extra = {}) => ({ id, type: "folder", kind, name, parent, fixed: false, ...extra });
  const shortcut = (id, shortcutKind, targetId, ref = "", parent = "f-ungrouped") => ({ id, type: "shortcut", kind: "shortcut", name: "", parent, shortcutKind, targetId, ...(ref ? { ref } : {}) });
  const nodes = {
    [ROOT]: { id: ROOT, type: "folder", kind: "root", fixed: true, parent: "", name: "根目录" },
    "w-ws": { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree\\work", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} },
    "w-idle": { id: "w-idle", type: "workspace", kind: "workspace", name: "Empty", path: "C:\\tree\\empty", workspaceId: "idle", homeWorkspaceId: "idle", parent: ROOT, accepts: {} },
    "f-1": { id: "f-1", type: "folder", kind: "folder", name: "Release", parent: "w-ws", homeWorkspaceId: "ws", accepts: { session: true, folder: true, workspace: true, shortcut: true } },
    "f-ungrouped": { id: "f-ungrouped", type: "folder", kind: "ungrouped", name: "未分组", fixed: true, parent: ROOT, accepts: { session: true, folder: true, workspace: true, shortcut: true } },
    "f-favorites": { id: "f-favorites", type: "folder", kind: "favorites", name: "收藏", fixed: true, parent: ROOT, accepts: { shortcut: true } },
    "f-todos": { id: "f-todos", type: "folder", kind: "todos", name: "待办", fixed: true, parent: ROOT, accepts: { shortcut: true } },
    "f-all": { id: "f-all", type: "folder", kind: "all", name: "所有会话", fixed: true, parent: ROOT, accepts: {} },
    "f-trash": { id: "f-trash", type: "folder", kind: "trash", name: "回收站", fixed: true, parent: ROOT, accepts: {} },
    "sc-ws": shortcut("sc-ws", "workspace", "ws", "w-ws"),
    "sc-folder": shortcut("sc-folder", "folder", "f-1", "f-1"),
    "sc-fav": shortcut("sc-fav", "folder", "f-favorites", "f-favorites"),
    // Real fixed containers hold the membership pointers: the session itself keeps its workspace home.
    "sc-s1": shortcut("sc-s1", "session", "s1", "", "f-favorites"),
    "sc-s2": shortcut("sc-s2", "session", "s2", "", "f-todos"),
    "sc-gone": shortcut("sc-gone", "folder", "missing"),
  };
  const children = {
    [ROOT]: ["f-ungrouped", "f-favorites", "f-todos", "w-ws", "w-idle"],
    "f-ungrouped": ["sc-ws", "sc-folder", "sc-fav", "sc-gone"],
    "w-ws": ["f-1"], "f-1": [], "w-idle": [], "f-favorites": ["sc-s1"], "f-todos": ["sc-s2"], "f-all": [], "f-trash": [],
    "sc-ws": [], "sc-folder": [], "sc-fav": [], "sc-s1": [], "sc-s2": [], "sc-gone": [],
  };
  const data = {
    tree: { nodes, children },
    sessions: [
      { id: "s1", displayTitle: "修复预览", title: "fallback", workspaceId: "ws", cwd: "C:\\work\\demo", home: "f-1", createdAt: now - 180000, activityAt: now - 60000, blank: false, archived: false, isSubagent: false },
      { id: "s2", displayTitle: "空闲会话", workspaceId: null, cwd: "C:\\loose", home: "f-ungrouped", createdAt: now - 70000, activityAt: now - 30000, blank: false, archived: false, isSubagent: false },
    ],
    workspaces: [
      { id: "ws", title: "Work raw", path: "C:\\registry\\work", createdAt: "2026-12-01T04:05:06.000Z" },
      { id: "idle", title: "Empty raw", path: "C:\\registry\\empty", createdAt: "2026-12-02T04:05:06.000Z" },
    ],
  };
  const dshStatuses = new Map([["s1", { running: true, pendingInteraction: null, completionUnread: true }]]);
  return { now, data, dshStatuses };
}

function shortcutRows() {
  const fixture = shortcutFixture();
  return {
    ...fixture,
    rows: api.sidebarRowsOf({
      data: fixture.data, dshStatuses: fixture.dshStatuses, now: fixture.now,
      query: "", layout: "tree", archive: "all", openIds: new Set([ROOT, "f-ungrouped", "f-favorites", "f-todos", "w-ws", "f-1"]),
    }),
  };
}

test("a session shortcut wears the live target's complete normal session face, never a container tag", () => {
  const { now, rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const normal = rowOf("s1");
  const pointer = rowOf("sc-s1");
  assert.equal(normal.type, "session");
  assert.equal(pointer.type, "node", "identity remains the shortcut so it never becomes a second session row");
  assert.equal(pointer.kind, "shortcut");
  assert.equal(pointer.id, "sc-s1");
  assert.deepEqual(pointer.preview, normal.preview, "the card is built from the target's live facts and status");
  for (const key of ["title", "dot", "at", "time", "pinned", "archived"]) assert.deepEqual(pointer[key], normal[key], key + " mirrors the real session");
  assert.equal(pointer.status, undefined, "a session keeps its own dot rather than a container rollup");
  assert.equal(pointer.dot, "run");
  assert.equal(pointer.time, api.T("sidebar.min", { 0: 1 }), "the compact row label is the normal relative time, like its live target");

  const calls = [];
  const render = (row, extra = {}) => api.SidebarRow({
    row, depth: row.depth, open: false, activeId: "s1", onOpen: (id) => calls.push(["open", id]),
    onArchive: (r) => calls.push(["archive", r.id, r.targetId]), onPin: (r) => calls.push(["pin", r.id, r.targetId]), ...extra,
  });
  const real = render(normal);
  const face = render(pointer);
  assert.equal(face.props.role, "treeitem");
  assert.equal(face.props["aria-selected"], "true", "the shortcut marks the open target session exactly like the real row");
  assert.equal(face.props["aria-current"], "true");
  assert.equal(face.props.title, undefined, "its hover card replaces the duplicate browser tooltip");
  assert.equal(real.props.className, face.props.className, "same row class, active mark and height as a real open session");
  assert.deepEqual(nodeChildren(face).map((child) => child.props.className), nodeChildren(real).map((child) => child.props.className), "dot, name, time and hover actions occupy the same cells");
  assert.equal(textOf(byClass(face, "se-sbtree-name")[0]), "修复预览");
  assert.equal(byClass(face, "se-sbtree-tag").length, 0);
  assert.equal(byClass(face, "se-sbtree-jump").length, 0, "session shortcuts are normal sessions, with no container jump mark");
  assert.equal(byClass(face, "se-sbtree-glyph").length, 0);
  face.props.onClick();
  assert.deepEqual(calls.pop(), ["open", "s1"], "the press opens the target session, never the s-… reference id");
  const actions = byClass(face, "se-sbtree-act");
  assert.equal(actions.length, 2);
  const archive = actions.find((button) => button.props.title === api.T("common.archive"));
  const pin = actions.find((button) => button.props.title === api.T("common.pin"));
  archive.props.onClick();
  pin.props.onClick();
  assert.deepEqual(calls.splice(0), [["archive", "sc-s1", "s1"], ["pin", "sc-s1", "s1"]], "row verbs are forwarded with their real target for the host action handler");
});

test("workspace and folder shortcuts wear normal container faces, a jump mark, and reveal their actual target", () => {
  const { rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const calls = [];
  const render = (row, extra = {}) => api.SidebarRow({
    row, depth: row.depth, open: false, activeId: "", onOpen: (id) => calls.push(["open", id]), onToggle: (id) => calls.push(["toggle", id]),
    onReveal: (id) => calls.push(["reveal", id]), onArchive() {}, onPin() {}, onNewSession() {}, trigger: () => null, ...extra,
  });

  for (const [id, targetId, kind, title] of [["sc-ws", "w-ws", "workspace", "Work"], ["sc-folder", "f-1", "folder", "Release"]]) {
    const normal = rowOf(targetId);
    const pointer = rowOf(id);
    assert.equal(pointer.kind, "shortcut");
    assert.equal(pointer.type, "node");
    assert.equal(pointer.shortcut, true);
    assert.equal(pointer.presentationKind, kind, id + " is drawn as its target's kind");
    assert.equal(pointer.revealId, targetId, "a raw workspace registry id is resolved to the real w- row");
    assert.equal(pointer.title, title, "no 快捷方式 label replaces or prefixes the target title");
    assert.equal(pointer.status, normal.status, "it mirrors the target's single rollup icon");
    assert.equal(pointer.status, "done");
    assert.equal(pointer.count, normal.count);
    assert.equal(pointer.time, normal.time);
    assert.deepEqual(pointer.preview, normal.preview, "its hover card is the normal target card with the same aggregate statuses");
    const real = render(normal);
    const face = render(pointer);
    assert.equal(face.props.title, undefined, "the hover card, not the browser tooltip, explains the pointer");
    const classes = face.props.className.split(/\s+/);
    assert.ok(classes.includes("se-sbtree-node"));
    assert.ok(classes.includes("is-shortcut"));
    assert.equal(classes.includes("is-workspace"), kind === "workspace", "a workspace pointer keeps the workspace accent, a folder stays quiet");
    assert.equal(byClass(face, "se-sbtree-tag").length, 0, "the old 快捷方式 text tag is gone");
    assert.equal(textOf(face).includes(api.T("common.shortcut")), false, "no extra word competes with a normal container title");
    assert.deepEqual(byClass(face, "se-sbtree-glyph")[0].children[0].props, byClass(real, "se-sbtree-glyph")[0].children[0].props, "same target glyph as the normal row");
    assert.equal(textOf(byClass(face, "se-sbtree-name")[0]), textOf(byClass(real, "se-sbtree-name")[0]));
    assert.deepEqual(byClass(face, "se-sbtree-count").map(textOf), byClass(real, "se-sbtree-count").map(textOf));
    assert.deepEqual(byClass(face, "se-sbtree-time").map(textOf), byClass(real, "se-sbtree-time").map(textOf));
    const [label] = byClass(face, "se-sbtree-label");
    assert.deepEqual(nodeChildren(label).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-done", "se-sbtree-jump"], "the jump arrow follows the title and its rollup, before trailing facts");
    assert.equal(byClass(real, "se-sbtree-jump").length, 0, "only the pointer carries the extra mark");
    const [jump] = byClass(face, "se-sbtree-jump");
    assert.equal(jump.props.role, "img");
    assert.equal(jump.props["aria-label"], api.T("common.shortcut"));
    assert.equal(jump.children[0].props.name, "external");
    assert.equal(jump.children[0].props.size, 11);
    face.props.onClick();
    assert.deepEqual(calls.splice(0), [["reveal", targetId]], id + " jumps to and unfolds the real target row only; it neither toggles itself nor opens a session");
  }

  const idle = rowOf("w-idle");
  assert.equal(idle.status, undefined);
  assert.deepEqual(idle.preview, { kind: "workspace", title: "Empty", cwd: "C:\\registry\\empty", createdAt: Date.parse("2026-12-02T04:05:06.000Z"), statuses: [] });
  const noRollup = render({ ...rowOf("sc-ws"), status: undefined, preview: idle.preview });
  assert.deepEqual(nodeChildren(byClass(noRollup, "se-sbtree-label")[0]).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-jump"], "an idle container still groups its title with the jump mark, without inventing a status dot");
});

test("fixed folders and shortcuts to them get real folder cards, including a shortcut's target facts", async (t) => {
  const { now, rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const labels = { "f-ungrouped": api.T("common.ungrouped"), "f-favorites": api.T("common.favorites"), "f-todos": api.T("common.toDo") };
  for (const [id, title] of Object.entries(labels)) {
    const row = rowOf(id);
    assert.equal(row.preview.kind, "folder", id + " is still a special folder, now with a card");
    assert.equal(row.preview.title, title);
    assert.equal(row.title, title);
    assert.equal(row.status ?? "", api.sidebarRollupKindOf(row.preview.statuses), id + " draws the rollup its card explains");
    const view = renderTreeRow(row);
    assert.equal(view.props.title, undefined, "its card replaces the duplicate browser tooltip");
    assert.equal(byClass(view, "se-sbtree-jump").length, 0, "the real special folder is not itself a pointer");
    assert.equal(byClass(view, "se-sbtree-tooltip").length, 0);
  }
  const liveStatuses = [{ key: "running", kind: "run", label: api.T("presentation.running"), count: 1 }, { key: "done", kind: "done", label: api.T("hover.unread"), count: 1 }];
  // Unfiled has one home session and four visible pointer rows. Pointers count as rows, never as
  // their targets' whole session lists. The session pointer contributes its live target facts.
  assert.deepEqual(rowOf("f-ungrouped").preview, { kind: "folder", title: api.T("common.ungrouped"), count: 5, at: now - 30000, statuses: [] }, "a special folder carries the same live facts as an ordinary folder card; pointers to other containers do not borrow their targets' session rollups");
  assert.equal(rowOf("f-ungrouped").count, 5);
  assert.equal(rowOf("f-ungrouped").status, undefined, "its only home session is idle, so no rollup is invented from folder pointers");
  // Favorites and To-dos are not homes. Their sessions arrive only as references; the fixed
  // folder and its pointer must count and summarize them from those actual visible rows.
  assert.deepEqual(rowOf("f-favorites").preview, { kind: "folder", title: api.T("common.favorites"), count: 1, at: now - 60000, statuses: liveStatuses });
  assert.equal(rowOf("f-favorites").status, "done");
  assert.equal(rowOf("f-favorites").time, api.T("sidebar.min", { 0: 1 }));
  assert.deepEqual(rowOf("f-todos").preview, { kind: "folder", title: api.T("common.toDo"), count: 1, at: now - 30000, statuses: [] }, "a todo with only an idle session has a count and activity, but no invented rollup");
  assert.equal(rowOf("f-todos").status, undefined);
  const todoPointer = rowOf("sc-s2");
  assert.equal(todoPointer.targetId, "s2");
  assert.deepEqual(todoPointer.preview, rowOf("s2").preview, "a todo pointer still presents its live target session, not the todo folder");
  assert.equal(todoPointer.count, undefined, "a session face has no container count");

  const pointer = rowOf("sc-fav");
  assert.equal(pointer.presentationKind, "folder");
  assert.equal(pointer.revealId, "f-favorites");
  assert.equal(pointer.title, api.T("common.favorites"));
  assert.deepEqual(pointer.preview, rowOf("f-favorites").preview, "a pointer to a fixed folder shows that folder's normal card, not a workspace or a broken-shortcut card");
  const normalGlyph = byClass(renderTreeRow(rowOf("f-favorites")), "se-sbtree-glyph")[0].children[0].props;
  const face = api.SidebarRow({ row: pointer, depth: pointer.depth, open: false, onReveal: (id) => { pointer.jumped = id; }, onToggle() {}, onOpen() {} });
  assert.deepEqual(byClass(face, "se-sbtree-glyph")[0].children[0].props, normalGlyph, "the pointer keeps the star icon of Favorites");
  assert.equal(byClass(face, "se-sbtree-jump").length, 1);
  face.props.onClick();
  assert.equal(pointer.jumped, "f-favorites");

  const missing = rowOf("sc-gone");
  assert.equal(missing.preview, undefined);
  assert.equal(missing.revealId, "");
  assert.equal(missing.title, api.T("presentation.brokenShortcut"));

  // The real card component renders the ordinary folder preview produced for a fixed folder and
  // for its pointer. Its title is also the copy payload in both cases.
  clipboard.length = 0;
  const page = mountCard(t, rowOf("f-ungrouped").preview, { now });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card, "hovering a special folder opens a card");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), api.T("common.ungrouped"));
  assert.equal(textOf(byClass(card, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "5" }));
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 30000, now));
  assert.equal(byClass(card, "se-sbhover-path").length, 0);
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "the unfiled view has no live sessions: its pointers to containers do not copy their targets' rollups");
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, [api.T("common.ungrouped")]);
  page.mounted.unmount();

  clipboard.length = 0;
  const pointerPage = mountCard(t, rowOf("sc-fav").preview, { now });
  pointerPage.enter();
  pointerPage.clock.advance(800);
  await tick();
  const pointerCard = pointerPage.card();
  assert.ok(pointerCard, "a pointer to Favorites gets the folder card too");
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-title")[0]), api.T("common.favorites"));
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "1" }));
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 60000, now));
  assert.deepEqual(byClass(pointerCard, "se-sbhover-status").map((status) => status.props["data-status"]), ["running", "done"], "a pointer to a populated special folder shows the same live summary as that folder");
  assert.equal(byClass(pointerCard, "se-sbhover-path").length, 0, "the folder preview has no invented directory");
  pointerCard.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, [api.T("common.favorites")]);
  pointerPage.mounted.unmount();
});

test("panel CSS keeps one rotating spinner implementation and lets a long title ellipsize before its status", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.equal(css.includes("se-sbtree-spin"), false, "the separate pseudo-element spinner is gone");
  assert.equal(/\.se-sbtree-dot(?:\.[\w-]+)*::(?:before|after)/.test(css), false, "the status cell draws no pseudo-element dot or ring of its own");
  assert.equal(css.match(/animation:se-sbhover-(?:rotate|breathe-left|breathe-right) /g)?.length, 3, "only the shared rotor and two arcs rotate or breathe");
  assert.equal(css.match(/animation-delay:var\(--se-sbhover-phase,0ms\)/g)?.length, 3, "all three animations honor the same fallback phase");
  assert.ok(css.includes(".se-sbtree-label{flex:1;min-width:0;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,8px);margin-right:12px}"));
  assert.ok(css.includes(".se-sbtree-label .se-sbtree-name{flex:0 1 auto;margin-right:0}"), "the name shrinks with ellipsis while the non-shrinking status cell stays visible");
  assert.match(css, /\.se-sbhover-spinner-track,\.se-sbhover-spinner-arc\{[^}]*border-radius:50%;corner-shape:round\}/, "the ring opts out of DSH's squircle corners");
  assert.match(css, /\.se-sbhover-dot:not\(\.is-run\)::after\{[^}]*border-radius:50%;corner-shape:round/, "solid status dots stay circular too");
});
