/**
 * The tree sidebar remembers which branches were unfolded. These tests mount the real SidebarTree from
 * the shipped bundle against a small stateful host: clicks must repaint at once, PUT the complete list,
 * and a fresh mount/page must restore it from the settings document (including across a fresh origin).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const EXPOSE = ["SidebarTree", "SidebarRow", "SidebarSearchResult", "SidebarSearchSkeleton", "SidebarRelatedResults"];
let currentApi = null;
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
function createBackend(expanded = [], tree = TREE) {
  const state = {
    expanded: [...expanded], revision: 1, failWrites: 0, gateWrites: false, holdReads: false,
    pendingReads: [], pendingWrites: [], puts: [], sessions: SESSIONS, search: null, related: null, tree,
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
      return { ok: true, result: { tree: state.tree, sessions: state.sessions, workspaces: { workspaces: [{ id: WORKSPACE_ID, title: "演示工作区", path: "C:\\work\\demo", createdAt: "2026-12-01T04:05:06.000Z" }] } } };
    }
    if (call.method === "GET" && path.startsWith("/search/content")) {
      const query = path.slice(path.indexOf("?") + 1);
      if (typeof state.search === "function") return await state.search(query, call);
      return { ok: true, result: { items: [], hasMore: false, complete: true, progress: null } };
    }
    if (call.method === "GET" && path.startsWith("/search/session")) {
      if (typeof state.related === "function") return await state.related(path, call);
      return { ok: true, result: { items: [], hasMore: false, complete: true } };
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
function createHooks(afterDraw) {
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
    if (typeof afterDraw === "function") afterDraw(tree);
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
function createClient(t, backend, services = {}, options = {}) {
  const document = {
    visibilityState: "visible", ...emptyEvents(), querySelector: () => null, getElementById: () => null,
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, addEventListener() {} }),
    head: { appendChild() {} }, body: { appendChild() {}, contains: () => false }, documentElement: {},
    createTextNode: () => ({}),
  };
  const scrolls = [];
  let api = null;
  const hooks = createHooks((tree) => {
    if (!api) return;
    const rowIds = new Set(collect(tree, (element) => element.type === api.SidebarRow).map((element) => element.props?.row?.id));
    const box = collect(tree, (element) => String(element.props?.className ?? "").split(/\s+/u).includes("se-sbtree-rows") && element.props?.ref && typeof element.props.ref === "object")[0];
    if (!box) return;
    box.props.ref.current = {
      querySelector(selector) {
        const match = /^\[data-se-rowid="([^"]+)"\]$/u.exec(selector);
        if (!match || !rowIds.has(match[1])) return null;
        return { scrollIntoView: (scrollOptions) => scrolls.push({ id: match[1], options: scrollOptions }) };
      },
    };
    options.afterDraw?.(tree);
  });
  const loaded = loadClientBundle({ react: hooks.React, document, fetch: backend.fetch, expose: EXPOSE });
  const { bundle } = loaded;
  api = loaded.test;
  const disposers = [];
  bundle.apply({
    locale: { register: () => () => {}, bind: () => () => "" },
    inject: () => () => {},
    slots: { inject: () => () => {}, register: () => () => {}, registerFactory: () => () => {} },
    effect(callback) { const dispose = callback(); if (typeof dispose === "function") disposers.push(dispose); return () => {}; },
    get: (name) => services[name],
  });
  currentApi = api;
  let live = null;
  t.after(() => { if (live) live.unmount(); for (const dispose of disposers.splice(0)) dispose(); });
  const page = {
    api,
    scrolls,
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

// ── Content search: mounted rail, debounce, official indexing, errors, and stale answers ─────────────

const resultView = (node) => {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(resultView);
  if (node.type === currentApi.SidebarSearchResult) return resultView(currentApi.SidebarSearchResult(node.props));
  if (node.type === currentApi.SidebarSearchSkeleton) return resultView(currentApi.SidebarSearchSkeleton());
  return { ...node, children: (node.children ?? []).map(resultView) };
};
const classed = (node, name) => collect(resultView(node), (element) => String(element.props?.className ?? "").split(/\s+/u).includes(name));
const inputOf = (mounted) => classed(mounted.tree(), "se-sbtree-searchinput")[0];
const searchUrls = (backend) => backend.fetch.calls.map((call) => call.url).filter((url) => url.includes("/search/content")).map((url) => url.slice(url.indexOf("/search/content")));
const hitOf = (sessionId, field, snippet, highlights = []) => ({ sessionId, match: { field, seq: 1, time: 1700000000000, snippet, highlights } });

function searchableBackend(expanded = [WORKSPACE_KEY, FOLDER_KEY], tree = TREE) {
  const backend = createBackend(expanded, tree);
  const base = { workspaceId: WORKSPACE_ID, cwd: "C:\\work\\demo", home: FOLDER_KEY, createdAt: 1700000000000, activityAt: 1700000000000, blank: false, archived: false, isSubagent: false };
  backend.state.sessions = [
    { ...base, ...SESSIONS[0], title: "Alpha 设计", displayTitle: "Alpha 设计" },
    { ...base, id: "sess-beta", title: "发布清单", displayTitle: "发布清单" },
  ];
  return backend;
}

test("typing shows local titles beside official excerpts, polls while indexing, and opens a content-only session", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = searchableBackend();
  let polls = 0;
  backend.state.search = async () => {
    polls += 1;
    if (polls === 1) return { ok: true, result: { complete: false, hasMore: false, progress: { state: "indexing", counts: { indexed: 3, total: 20 } }, items: [hitOf("sess-beta", "prompt", "early alpha preview", [{ start: 6, end: 11 }])] } };
    return { ok: true, result: { complete: true, hasMore: false, progress: { state: "settled" }, items: [
      hitOf("sess-beta", "prompt", "alpha beta launch notes", [{ start: 0, end: 5 }]),
      hitOf(SESSION_ID, "response", "the assistant answered alpha here", [{ start: 23, end: 28 }]),
    ] } };
  };
  const opened = [];
  const page = createClient(t, backend, { uiWorkspace: { openSession: (id) => opened.push(id) } });
  const mounted = page.mount();
  await tick();
  const input = inputOf(mounted);
  assert.ok(input, "the header owns a search input");
  input.props.onChange({ target: { value: "alpha" } });
  await tick();
  assert.equal(classed(mounted.tree(), "se-sbtree-result").length, 1, "a local title hit appears at once, before content arrives");
  assert.equal(polls, 0, "typing does not hit the host on every keystroke");
  assert.equal(searchUrls(backend).length, 0);
  t.mock.timers.tick(239);
  await tick();
  assert.equal(polls, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(searchUrls(backend), ["/search/content?q=alpha"]);
  assert.equal(classed(mounted.tree(), "se-sbtree-row").length, 0, "search replaces the tree with flat results");
  let rows = classed(mounted.tree(), "se-sbtree-result");
  assert.deepEqual(rows.map((row) => textOf(classed(row, "se-sbtree-result-title")[0])), ["Alpha 设计", "发布清单"]);
  assert.equal(classed(rows[0], "se-sbtree-result-snippet").length, 0, "the local row is still a title match until content joins it");
  assert.equal(textOf(classed(rows[1], "se-sbtree-result-snippet")[0]), "early alpha preview");
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 1, "the indexing tail keeps one skeleton after existing hits");
  assert.equal(classed(mounted.tree(), "se-sbtree-results")[0].props["aria-label"], "搜索结果");
  t.mock.timers.tick(699);
  await tick();
  assert.equal(polls, 1, "a continuation is not requested early");
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(searchUrls(backend), ["/search/content?q=alpha", "/search/content?q=alpha&continuation=1"]);
  rows = classed(mounted.tree(), "se-sbtree-result");
  assert.deepEqual(rows.map((row) => textOf(classed(row, "se-sbtree-result-title")[0])), ["Alpha 设计", "Alpha 设计", "发布清单"], "the local title stays first, and a session with both kinds of hit keeps one row per kind; content-only sessions follow official relevance");
  assert.equal(classed(rows[0], "se-sbtree-result-snippet").length, 0, "the title row remains a title-only hit beside its content row");
  assert.equal(textOf(classed(rows[1], "se-sbtree-result-snippet")[0]), "…istant answered alpha here", "the excerpt starts sixteen characters before the match");
  assert.equal(textOf(classed(rows[2], "se-sbtree-result-snippet")[0]), "alpha beta launch notes");
  assert.deepEqual(collect(rows[0], (element) => element.type === "mark").map(textOf), ["Alpha"], "the title row highlights only its title");
  assert.deepEqual(collect(rows[1], (element) => element.type === "mark").map(textOf), ["Alpha", "alpha"], "the content row highlights its own title and excerpt");
  assert.deepEqual(collect(rows[2], (element) => element.type === "mark").map(textOf), ["alpha"]);
  assert.ok(classed(rows[1], "is-source-content").length > 0, "the assistant hit carries its content-source treatment");
  assert.deepEqual([0, 1, 2].map((index) => rows[index].props["data-se-resultid"]), [SESSION_ID, SESSION_ID, "sess-beta"]);
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 0, "a settled complete answer leaves no skeleton");
  assert.equal(classed(mounted.tree(), "se-sbtree-results")[0].props.role, "tree");
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(polls, 2, "a complete answer is never polled again");
  rows[2].props.onClick();
  await tick();
  assert.deepEqual(opened, ["sess-beta"], "activating a content-only result opens its session");
  assert.equal(inputOf(mounted).props.value, "alpha", "opening a session keeps the query in the search box");
  rows = classed(mounted.tree(), "se-sbtree-result");
  assert.equal(rows.length, 3, "the results stay visible after opening a session");
  assert.equal(rows[2].props["aria-selected"], "true", "the opened session stays marked in the search results");
  assert.equal(classed(mounted.tree(), "se-sbtree-results").length, 1);
  assert.equal(collect(mounted.tree(), (element) => element.type === page.api.SidebarRow && element.props?.row?.id === "sess-beta").length, 0, "the ordinary tree does not replace the still-open search");
});

test("only an official session-content hit opens related cards on hover", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = searchableBackend();
  backend.state.sessions[0] = { ...backend.state.sessions[0], tags: ["alpha tag"], note: "alpha note" };
  backend.state.search = async () => ({ ok: true, result: {
    complete: true, hasMore: false, progress: { state: "settled" },
    items: [hitOf(SESSION_ID, "response", "alpha body", [{ start: 0, end: 5 }])],
  } });
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  inputOf(mounted).props.onChange({ target: { value: "alpha" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  const rows = classed(mounted.tree(), "se-sbtree-result");
  assert.deepEqual(rows.map((row) => textOf(classed(row, "se-sbtree-result-title")[0])), ["Alpha 设计", "Alpha 设计", "Alpha 设计", "Alpha 设计"]);
  assert.deepEqual(rows.map((row) => classed(row, "se-sbtree-result-source").map(textOf).join("")), ["", "", "备注", "内容"], "the title and tag rows carry no generic type badge");
  assert.deepEqual(rows.map((row) => classed(row, "se-sbtree-result-tag").length), [0, 1, 0, 0], "the matched tag value is a capsule on its own row");
  const anchor = { currentTarget: { getBoundingClientRect: () => ({ left: 280, right: 560, top: 320, bottom: 372 }) } };
  const relatedCards = () => collect(mounted.tree(), (element) => element.type === page.api.SidebarRelatedResults);
  for (const index of [0, 1, 2]) {
    rows[index].props.onPointerEnter(anchor);
    t.mock.timers.tick(140);
    await tick();
    assert.equal(relatedCards().length, 0, "title, tag and note rows never mount the related-results child");
  }
  rows[3].props.onPointerEnter(anchor);
  t.mock.timers.tick(139);
  await tick();
  t.mock.timers.tick(1);
  await tick();
  assert.equal(relatedCards().length, 1, "the hover delay is unchanged, and an official content row mounts the related-results child");
  assert.equal(relatedCards()[0].props.sessionId, SESSION_ID);
  assert.equal(relatedCards()[0].props.query, "alpha");
});

test("a folder or workspace result returns to the tree, unfolds its path, centers and re-blinks the target", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = searchableBackend([]);
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, false, "the workspace starts folded");
  assert.equal(page.row(mounted, FOLDER_KEY), null, "the nested folder is out of sight");
  const searchAndOpen = async (query, id) => {
    inputOf(mounted).props.onChange({ target: { value: query } });
    await tick();
    const results = classed(mounted.tree(), "se-sbtree-result");
    assert.equal(results.length, 1, query + " names its container");
    assert.equal(results[0].props["data-se-resultid"], id);
    results[0].props.onClick();
    await tick();
  };
  await searchAndOpen("研究", FOLDER_KEY);
  assert.equal(inputOf(mounted).props.value, "", "revealing a folder closes search");
  assert.equal(classed(mounted.tree(), "se-sbtree-result").length, 0);
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, true, "the workspace holding the folder unfolds");
  const folder = page.row(mounted, FOLDER_KEY);
  assert.ok(folder, "the folder row is back in the tree");
  assert.equal(folder.open, true, "the target folder itself unfolds");
  assert.equal(folder.flashed, true);
  assert.match(page.api.SidebarRow(folder).props.className, /(?:^|\s)is-flash(?:\s|$)/u, "the real row carries the blink class");
  assert.deepEqual(backend.state.expanded, [ROOT, WORKSPACE_KEY, FOLDER_KEY], "the whole revealed path is persisted");
  assert.deepEqual(page.scrolls, [{ id: FOLDER_KEY, options: { block: "center", inline: "nearest" } }], "the revealed row is centered in the rail");
  assert.equal(searchUrls(backend).length, 0, "closing search cancels its pending content query");
  t.mock.timers.tick(400);
  await tick();
  assert.equal(page.row(mounted, FOLDER_KEY).flashed, true);
  await searchAndOpen("演示", WORKSPACE_KEY);
  assert.equal(page.row(mounted, FOLDER_KEY).flashed, false, "only the latest target blinks");
  assert.equal(page.row(mounted, WORKSPACE_KEY).open, true);
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, true);
  assert.deepEqual(page.scrolls.at(-1), { id: WORKSPACE_KEY, options: { block: "center", inline: "nearest" } });
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, true, "the previous reveal's timer cannot end the new blink");
  const wsKey = () => collect(mounted.tree(), (element) => String(element.props?.className ?? "").split(/\s+/u).includes("se-sbtree-slot") && String(element.props?.key ?? "").includes(":" + WORKSPACE_KEY))[0]?.props?.key;
  const firstWsKey = wsKey();
  await searchAndOpen("演示", WORKSPACE_KEY);
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, true, "revealing the same target again while it is still blinking keeps it lit");
  assert.notEqual(wsKey(), firstWsKey, "a fresh row instance restarts the CSS animation");
  assert.equal(page.scrolls.length, 3, "the repeated reveal scrolls to it again");
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, true, "the superseded timer does not clear the restarted blink early");
  t.mock.timers.tick(399);
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, true);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(page.row(mounted, WORKSPACE_KEY).flashed, false, "the blink clears after its interval");
  assert.equal(page.api.SidebarRow(page.row(mounted, WORKSPACE_KEY)).props.className.includes("is-flash"), false);
  assert.equal(page.scrolls.length, 3);
});

test("a session shortcut opens its target without dismissing search", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shortcutKey = "s-shortcut-publish";
  const shortcutTree = {
    nodes: { ...TREE.nodes, [shortcutKey]: { id: shortcutKey, type: "shortcut", kind: "shortcut", name: "", shortcutKind: "session", targetId: SESSION_ID, parent: ROOT, ref: SESSION_ID } },
    children: { ...TREE.children, [ROOT]: [WORKSPACE_KEY, shortcutKey] },
  };
  const backend = searchableBackend([WORKSPACE_KEY, FOLDER_KEY], shortcutTree);
  const opened = [];
  const page = createClient(t, backend, { uiWorkspace: { openSession: (id) => opened.push(id) } });
  const mounted = page.mount();
  await tick();
  inputOf(mounted).props.onChange({ target: { value: "Alpha" } });
  await tick();
  let rows = classed(mounted.tree(), "se-sbtree-result");
  const shortcut = rows.find((row) => row.props["data-se-resultid"] === shortcutKey);
  assert.ok(shortcut, "the session shortcut is a local search hit");
  shortcut.props.onClick();
  await tick();
  assert.deepEqual(opened, [SESSION_ID], "a session shortcut opens its target session");
  assert.equal(inputOf(mounted).props.value, "Alpha", "the shortcut click leaves the query in place");
  rows = classed(mounted.tree(), "se-sbtree-result");
  assert.equal(rows.find((row) => row.props["data-se-resultid"] === shortcutKey).props["aria-selected"], "true", "the opened shortcut stays marked in the results");
  assert.equal(classed(mounted.tree(), "se-sbtree-results").length, 1);
  assert.equal(collect(mounted.tree(), (element) => element.type === page.api.SidebarRow).length, 0, "the tree does not replace the open search");
});

test("the revealed-row highlight blinks in the accent and stays steady with reduced motion", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.match(css, /@keyframes se-sbtree-flash\{[^\n]*var\(--se-accent\)/, "the accent is pulsed in keyframes");
  assert.match(css, /\.se-sbtree-row\.is-flash\{[^}]*animation:se-sbtree-flash 1\.4s/, "the target row runs the blink for the reveal interval");
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.se-sbtree-row\.is-flash\{animation:none;background-color:/, "reduced motion substitutes a steady highlight");
});


test("an unavailable search stops retrying, settles empty results without skeletons, and keeps an earlier answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = searchableBackend();
  backend.state.search = async (query) => {
    if (query === "q=alpha") return { ok: true, result: { complete: false, progress: { state: "indexing" }, items: [hitOf("sess-beta", "prompt", "partial alpha survives", [{ start: 8, end: 13 }])] } };
    if (query === "q=alpha&continuation=1") return { ok: false, code: "service-unavailable", error: "index closed" };
    if (query === "q=beta") return { ok: false, code: "service-unavailable", error: "index closed" };
    return { ok: true, result: { complete: true, hasMore: false, progress: null, items: [] } };
  };
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  inputOf(mounted).props.onChange({ target: { value: "alpha" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 1);
  const partial = classed(mounted.tree(), "se-sbtree-result").find((row) => row.props["data-se-resultid"] === "sess-beta");
  assert.equal(textOf(classed(partial, "se-sbtree-result-snippet")[0]), "partial alpha survives");
  t.mock.timers.tick(700);
  await tick();
  assert.equal(searchUrls(backend).length, 2);
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 0, "a failed continuation clears the pending tail");
  assert.deepEqual(collect(resultView(mounted.tree()), (element) => element.type === "mark").map(textOf), ["Alpha", "alpha"], "already received hits survive a later failure");
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(searchUrls(backend).length, 2, "a failure is not an invitation to retry forever");
  inputOf(mounted).props.onChange({ target: { value: "beta" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  assert.equal(classed(mounted.tree(), "se-sbtree-result").length, 0);
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 0);
  assert.equal(textOf(classed(mounted.tree(), "se-sbtree-empty")[0]), "会话内容检索不可用");
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(searchUrls(backend).slice(-1), ["/search/content?q=beta"], "an error on a new query never continues");
  inputOf(mounted).props.onChange({ target: { value: "gamma" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 0, "an empty settled answer is not a pending state");
  assert.equal(textOf(classed(mounted.tree(), "se-sbtree-empty")[0]), "没有匹配项");
});

test("a late answer for an abandoned query cannot replace the current query results", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const backend = searchableBackend();
  const held = new Map();
  backend.state.search = (query) => new Promise((resolve) => held.set(query, resolve));
  const page = createClient(t, backend);
  const mounted = page.mount();
  await tick();
  inputOf(mounted).props.onChange({ target: { value: "alpha" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  assert.deepEqual([...held.keys()], ["q=alpha"]);
  inputOf(mounted).props.onChange({ target: { value: "beta" } });
  await tick();
  t.mock.timers.tick(240);
  await tick();
  assert.deepEqual([...held.keys()], ["q=alpha", "q=beta"]);
  held.get("q=beta")({ ok: true, result: { complete: true, progress: null, items: [hitOf("sess-beta", "response", "beta is the current subject", [{ start: 0, end: 4 }])] } });
  await tick();
  let rows = classed(mounted.tree(), "se-sbtree-result");
  assert.equal(rows.length, 1);
  assert.equal(textOf(classed(rows[0], "se-sbtree-result-snippet")[0]), "beta is the current subject");
  held.get("q=alpha")({ ok: true, result: { complete: true, progress: null, items: [hitOf("sess-beta", "response", "alpha arrived too late", [{ start: 0, end: 5 }]), hitOf(SESSION_ID, "prompt", "alpha stale title")] } });
  await tick();
  rows = classed(mounted.tree(), "se-sbtree-result");
  assert.equal(rows.length, 1, "the older answer adds no rows to the newer query");
  assert.equal(textOf(classed(rows[0], "se-sbtree-result-snippet")[0]), "beta is the current subject");
  assert.deepEqual(collect(resultView(mounted.tree()), (element) => element.type === "mark").map(textOf), ["beta"]);
  assert.equal(classed(mounted.tree(), "se-sbtree-skeletonrow").length, 0);
  assert.deepEqual(searchUrls(backend), ["/search/content?q=alpha", "/search/content?q=beta"]);
});
