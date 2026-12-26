/**
 * The tree sidebar remembers which branches were unfolded. These tests mount the real SidebarTree from
 * the shipped bundle against a small stateful host: clicks must repaint at once, PUT the complete list,
 * and a fresh mount/page must restore it from the settings document (including across a fresh origin).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const EXPOSE = ["SidebarTree", "SidebarRow"];
const ROOT = FIXED_NODES.root;
const WORKSPACE_KEY = "w-ws-1";
const WORKSPACE_ID = "ws-1";
const FOLDER_KEY = "n-f-notes";
const SESSION_ID = "sess-1";
const TREE = {
  nodes: {
    [ROOT]: { id: ROOT, parent: "" },
    [WORKSPACE_KEY]: {
      id: WORKSPACE_KEY, type: "workspace", kind: "workspace", name: "演示工作区", path: "C:\\work\\demo",
      workspaceId: WORKSPACE_ID, homeWorkspaceId: WORKSPACE_ID, parent: ROOT, accepts: {},
    },
    [FOLDER_KEY]: { id: FOLDER_KEY, type: "folder", kind: "folder", name: "研究", parent: WORKSPACE_KEY, accepts: {} },
  },
  children: { [ROOT]: [WORKSPACE_KEY], [WORKSPACE_KEY]: [FOLDER_KEY], [FOLDER_KEY]: [] },
};
const SESSIONS = [{
  id: SESSION_ID, workspaceId: WORKSPACE_ID, title: "记忆展开的会话", displayTitle: "记忆展开的会话",
  cwd: "C:\\work\\demo", home: FOLDER_KEY, createdAt: 1700000000000, activityAt: 1700000000000,
  blank: false, archived: false, isSubagent: false,
}];

const tick = async (turns = 24) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** A persistent, reviewable host: settings survive a new client bundle just as they survive a DSH restart. */
function createBackend(expanded = []) {
  const state = {
    expanded: [...expanded], revision: 1, failWrites: 0, gateWrites: false, holdReads: false,
    pendingReads: [], pendingWrites: [], puts: [],
  };
  const sidebarNow = () => ({ mode: "tree", layout: "tree", archive: "hide", entry: true, expanded: [...state.expanded] });
  const fetch = recordingFetch(async (call) => {
    const path = call.url.replace(/^.*\/session-navigator\/api/, "");
    if (call.method === "GET" && path === "/settings") {
      const answer = { ok: true, result: { settings: { shell: { sidebar: sidebarNow() } }, revision: state.revision } };
      if (!state.holdReads) return answer;
      return await new Promise((resolve) => state.pendingReads.push({ call, release: () => resolve(answer) }));
    }
    if (call.method === "GET" && path.startsWith("/bootstrap")) {
      return { ok: true, result: { tree: TREE, sessions: SESSIONS, workspaces: { workspaces: [{ id: WORKSPACE_ID, title: "演示工作区", path: "C:\\work\\demo", createdAt: "2026-12-01T04:05:06.000Z" }] } } };
    }
    if (call.method === "PUT" && path === "/settings") {
      state.puts.push(call);
      if (state.gateWrites) await new Promise((resolve) => state.pendingWrites.push({ call, release: resolve }));
      if (state.failWrites > 0) {
        state.failWrites -= 1;
        return { ok: false, code: "bad-request", error: "settings disk full" };
      }
      const patch = call.body?.shell?.sidebar ?? {};
      // Same shallow group merge as mergeSettings: unrelated groups are absent from this patch and survive.
      if (Object.hasOwn(patch, "expanded")) state.expanded = [...patch.expanded];
      state.revision += 1;
      return { ok: true, result: { settings: { shell: { sidebar: sidebarNow() } }, revision: state.revision } };
    }
    return { ok: true, result: {} };
  });
  return { state, fetch };
}

/** The same small persistent-hook runtime as workspace-menu.test.mjs, with a remount that starts clean hooks. */
function createHooks() {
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
    if (!Array.isArray(slot.deps) || slot.deps.length !== deps.length) return true;
    return deps.some((value, index) => !Object.is(value, slot.deps[index]));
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
    createElement: (type, elementProps, ...children) => ({ type, props: elementProps ?? {}, children }),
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
    useMemo(compute, deps) {
      const slot = slotAt();
      if (changed(slot, deps)) {
        slot.value = compute();
        slot.initialized = true;
        slot.deps = deps;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      const slot = slotAt();
      if (changed(slot, deps)) {
        slot.value = fn;
        slot.initialized = true;
        slot.deps = deps;
      }
      return slot.value;
    },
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
          pending = [];
          dirty = false;
        },
      };
    },
  };
}

const collect = (node, match, out = []) => {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) { for (const child of node) collect(child, match, out); return out; }
  if (typeof node !== "object") return out;
  if (match(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, match, out);
  return out;
};
const textOf = (node) => {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return textOf(node.children);
};
const emptyEvents = () => ({ addEventListener() {}, removeEventListener() {} });

/** One loaded plugin page. Calling mount again after unmount uses the same module, like closing/reopening the sidebar. */
function createClient(t, backend) {
  const document = {
    visibilityState: "visible", ...emptyEvents(), querySelector: () => null, getElementById: () => null,
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, addEventListener() {} }),
    head: { appendChild() {} }, body: { appendChild() {}, contains: () => false }, documentElement: {},
    createTextNode: () => ({}),
  };
  const hooks = createHooks();
  const { bundle, test: api } = loadClientBundle({ react: hooks.React, document, fetch: backend.fetch, expose: EXPOSE });
  const disposers = [];
  bundle.apply({
    locale: { register: () => () => {}, bind: () => () => "" },
    inject: () => () => {},
    slots: { inject: () => () => {}, register: () => () => {}, registerFactory: () => () => {} },
    effect(callback) { const dispose = callback(); if (typeof dispose === "function") disposers.push(dispose); return () => {}; },
    get: () => undefined,
  });
  let live = null;
  t.after(() => { if (live) live.unmount(); for (const dispose of disposers.splice(0)) dispose(); });
  const page = {
    api,
    mount() {
      live = hooks.mount(api.SidebarTree, {
        useContextMenu: () => ({ getTriggerProps: () => ({ onContextMenu() {} }) }),
        renderFactorySlot: () => null,
      });
      return live;
    },
    row(mounted, id) {
      const found = collect(mounted.tree(), (element) => element.type === api.SidebarRow && element.props?.row?.id === id)[0];
      return found?.props ?? null;
    },
    hint(mounted) {
      const found = collect(mounted.tree(), (element) => String(element.props?.className ?? "").split(" ").includes("se-sbtree-hint"))[0];
      return found ? textOf(found) : "";
    },
  };
  return page;
}

test("restores saved branches from the fresh origin, saves a collapse, and restores it on remount and reload", async (t) => {
  const backend = createBackend([WORKSPACE_KEY, FOLDER_KEY]);
  const page = createClient(t, backend);
  const first = page.mount();
  await tick();
  assert.equal(page.row(first, WORKSPACE_KEY).open, true, "the workspace branch comes back open");
  assert.equal(page.row(first, FOLDER_KEY).open, true, "the nested folder comes back open");
  assert.ok(page.row(first, SESSION_ID), "descendants of restored branches paint without another click");
  assert.equal(backend.state.puts.length, 0, "restoring is not a new preference write");

  const folder = page.row(first, FOLDER_KEY);
  folder.onToggle(folder.row.id);
  await tick();
  assert.equal(page.row(first, FOLDER_KEY).open, false, "the click folds the branch immediately");
  assert.equal(page.row(first, SESSION_ID), null, "its child is no longer drawn");
  assert.equal(backend.state.puts.length, 1);
  assert.deepEqual(backend.state.puts[0].body, { shell: { sidebar: { expanded: [ROOT, WORKSPACE_KEY] } } });
  assert.equal(backend.state.puts[0].keepalive, true, "the small preference write may finish after the panel closes");
  assert.equal(backend.state.puts[0].headers["if-match"], undefined, "a branch gesture never cites another settings edit's revision");
  assert.deepEqual(backend.state.expanded, [ROOT, WORKSPACE_KEY]);

  // Closing/unmounting the tree leaves the module-held order intact; reopening uses it rather than starting at root-only.
  first.unmount();
  const second = page.mount();
  await tick();
  assert.equal(page.row(second, WORKSPACE_KEY).open, true);
  assert.equal(page.row(second, FOLDER_KEY).open, false, "the remount remembers the collapse");
  assert.equal(page.row(second, SESSION_ID), null);
  second.unmount();

  // A brand-new bundle is a refreshed page: no shared memory, only the settings document on the host.
  const reloaded = createClient(t, backend);
  const third = reloaded.mount();
  await tick();
  assert.equal(reloaded.row(third, WORKSPACE_KEY).open, true);
  assert.equal(reloaded.row(third, FOLDER_KEY).open, false);
  assert.equal(reloaded.row(third, SESSION_ID), null);
  assert.equal(backend.state.puts.length, 1, "the fresh page restored the last list without writing it back");
});

test("rapid toggles write one ordered snapshot at a time and the final list is the one that lands", async (t) => {
  const backend = createBackend([WORKSPACE_KEY, FOLDER_KEY]);
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  backend.state.gateWrites = true;
  const folder = page.row(mounted, FOLDER_KEY);
  folder.onToggle(folder.row.id);
  await tick();
  assert.equal(backend.state.puts.length, 1, "the first gesture starts its write immediately");
  assert.deepEqual(backend.state.puts[0].body.shell.sidebar.expanded, [ROOT, WORKSPACE_KEY]);

  // The first PUT is still unanswered. A second click on another branch must not launch a competing PUT.
  const workspace = page.row(mounted, WORKSPACE_KEY);
  workspace.onToggle(workspace.row.id);
  await tick();
  assert.equal(backend.state.puts.length, 1);
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, false, "the UI still responds at once");
  assert.equal(backend.state.pendingWrites.length, 1);

  backend.state.pendingWrites.shift().release();
  await tick();
  assert.equal(backend.state.puts.length, 2, "the queued snapshot follows only after the first answer");
  assert.deepEqual(backend.state.puts[1].body.shell.sidebar.expanded, [ROOT], "the stale first snapshot is never replayed over the newer one");
  assert.deepEqual(backend.state.expanded, [ROOT, WORKSPACE_KEY], "only the first write has landed so far");
  backend.state.pendingWrites.shift().release();
  await tick();
  assert.deepEqual(backend.state.expanded, [ROOT], "the final persisted state includes both collapses");
  assert.equal(backend.state.puts.length, 2, "coalesced gestures cost one follow-up write");
});

test("a click made before the first settings read answers wins over that stale restore", async (t) => {
  const backend = createBackend([]);
  backend.state.holdReads = true;
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, false, "the root starts open; no record has arrived yet");
  assert.ok(backend.state.pendingReads.length >= 1);
  const workspace = page.row(mounted, WORKSPACE_KEY);
  workspace.onToggle(workspace.row.id);
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, true);
  assert.deepEqual(backend.state.expanded, [ROOT, WORKSPACE_KEY], "the gesture is saved even while the read is outstanding");
  backend.state.holdReads = false;
  for (const pending of backend.state.pendingReads.splice(0)) pending.release();
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, true, "the old empty answer cannot fold the branch the user just opened");
  assert.equal(page.row(mounted, FOLDER_KEY) !== null, true, "the newly opened branch draws its children");
});

test("a failed save keeps the branch state visible, warns the user, and a remount retries the latest list", async (t) => {
  const backend = createBackend([WORKSPACE_KEY, FOLDER_KEY]);
  backend.state.failWrites = 1;
  const page = createClient(t, backend);
  const first = page.mount();
  await tick();
  const folder = page.row(first, FOLDER_KEY);
  folder.onToggle(folder.row.id);
  await tick();
  assert.equal(page.row(first, FOLDER_KEY).open, false, "a failed network write does not snap the branch back open");
  assert.match(page.hint(first), /settings disk full/);
  assert.deepEqual(backend.state.expanded, [WORKSPACE_KEY, FOLDER_KEY], "the host still holds the old record until a retry succeeds");
  assert.equal(backend.state.puts.length, 1);

  first.unmount();
  const second = page.mount();
  await tick();
  assert.equal(page.row(second, FOLDER_KEY).open, false, "the remaining local order is used, not the old server record");
  assert.equal(backend.state.puts.length, 2, "remounting retries the dirty preference");
  assert.deepEqual(backend.state.expanded, [ROOT, WORKSPACE_KEY]);
  assert.equal(page.hint(second), "", "the warning is withdrawn once the retry succeeds");
});

test("a native sidebar warning clears after three seconds and a repeated failure restarts its clock", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = createBackend([WORKSPACE_KEY, FOLDER_KEY]);
  backend.state.failWrites = 2;
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  let folder = page.row(mounted, FOLDER_KEY);
  folder.onToggle(folder.row.id);
  await tick();
  assert.match(page.hint(mounted), /settings disk full/);
  t.mock.timers.tick(2000);
  await tick();
  assert.match(page.hint(mounted), /settings disk full/, "the warning stays through its first two seconds");
  folder = page.row(mounted, FOLDER_KEY);
  folder.onToggle(folder.row.id);
  await tick();
  assert.match(page.hint(mounted), /settings disk full/);
  t.mock.timers.tick(2000);
  await tick();
  assert.match(page.hint(mounted), /settings disk full/, "the repeated warning gets a fresh three seconds");
  t.mock.timers.tick(999);
  await tick();
  assert.match(page.hint(mounted), /settings disk full/, "still readable just before the restarted timer ends");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(page.hint(mounted), "", "the native sidebar warning clears itself");
  mounted.unmount();
});
