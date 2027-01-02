/**
 * Restoring the shadowed browser also restores DSH's context-menu triggers for Workspaces and folders.
 * Native workspace Rename/Delete get their dialog host back through the plugin; folders contribute
 * their rename and delete actions to DSH's own menu registry, so all keep the native look and keyboard handling.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const EXPOSE = ["SidebarTree", "SidebarRow", "dialogStore", "T", "nativeWorkspaceMenuAction", "targetOf", "sidebarSessionsWithFlags"];
const ROOT = FIXED_NODES.root;
const WORKSPACE_KEY = "w-ws-1";
const WORKSPACE_ID = "ws-1";
const ROOT_RECT = { left: 10, top: 20, width: 240, height: 400 };

/**
 * A deliberately small hook runtime: persistent slots, dependency-checked effects with cleanups,
 * refs, memos and callbacks, and a microtask rerender after state changes. It is enough to mount the
 * real SidebarTree from the shipped bundle without React or a browser.
 */
function createHooks() {
  const slots = [];
  let cursor = 0;
  let pending = [];
  let dirty = false;
  let mounted = false;
  let rendering = false;
  let tree = null;
  let props = {};
  let component = null;

  const changed = (slot, deps) => {
    if (!slot.initialized || deps === undefined) return true;
    const previous = slot.deps;
    if (!Array.isArray(previous) || previous.length !== deps.length) return true;
    return deps.some((value, index) => !Object.is(value, previous[index]));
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
    rendering = true;
    try {
      tree = component(props);
    } finally {
      rendering = false;
    }
    for (const slot of pending) {
      const cleanup = slot.cleanup;
      slot.cleanup = null;
      if (typeof cleanup === "function") cleanup();
      const result = slot.effect();
      if (typeof result === "function") slot.cleanup = result;
    }
  }
  const React = {
    Component: class {
      constructor(initialProps) {
        this.props = initialProps;
      }
    },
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
        },
      };
    },
  };
}

const tick = async (turns = 12) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const listeners = () => {
  const map = new Map();
  return {
    addEventListener(type, fn, options) {
      const capture = options === true || options?.capture === true;
      map.set(type, [...(map.get(type) ?? []), { fn, capture }]);
    },
    removeEventListener(type, fn, options) {
      const capture = options === true || options?.capture === true;
      map.set(type, (map.get(type) ?? []).filter((entry) => entry.fn !== fn || entry.capture !== capture));
    },
    entries(type) {
      return map.get(type) ?? [];
    },
    get(type) {
      return (map.get(type) ?? []).map((entry) => entry.fn);
    },
  };
};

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

const textOf = (node) => {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return textOf(node.children);
};


const FOLDER_ID = "f-notes";
const FOLDER_KEY = "n-f-notes";
const WORKSPACE_VIEWS = [
  { id: "workspace.archiveAllSessions/archiveAllSessions", label: "Archive all sessions", icon: { key: "workspace.archive" } },
  { id: "workspace.rename/rename", label: "Rename", icon: { key: "workspace.rename" } },
  { id: "workspace.delete/delete", label: "Delete", icon: { key: "workspace.delete" }, danger: true },
];

/** Public surface of DSH's context-menu service, with counters around the overlay it opens. */
function makeContextMenus(views = WORKSPACE_VIEWS) {
  const activeWorkspace = { kind: "workspace", value: { workspaceId: WORKSPACE_ID, path: "C:/work/session", displayTitle: "session" } };
  let active = activeWorkspace;
  const state = { registered: [], registrationDisposals: 0, resolves: 0, occurrenceDisposals: 0, closes: 0 };
  return {
    state,
    activeWorkspace,
    setActive(next) { active = next; },
    service: {
      active: { getSnapshot: () => active },
      resolve(target) {
        state.resolves += 1;
        assert.deepEqual(target, active);
        return {
          source: { getSnapshot: () => views.map((view) => ({ ...view })) },
          dispose() { state.occurrenceDisposals += 1; },
        };
      },
      close() { state.closes += 1; active = null; },
      register(provider) {
        state.registered.push(provider);
        return () => { state.registrationDisposals += 1; provider.disposed = true; };
      },
    },
  };
}

/** A native menu row as the document capture listener sees it. */
function nativeMenuItem(label) {
  return {
    textContent: " " + label + " ",
    closest(selector) { return selector === '[data-context-menu] [role="menuitem"]' ? this : null; },
  };
}

/**
 * Mount the actual SidebarTree. DSH is only represented at its public boundaries: triggers and the
 * More-button factory, plus the contextMenus service also consumed by installSidebarSwap.
 */
function sidebar(t, { rejectRename = false, rejectFolder = false, rejectDelete = false, rejectFolderDelete = false, sessions = [], expanded = [], rejectSessionAction = false, holdRefresh = null, contextMenus = makeContextMenus(), workspaceSnapshot = null } = {}) {
  let title = "session";
  let folderName = "研究";
  let deleted = false;
  let folderDeleted = false;
  const hostSessions = sessions.map((session) => ({ ...session }));
  // The public client WorkspaceSource: a synchronous snapshot plus a subscription. Tests publish
  // the same new snapshot the host's own More-menu controller produces after its write confirms.
  let currentWorkspaceSnapshot = workspaceSnapshot;
  const workspaceListeners = new Set();
  const workspaceSource = workspaceSnapshot ? {
    getSnapshot: () => currentWorkspaceSnapshot,
    subscribe(listener) {
      workspaceListeners.add(listener);
      return () => workspaceListeners.delete(listener);
    },
  } : null;
  const publishWorkspace = (patch) => {
    assert.ok(workspaceSource, "the sidebar test has a public workspace source");
    currentWorkspaceSnapshot = { ...currentWorkspaceSnapshot, ...patch };
    for (const listener of [...workspaceListeners]) listener();
  };
  const events = listeners();
  const document = {
    visibilityState: "visible",
    ...events,
    querySelector: () => null,
    getElementById: () => null,
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
    createTextNode: () => ({}),
  };
  const fetchImpl = recordingFetch((call) => {
    const path = call.url.replace(/^.*\/session-navigator\/api/, "");
    if (call.method === "GET" && path === "/settings") {
      return { ok: true, result: { settings: { shell: { sidebar: { layout: "tree", archive: "hide", expanded } } } } };
    }
    if (call.method === "GET" && path.startsWith("/bootstrap")) {
      const current = hostSessions.map((session) => ({ ...session }));
      const archivedIds = current.filter((session) => session.archived === true).map((session) => session.id);
      const shown = api.sidebarSessionsWithFlags(current, true, archivedIds);
      const answer = {
        ok: true,
        result: {
          tree: {
            nodes: {
              [ROOT]: { id: ROOT, parent: "" },
              ...(!deleted ? {
                [WORKSPACE_KEY]: {
                  id: WORKSPACE_KEY, type: "workspace", kind: "workspace", name: title, path: "C:\\work\\session",
                  workspaceId: WORKSPACE_ID, homeWorkspaceId: WORKSPACE_ID, parent: ROOT, accepts: {},
                },
              } : {}),
              ...(!folderDeleted ? {
                [FOLDER_KEY]: { id: FOLDER_KEY, type: "folder", kind: "folder", name: folderName, parent: ROOT, accepts: {} },
              } : {}),
            },
            children: {
              [ROOT]: [...(deleted ? [] : [WORKSPACE_KEY]), ...(folderDeleted ? [] : [FOLDER_KEY])],
              [WORKSPACE_KEY]: [], [FOLDER_KEY]: [],
            },
          },
          sessions: shown,
          ...(deleted ? { workspaces: [] } : {}),
        },
      };
      if (path.includes("refresh=1") && holdRefresh) return holdRefresh(answer);
      return answer;
    }
    if (call.method === "POST" && path === "/workspaces/" + WORKSPACE_ID + "/rename") {
      if (rejectRename) return { ok: false, error: "A workspace with that name already exists" };
      title = call.body.title;
      return { ok: true, result: { workspaceId: WORKSPACE_ID, title } };
    }
    if (call.method === "POST" && path === "/workspaces/" + WORKSPACE_ID + "/delete") {
      if (rejectDelete) return { ok: false, error: "Workspace deletion failed" };
      deleted = true;
      return { ok: true, result: { workspaceId: WORKSPACE_ID } };
    }
    if (call.method === "PATCH" && path === "/folders/" + FOLDER_KEY) {
      if (rejectFolder) return { ok: false, error: "A folder with that name already exists" };
      folderName = call.body.name;
      return { ok: true, result: { id: FOLDER_KEY, folder: { id: FOLDER_KEY, name: folderName }, revision: 5 } };
    }
    if (call.method === "DELETE" && path === "/folders/" + FOLDER_KEY + "?lift=1") {
      if (rejectFolderDelete) return { ok: false, error: "Folder deletion failed" };
      folderDeleted = true;
      return { ok: true, result: { id: FOLDER_KEY, liftContents: true, revision: 5 } };
    }
    const action = call.method === "POST" ? /^\/sessions\/([^/]+)\/(pin|unpin|archive|unarchive)$/.exec(path) : null;
    if (action) {
      if (rejectSessionAction) return { ok: false, error: "The host refused the session action" };
      const session = hostSessions.find((item) => item.id === decodeURIComponent(action[1]));
      if (action[2] === "pin" || action[2] === "unpin") {
        if (session) session.pinned = action[2] === "pin";
        return { ok: true, result: { pinnedSessionIds: hostSessions.filter((item) => item.pinned === true).map((item) => item.id) } };
      }
      if (session) session.archived = action[2] === "archive";
      return { ok: true, result: { archivedSessionIds: hostSessions.filter((item) => item.archived === true).map((item) => item.id) } };
    }
    return { ok: true, result: {} };
  });
  const hooks = createHooks();
  const { bundle, test: api } = loadClientBundle({ react: hooks.React, document, fetch: fetchImpl, expose: EXPOSE });
  const disposers = [];
  const host = {
    locale: { register: () => () => {}, bind: () => () => "" },
    inject: () => () => {},
    slots: { inject: () => () => {}, register: () => () => {}, registerFactory: () => () => {} },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === "function") disposers.push(dispose);
      return () => {};
    },
    get(name) {
      if (name === "contextMenus") return contextMenus.service;
      if (name === "workspaces" && workspaceSource) return { list: workspaceSource };
      return undefined;
    },
  };
  bundle.apply(host);
  const nativeTriggers = [];
  const hostContextMenu = () => {};
  const factoryCalls = [];
  const mounted = hooks.mount(api.SidebarTree, {
    useContextMenu: () => ({
      getTriggerProps(target) {
        nativeTriggers.push(target);
        return { onContextMenu: hostContextMenu };
      },
    }),
    renderFactorySlot(name, options) {
      const button = { kind: "host-context-menu-button", name, options };
      factoryCalls.push(button);
      return button;
    },
  });
  t.after(() => { mounted.unmount(); for (const dispose of disposers.splice(0)) dispose(); });
  const find = (match) => collect(mounted.tree(), match)[0] ?? null;
  const propsWith = (predicate) => {
    const row = find((element) => element.type === api.SidebarRow && element.props?.row?.type === "node" && predicate(element.props.row));
    assert.ok(row, "the sidebar row is drawn");
    return row.props;
  };
  const workspaceProps = () => propsWith((row) => row.workspaceId === WORKSPACE_ID);
  const folderProps = () => propsWith((row) => row.kind === "folder" && row.id === FOLDER_KEY);
  const hint = () => find((element) => String(element.props?.className ?? "").split(" ").includes("se-sbtree-hint"));
  const sessionRows = () => collect(mounted.tree(), (element) => element.type === api.SidebarRow && element.props?.row?.type === "session").map((element) => element.props.row);
  const sessionAction = (id, handler) => {
    const element = find((candidate) => candidate.type === api.SidebarRow && candidate.props?.row?.type === "session" && candidate.props.row.id === id);
    assert.ok(element, "the session row is drawn");
    element.props[handler](element.props.row);
  };
  const refreshes = () => fetchImpl.calls.filter((call) => call.method === "GET" && call.url.includes("/bootstrap?refresh=1"));
  const writes = (method) => fetchImpl.calls.filter((call) => call.method === method && !call.url.startsWith("data:"));
  return { api, mounted, fetch: fetchImpl, events, nativeTriggers, hostContextMenu, factoryCalls, workspaceProps, folderProps, sessionRows, sessionAction, refreshes, writes, hint, find, publishWorkspace, workspaceListeners };
}

function folderTarget(page) {
  return { kind: "session-navigator.folder", value: { folderId: FOLDER_KEY, displayTitle: page.folderProps().row.title } };
}

/** Deliver a click through registered document listeners in phase order; return whether it reached the page. */
function clickDocument(page, target, nativeClicks) {
  let stopped = false;
  const event = {
    target,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() { stopped = true; },
  };
  const registered = page.events.entries("click");
  assert.ok(registered.length > 0, "the bridge is installed on the document");
  for (const entry of [...registered.filter((item) => item.capture), ...registered.filter((item) => !item.capture)]) {
    entry.fn(event);
    if (stopped) return false;
  }
  nativeClicks.push(target.textContent.trim());
  return true;
}

test("Workspace and real folder rows both bind DSH's native context trigger and More-button factory", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  const workspace = page.workspaceProps();
  const workspaceTarget = { kind: "workspace", value: { workspaceId: WORKSPACE_ID, path: workspace.row.path, displayTitle: "session" } };
  assert.equal(page.api.targetOf(workspace.row).kind, "workspace");
  assert.deepEqual(page.api.targetOf(workspace.row), workspaceTarget);
  assert.equal(workspace.trigger(workspace.row).onContextMenu, page.hostContextMenu);
  assert.deepEqual(workspace.menuButton, {
    kind: "host-context-menu-button", name: "contextMenu.button",
    options: { target: workspaceTarget, label: "session", size: "row", opener: null },
  });

  const folder = page.folderProps();
  assert.equal(folder.row.shortcut, false);
  assert.deepEqual(page.api.targetOf(folder.row), folderTarget(page));
  assert.equal(folder.trigger(folder.row).onContextMenu, page.hostContextMenu);
  assert.deepEqual(folder.menuButton, {
    kind: "host-context-menu-button", name: "contextMenu.button",
    options: { target: folderTarget(page), label: "研究", size: "row", opener: null },
  });
  assert.equal(page.factoryCalls.length, 2, "each visible container gets the host's native menu button");
  assert.equal(page.find((element) => element.props?.["data-se-workmenu"] === "1"), null);
  assert.equal(page.find((element) => element.props?.["data-se-workmenu-btn"] === "1"), null);
  assert.equal(page.nativeTriggers.length, 2);
  assert.equal(page.api.targetOf({ type: "node", id: FOLDER_KEY, kind: "shortcut", title: "研究", shortcutKind: "folder" }), null, "shortcuts stay read-only views");
  assert.equal(page.api.targetOf({ type: "node", id: "fixed", kind: "folder", fixed: true, title: "Pin" }), null);
});

test("Native menu bridge recognizes only the released workspace Rename and Delete actions", () => {
  const { nativeWorkspaceMenuAction: recognize } = loadClientBundle({ expose: EXPOSE }).test;
  const invoke = (menus, label, target = nativeMenuItem(label)) => recognize(menus.service, { target });
  const contextMenus = makeContextMenus();
  assert.deepEqual(invoke(contextMenus, "Rename"), { action: "rename", workspace: { workspaceId: WORKSPACE_ID, title: "session" } });
  assert.deepEqual(invoke(contextMenus, " Delete "), { action: "delete", workspace: { workspaceId: WORKSPACE_ID, title: "session" } });
  assert.equal(invoke(contextMenus, "Archive all sessions"), null, "other native workspace actions stay native");
  assert.equal(invoke(contextMenus, "Something else"), null);
  assert.equal(contextMenus.state.occurrenceDisposals, 4, "each resolved occurrence is released");
  assert.equal(invoke(contextMenus, "Rename", { closest: () => null }), null, "a button outside the native overlay is ignored");
  assert.equal(recognize(null, { target: nativeMenuItem("Rename") }), null);
  const renamedTwice = makeContextMenus([...WORKSPACE_VIEWS, { ...WORKSPACE_VIEWS[1] }]);
  assert.equal(invoke(renamedTwice, "Rename"), null, "ambiguous entries are not captured");
  const wrongIcon = makeContextMenus([{ id: "other/rename", label: "Rename", icon: { key: "file.rename" } }]);
  assert.equal(invoke(wrongIcon, "Rename"), null);
  const submenu = makeContextMenus([{ ...WORKSPACE_VIEWS[1], children: [] }]);
  assert.equal(invoke(submenu, "Rename"), null);
  const folder = makeContextMenus();
  folder.setActive({ kind: "session-navigator.folder", value: { folderId: FOLDER_KEY } });
  assert.equal(invoke(folder, "Rename"), null, "folder menus belong to the public contribution, not this bridge");
});


test("Clicking native Rename is captured before DSH's dead action, then trims, renames and reloads", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  const reached = [];
  assert.equal(clickDocument(page, nativeMenuItem("Archive all sessions"), reached), true, "unrelated native actions reach the page unchanged");
  assert.equal(page.api.dialogStore.getSnapshot(), null);
  assert.equal(contextMenus.state.closes, 0);
  assert.equal(clickDocument(page, nativeMenuItem("Rename"), reached), false, "native overlay's bubble must not run");
  assert.deepEqual(reached, ["Archive all sessions"]);
  assert.equal(contextMenus.state.closes, 1);
  assert.equal(contextMenus.state.occurrenceDisposals, 2);
  await tick();
  const dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog?.kind, "prompt");
  assert.equal(dialog.title, page.api.T("menu.renameWorkspace"));
  assert.equal(dialog.placeholder, page.api.T("common.workspace"));
  assert.equal(dialog.value, "session");
  assert.equal(dialog.confirmLabel, page.api.T("common.rename"));
  assert.equal(dialog.maxLength, 64);
  assert.equal(dialog.validate("   "), page.api.T("dialogs.invalidInput"));
  page.api.dialogStore.settle("  新工作区  ");
  await tick();
  const posts = page.writes("POST");
  assert.equal(posts.length, 1);
  assert.match(posts[0].url, /\/workspaces\/ws-1\/rename$/);
  assert.deepEqual(posts[0].body, { title: "新工作区" });
  assert.equal(page.workspaceProps().row.title, "新工作区");
  assert.equal(textOf(page.hint()).includes(page.api.T("rename.workspaceRenamed", ["新工作区"])), true);
  assert.ok(page.fetch.calls.some((call) => call.url.includes("/bootstrap?refresh=1")), "the changed title is reloaded from the host");
});

test("Native workspace rename cancel, unchanged name and host refusal leave the row and requests untouched", async (t) => {
  const cases = [
    { outcome: null, rejection: false },
    { outcome: "   session   ", rejection: false },
    { outcome: "already-taken", rejection: true },
  ];
  for (const scenario of cases) {
    const contextMenus = makeContextMenus();
    const page = sidebar(t, { contextMenus, rejectRename: scenario.rejection });
    await tick();
    clickDocument(page, nativeMenuItem("Rename"), []);
    await tick();
    page.api.dialogStore.settle(scenario.outcome);
    await tick();
    assert.equal(page.api.dialogStore.getSnapshot(), null);
    if (scenario.outcome === "already-taken") {
      assert.equal(page.writes("POST").length, 1);
      assert.equal(textOf(page.hint()).includes("already exists"), true, "the host's error is surfaced");
    } else {
      assert.equal(page.writes("POST").length, 0, "cancel and a whitespace-only edit write nothing");
    }
    assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);
    assert.equal(page.workspaceProps().row.title, "session");
  }
});

test("Native Delete gets a confirmation, writes only after confirming, then reloads", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  assert.equal(clickDocument(page, nativeMenuItem("Delete"), []), false);
  await tick();
  const dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog?.kind, "confirm");
  assert.equal(dialog.title, page.api.T("common.deleteWorkspace"));
  assert.equal(dialog.confirmLabel, page.api.T("common.delete"));
  assert.equal(dialog.cancelLabel, page.api.T("common.cancel"));
  assert.equal(dialog.danger, true);
  page.api.dialogStore.settle(false);
  await tick();
  assert.equal(page.writes("POST").length, 0, "cancelling deletion writes nothing");
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);

  contextMenus.setActive(contextMenus.activeWorkspace);
  assert.equal(clickDocument(page, nativeMenuItem("Delete"), []), false);
  await tick();
  page.api.dialogStore.settle(true);
  await tick();
  const posts = page.writes("POST");
  assert.equal(posts.length, 1);
  assert.match(posts[0].url, /\/workspaces\/ws-1\/delete$/);
  assert.deepEqual(posts[0].body, {});
  assert.equal(textOf(page.hint()).includes(page.api.T("export.workspaceRemovedSessionsUngrouped")), true);
  assert.ok(page.fetch.calls.some((call) => call.url.includes("/bootstrap?refresh=1")));
  assert.equal(page.find((element) => element.type === page.api.SidebarRow && element.props?.row?.workspaceId === WORKSPACE_ID), null, "the deleted workspace disappears after the reload");
});

test("The sidebar registers the native folder Rename action backed by its plugin-owned prompt", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  assert.deepEqual(contextMenus.state.registered.map((item) => [item.id, item.target, item.order]), [
    ["session-actions", "session", 650],
    ["folder-rename", "session-navigator.folder", 100],
    ["folder-delete", "session-navigator.folder", 110],
  ]);
  const provider = contextMenus.state.registered.find((item) => item.id === "folder-rename");
  assert.ok(provider);
  assert.equal(provider.target, "session-navigator.folder");
  const target = folderTarget(page).value;
  const actions = provider.resolve(target, new AbortController().signal);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].id, "rename");
  assert.equal(actions[0].label, page.api.T("menu.renameFolder"));
  assert.deepEqual(actions[0].icon, { key: "workspace.rename" });
  assert.equal(actions[0].disabled, undefined);
  assert.equal(typeof actions[0].run, "function");
  assert.deepEqual(provider.resolve({}, new AbortController().signal), []);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(provider.resolve(target, aborted.signal), []);

  actions[0].run();
  await tick();
  let dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog?.kind, "prompt");
  assert.equal(dialog.title, page.api.T("menu.renameFolder"));
  assert.equal(dialog.placeholder, page.api.T("common.folder"));
  assert.equal(dialog.value, "研究");
  assert.equal(dialog.confirmLabel, page.api.T("common.rename"));
  assert.equal(dialog.maxLength, 64);
  assert.equal(dialog.validate("   "), page.api.T("dialogs.invalidInput"));
  assert.equal(dialog.validate("  文献  "), true);
  page.api.dialogStore.settle(null);
  await tick();
  assert.equal(page.writes("PATCH").length, 0, "cancel writes nothing");
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);

  actions[0].run();
  await tick();
  page.api.dialogStore.settle("  研究  ");
  await tick();
  assert.equal(page.writes("PATCH").length, 0, "an unchanged name does nothing");
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);

  actions[0].run();
  await tick();
  dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog.title, page.api.T("menu.renameFolder"));
  page.api.dialogStore.settle("  文献  ");
  await tick();
  const patches = page.writes("PATCH");
  assert.equal(patches.length, 1);
  assert.match(patches[0].url, /\/folders\/n-f-notes$/);
  assert.deepEqual(patches[0].body, { name: "文献" });
  assert.equal(page.folderProps().row.title, "文献", "the renamed folder is visible after the forced reload");
  assert.equal(textOf(page.hint()).includes(page.api.T("rename.renamed")), true);
  assert.ok(page.fetch.calls.some((call) => call.url.includes("/bootstrap?refresh=1")));
  assert.equal(page.folderProps().trigger(page.folderProps().row).onContextMenu, page.hostContextMenu);
  assert.equal(page.nativeTriggers.length, 1);
});

test("A refused folder rename reports the host error and does not optimistically change or reload the tree", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus, rejectFolder: true });
  await tick();
  const action = contextMenus.state.registered.find((item) => item.id === "folder-rename").resolve(folderTarget(page).value, new AbortController().signal)[0];
  action.run();
  await tick();
  page.api.dialogStore.settle("已有文件夹");
  await tick();
  assert.equal(page.writes("PATCH").length, 1);
  assert.equal(page.folderProps().row.title, "研究");
  assert.equal(textOf(page.hint()).includes("already exists"), true);
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);
  assert.equal(page.api.dialogStore.getSnapshot(), null);
});

test("The native folder Delete action presents danger styling and resolves only for a non-empty folder", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  const provider = contextMenus.state.registered.find((item) => item.id === "folder-delete");
  assert.ok(provider);
  const target = folderTarget(page).value;
  const actions = provider.resolve(target, new AbortController().signal);
  assert.equal(actions.length, 1);
  const { run, ...presentation } = actions[0];
  assert.deepEqual(presentation, {
    id: "delete",
    label: page.api.T("common.deleteFolder"),
    icon: { key: "workspace.delete" },
    danger: true,
    separatorBefore: true,
  });
  assert.equal(actions[0].disabled, undefined);
  assert.equal(typeof run, "function");
  assert.deepEqual(provider.resolve({}, new AbortController().signal), []);
  assert.deepEqual(provider.resolve({ folderId: "   ", displayTitle: "研究" }, new AbortController().signal), []);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(provider.resolve(target, aborted.signal), []);
  for (const id of ["folder-rename", "folder-delete"]) {
    const resolve = contextMenus.state.registered.find((item) => item.id === id).resolve;
    assert.deepEqual(resolve({ folderId: " \t " }, new AbortController().signal), [], id + " ignores an empty folder id");
  }
});

test("Native folder Delete confirms the one-level lift, then deletes through the host and reloads", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  const target = folderTarget(page).value;
  const action = contextMenus.state.registered.find((item) => item.id === "folder-delete")
    .resolve(target, new AbortController().signal)[0];
  const isFolderRow = (element) => element.type === page.api.SidebarRow && element.props?.row?.id === FOLDER_KEY;
  assert.ok(page.find(isFolderRow), "the folder is drawn before deletion");

  action.run();
  await tick();
  let dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog?.kind, "confirm");
  assert.equal(dialog.title, page.api.T("common.deleteFolder"));
  assert.equal(dialog.message, page.api.T("mutations.deleteContentsMoveOneLevelNothingLost", ["研究"]));
  assert.equal(dialog.confirmLabel, page.api.T("common.delete"));
  assert.equal(dialog.cancelLabel, page.api.T("common.cancel"));
  assert.equal(dialog.danger, true);
  page.api.dialogStore.settle(false);
  await tick();
  assert.equal(page.writes("DELETE").length, 0, "cancelling deletion writes nothing");
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);
  assert.ok(page.find(isFolderRow), "the folder stays visible");

  action.run();
  await tick();
  dialog = page.api.dialogStore.getSnapshot();
  assert.equal(dialog?.kind, "confirm");
  page.api.dialogStore.settle(true);
  await tick();
  const deletes = page.writes("DELETE");
  assert.equal(deletes.length, 1);
  assert.match(deletes[0].url, /\/folders\/n-f-notes\?lift=1$/);
  assert.equal(deletes[0].body, undefined);
  assert.equal(page.writes("PATCH").length, 0);
  assert.equal(page.writes("POST").length, 0);
  assert.equal(textOf(page.hint()).includes(page.api.T("mutations.folderDeleted")), true);
  assert.ok(page.fetch.calls.some((call) => call.url.includes("/bootstrap?refresh=1")));
  assert.equal(page.find(isFolderRow), null, "the deleted folder disappears after the forced reload");
  assert.ok(page.workspaceProps(), "the sibling workspace stays visible");
  assert.equal(page.api.dialogStore.getSnapshot(), null);
});

test("A refused folder deletion reports the host error and keeps the folder visible without reloading", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus, rejectFolderDelete: true });
  await tick();
  const action = contextMenus.state.registered.find((item) => item.id === "folder-delete")
    .resolve(folderTarget(page).value, new AbortController().signal)[0];
  action.run();
  await tick();
  page.api.dialogStore.settle(true);
  await tick();
  assert.equal(page.writes("DELETE").length, 1);
  assert.equal(page.writes("PATCH").length, 0);
  assert.equal(page.folderProps().row.title, "研究");
  assert.equal(textOf(page.hint()).includes("Folder deletion failed"), true);
  assert.equal(page.fetch.calls.some((call) => call.url.includes("refresh=1")), false);
  assert.equal(page.api.dialogStore.getSnapshot(), null);
});

test("The view filter button opens the menu, toggles closed, and saves a chosen view", async (t) => {
  const page = sidebar(t);
  await tick();
  const filterButton = () => page.find((element) => element.props?.["data-se-viewmenu"] === "1");
  const menu = () => page.find((element) => element.props?.role === "menu");
  const menuItems = () => collect(menu(), (element) => element.props?.role === "menuitemradio");
  const checked = () => menuItems().filter((item) => item.props["aria-checked"] === "true").map(textOf);

  assert.equal(filterButton().props["aria-expanded"], "false");
  assert.equal(menu(), null);
  filterButton().props.onClick();
  await tick();
  assert.equal(filterButton().props["aria-expanded"], "true");
  assert.ok(menu(), "clicking the filter button must open the view menu");
  assert.deepEqual(checked(), [page.api.T("sidebar.groupBySessionTree"), page.api.T("sidebar.sortDefault"), page.api.T("sidebar.hideArchived")]);

  filterButton().props.onClick();
  await tick();
  assert.equal(menu(), null, "a second click closes the view menu");

  filterButton().props.onClick();
  await tick();
  const singleList = menuItems().find((item) => textOf(item) === page.api.T("sidebar.singleList"));
  assert.ok(singleList);
  singleList.props.onClick();
  await tick();
  assert.equal(menu(), null, "choosing a view closes the menu");
  const puts = page.writes("PUT");
  assert.equal(puts.length, 1);
  assert.match(puts[0].url, /\/settings$/);
  assert.equal(puts[0].body.shell.sidebar.layout, "list");
  assert.equal(puts[0].body.shell.sidebar.archive, "hide", "saving one view choice preserves the other");
  assert.equal(puts[0].body.shell.sidebar.sort, "default", "saving the layout preserves the chosen sorting mode");
  filterButton().props.onClick();
  await tick();
  assert.deepEqual(checked(), [page.api.T("sidebar.singleList"), page.api.T("sidebar.sortDefault"), page.api.T("sidebar.hideArchived")]);
});

test("Pin and archive flag patches follow the host lists, preserve inheritance, and leave prior rows untouched", async (t) => {
  const page = sidebar(t);
  await tick();
  const rows = [
    Object.freeze({ id: "parent", pinned: false, archived: false, isSubagent: false }),
    Object.freeze({ id: "child", parentSession: "parent", pinned: false, archived: false, isSubagent: true }),
    Object.freeze({ id: "grandchild", parentSession: "child", pinned: false, archived: false, isSubagent: true }),
    Object.freeze({ id: "other", pinned: false, archived: false, isSubagent: false }),
  ];
  const archived = page.api.sidebarSessionsWithFlags(rows, true, ["parent"]);
  assert.deepEqual(archived.map((row) => row.archived), [true, true, true, false]);
  assert.equal(rows.every((row) => row.archived === false), true, "the patch never mutates the previous render");
  assert.equal(archived[3], rows[3], "an unchanged row keeps its identity");
  const restored = page.api.sidebarSessionsWithFlags(archived, true, []);
  assert.equal(restored.every((row) => row.archived === false), true, "clearing an ancestor also clears its inherited state");
  const pinned = page.api.sidebarSessionsWithFlags(rows, false, ["child"]);
  assert.deepEqual(pinned.map((row) => row.pinned), [false, true, false, false], "pins are direct, not inherited");
  assert.equal(rows.every((row) => row.pinned === false), true);
});

test("Pinning moves the row before the refresh finishes, and a slower earlier refresh cannot undo it", async (t) => {
  const older = deferred();
  const current = deferred();
  let held = 0;
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "older", title: "Older", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "newer", title: "Newer", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    holdRefresh: async (answer) => {
      held += 1;
      if (held === 1) { await older.promise; return answer; }
      if (held === 2) { await current.promise; return answer; }
      return answer;
    },
  });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["newer", "older"]);

  page.events.get("visibilitychange")[0]();
  await new Promise((resolve) => setTimeout(resolve, 330));
  await tick();
  assert.equal(page.refreshes().length, 1, "the live refresh is still in flight");

  page.sessionAction("older", "onPin");
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  assert.equal(textOf(page.hint()).includes(page.api.T("common.pinned")), true);
  assert.equal(page.refreshes().length, 2, "the full refresh has started but has not answered");

  older.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]], "the earlier snapshot cannot put the row back");
  assert.equal(textOf(page.hint()).includes(page.api.T("common.pinned")), true);

  current.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  assert.equal(page.writes("POST").length, 1);
  assert.equal(held, 2);
});

test("Archiving hides the row immediately and keeps it hidden when the refresh settles", async (t) => {
  const refresh = deferred();
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "keep", title: "Keep", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "archive", title: "Archive", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    holdRefresh: async (answer) => { await refresh.promise; return answer; },
  });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["archive", "keep"]);

  page.sessionAction("archive", "onArchive");
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["keep"], "the archived row disappears without waiting for bootstrap");
  assert.equal(textOf(page.hint()).includes(page.api.T("common.archived")), true);
  assert.equal(page.refreshes().length, 1);
  assert.match(page.writes("POST")[0].url, /\/sessions\/archive\/archive$/);

  refresh.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["keep"]);
  assert.equal(textOf(page.hint()).includes(page.api.T("common.archived")), true);
});

test("A confirmed workspace snapshot moves a pinned row immediately, without one of our requests", async (t) => {
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "older", title: "Older", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "newer", title: "Newer", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    workspaceSnapshot: { items: [], pinnedSessionIds: [], archivedSessionIds: [], state: "idle", phase: "ready", error: null },
  });
  await tick();
  assert.equal(page.workspaceListeners.size, 1, "the real public workspace source is observed");
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["newer", "older"]);
  const calls = page.fetch.calls.length;
  // DSH's own More-menu controller writes the session, then publishes this confirmed list.
  page.publishWorkspace({ pinnedSessionIds: ["older"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  assert.equal(page.fetch.calls.length, calls, "the row moves without another bootstrap read or a write");
  assert.equal(page.writes("POST").length, 0);
  page.publishWorkspace({ pinnedSessionIds: [] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["newer", false], ["older", false]]);
  assert.equal(page.fetch.calls.length, calls);
  page.mounted.unmount();
  assert.equal(page.workspaceListeners.size, 0, "unmounting detaches from the public source");
});

test("A confirmed workspace snapshot hides and restores an archived row immediately", async (t) => {
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "keep", title: "Keep", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "archive", title: "Archive", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    workspaceSnapshot: { items: [], pinnedSessionIds: [], archivedSessionIds: [], state: "idle", phase: "ready", error: null },
  });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["archive", "keep"]);
  const calls = page.fetch.calls.length;
  page.publishWorkspace({ archivedSessionIds: ["archive"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["keep"], "the row disappears as soon as the native write is confirmed");
  assert.equal(page.fetch.calls.length, calls, "no refresh or custom write is needed");
  assert.equal(page.writes("POST").length, 0);
  page.publishWorkspace({ archivedSessionIds: [] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => row.id), ["archive", "keep"], "the original row is restored from the same bootstrap data");
  assert.equal(page.fetch.calls.length, calls);
});

test("A pending native baseline is ignored and the first ready baseline does not discard an in-flight bootstrap", async (t) => {
  const refresh = deferred();
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "older", title: "Older", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "newer", title: "Newer", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    workspaceSnapshot: { items: [], pinnedSessionIds: [], archivedSessionIds: [], state: "loading", phase: "pending", error: null },
    holdRefresh: async (answer) => {
      await refresh.promise;
      answer.result.sessions[0].title = "Fresh title";
      return answer;
    },
  });
  await tick();
  page.events.get("visibilitychange")[0]();
  await new Promise((resolve) => setTimeout(resolve, 330));
  await tick();
  assert.equal(page.refreshes().length, 1, "a bootstrap is in flight");
  page.publishWorkspace({ phase: "pending", pinnedSessionIds: ["older"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["newer", false], ["older", false]], "a baseline still loading is not authoritative");
  page.publishWorkspace({ phase: "ready", pinnedSessionIds: ["older"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  refresh.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned, row.title]), [["older", true, "Fresh title"], ["newer", false, "Newer"]], "the ready baseline is reconciled with, and does not invalidate, the refresh");
});

test("A newer native menu write cannot be undone by an older bootstrap response", async (t) => {
  const refresh = deferred();
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "older", title: "Older", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "newer", title: "Newer", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    workspaceSnapshot: { items: [], pinnedSessionIds: [], archivedSessionIds: [], state: "idle", phase: "ready", error: null },
    holdRefresh: async (answer) => { await refresh.promise; return answer; },
  });
  await tick();
  page.events.get("visibilitychange")[0]();
  await new Promise((resolve) => setTimeout(resolve, 330));
  await tick();
  assert.equal(page.refreshes().length, 1, "the older bootstrap is still on the wire");
  page.publishWorkspace({ pinnedSessionIds: ["older"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  refresh.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]], "the older unpinned response is stale");
});

test("Our own pin button still reconciles immediately when the workspace snapshot catches up", async (t) => {
  const refresh = deferred();
  const page = sidebar(t, {
    expanded: [WORKSPACE_KEY],
    sessions: [
      { id: "older", title: "Older", home: WORKSPACE_KEY, activityAt: 100 },
      { id: "newer", title: "Newer", home: WORKSPACE_KEY, activityAt: 200 },
    ],
    workspaceSnapshot: { items: [], pinnedSessionIds: [], archivedSessionIds: [], state: "idle", phase: "ready", error: null },
    holdRefresh: async (answer) => { await refresh.promise; return answer; },
  });
  await tick();
  page.sessionAction("older", "onPin");
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  assert.equal(page.writes("POST").length, 1);
  assert.equal(page.refreshes().length, 1);
  page.publishWorkspace({ pinnedSessionIds: ["older"] });
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]], "the matching public snapshot is already reflected");
  refresh.resolve();
  await tick();
  assert.deepEqual(page.sessionRows().map((row) => [row.id, row.pinned]), [["older", true], ["newer", false]]);
  assert.equal(page.writes("POST").length, 1, "observing the snapshot never sends a duplicate write");
});
