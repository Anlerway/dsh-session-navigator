/**
 * Restoring the shadowed browser also restores DSH's context-menu triggers for Workspaces and folders.
 * Native workspace Rename/Delete get their dialog host back through the plugin; folders contribute
 * their rename action to DSH's own menu registry, so both keep the native look and keyboard handling.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const EXPOSE = ["SidebarTree", "SidebarRow", "dialogStore", "T", "nativeWorkspaceMenuAction", "targetOf"];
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
function sidebar(t, { rejectRename = false, rejectFolder = false, rejectDelete = false, contextMenus = makeContextMenus() } = {}) {
  let title = "session";
  let folderName = "研究";
  let deleted = false;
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
      return { ok: true, result: { settings: { shell: { sidebar: { layout: "tree", archive: "hide" } } } } };
    }
    if (call.method === "GET" && path.startsWith("/bootstrap")) {
      return {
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
              [FOLDER_KEY]: { id: FOLDER_KEY, type: "folder", kind: "folder", name: folderName, parent: ROOT, accepts: {} },
            },
            children: { [ROOT]: deleted ? [FOLDER_KEY] : [WORKSPACE_KEY, FOLDER_KEY], [WORKSPACE_KEY]: [], [FOLDER_KEY]: [] },
          },
          sessions: [],
          ...(deleted ? { workspaces: [] } : {}),
        },
      };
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
    get(name) { return name === "contextMenus" ? contextMenus.service : undefined; },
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
  const writes = (method) => fetchImpl.calls.filter((call) => call.method === method && !call.url.startsWith("data:"));
  return { api, mounted, fetch: fetchImpl, events, nativeTriggers, hostContextMenu, factoryCalls, workspaceProps, folderProps, writes, hint, find };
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

test("The sidebar registers one native folder menu action backed by its plugin-owned prompt", async (t) => {
  const contextMenus = makeContextMenus();
  const page = sidebar(t, { contextMenus });
  await tick();
  assert.equal(contextMenus.state.registered.length, 1);
  const provider = contextMenus.state.registered[0];
  assert.equal(provider.target, "session-navigator.folder");
  assert.equal(provider.id, "folder-rename");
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
  const action = contextMenus.state.registered[0].resolve(folderTarget(page).value, new AbortController().signal)[0];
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
