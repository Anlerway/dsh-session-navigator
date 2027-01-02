/**
 * The native "official Delete" is a host-rendered danger row. These tests cover the presentation-only hider,
 * the default-on preference, the settings row, and the plugin confirmation’s direct-delete choice.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";

const EXPOSE = [
  "menuPrefs",
  "syncNativeMenuVisibility",
  "nativeMenuOfficialButtons",
  "nativeMenuRoots",
  "installNativeMenuVisibility",
  "SessionMenuItems",
  "FeatureGroup",
  "DialogHost",
  "dialogStore",
  "askDeleteConfirm",
  "deleteConfirmationMessage",
  "T",
  "askNotice",
  "askConfirm",
  "nativeSessionMenuContribution",
  "NativeSessionMenuIcon",
  "installNativeSessionMenu",
];

/** Minimal connected nodes: only the selectors and attributes the hider itself uses. */
function makeButton(className, disabled = false) {
  const attrs = {};
  return {
    tag: "button",
    role: "menuitem",
    className,
    classList: { contains: (name) => className.split(/\s+/).includes(name) },
    disabled,
    isConnected: true,
    attrs,
    parentElement: null,
    setAttribute(key, value) { attrs[key] = String(value); },
    getAttribute(key) { return attrs[key]; },
    removeAttribute(key) { delete attrs[key]; },
  };
}
function makeNode(className = "") {
  const attrs = {};
  return {
    tag: "div",
    className,
    attrs,
    setAttribute(key, value) { attrs[key] = String(value); },
    getAttribute(key) { return attrs[key]; },
    removeAttribute(key) { delete attrs[key]; },
  };
}
function makeMenu({ session, locked = false } = {}) {
  const official = makeButton("i9XceG_item i9XceG_danger");
  const wrapper = makeNode("i9XceG_itemWrap");
  const tooltip = makeNode();
  tooltip.parentElement = wrapper;
  official.parentElement = tooltip;
  const archive = makeButton("i9XceG_item");
  const plugin = makeButton("i9XceG_item se-menuItem se-menuItem-danger");
  const nearName = makeButton("i9XceG_item i9XceG_endanger");
  const lockedButton = locked ? makeButton("abc_item abc_danger", true) : null;
  const ownButton = makeButton("i9XceG_item i9XceG_danger");
  const ownWrapper = makeNode("i9XceG_itemWrap");
  ownWrapper.querySelector = (selector) => selector === "[data-se-native-menu-own]" ? { attrs: { "data-se-native-menu-own": "delete" } } : null;
  const ownTooltip = makeNode();
  ownTooltip.parentElement = ownWrapper;
  ownButton.parentElement = ownTooltip;
  wrapper.querySelector = () => null;
  const buttons = [archive, official, ownButton, plugin, nearName, ...(lockedButton ? [lockedButton] : [])];
  const marker = session ? { attrs: { "data-se-session-menu": "" } } : null;
  const root = {
    tag: "div",
    buttons,
    querySelector(selector) { return selector === "[data-se-session-menu]" ? marker : null; },
    querySelectorAll(selector) { return selector === 'button[role="menuitem"]' ? buttons : []; },
  };
  return { root, official, wrapper, archive, plugin, nearName, lockedButton, ownButton, ownWrapper, lock: locked };
}
function domWith(roots) {
  return {
    querySelectorAll(selector) { return selector === "[data-context-menu]" ? roots : []; },
    querySelector() { return null; },
    getElementById() { return null; },
    createElement() { return { style: {}, appendChild() {}, setAttribute() {} }; },
    createTextNode() { return {}; },
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: { querySelectorAll() { return []; } },
  };
}

/** A tiny synchronous hook runtime for calling the dialog component directly in Node. */
function hookRuntime() {
  const runtime = { cells: [], cursor: 0 };
  const useState = (initial) => {
    const index = runtime.cursor++;
    if (!(index in runtime.cells)) runtime.cells[index] = typeof initial === "function" ? initial() : initial;
    return [runtime.cells[index], (next) => { runtime.cells[index] = typeof next === "function" ? next(runtime.cells[index]) : next; }];
  };
  const react = {
    Component: class { constructor(props) { this.props = props; } },
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    createPortal: (node) => node,
    memo: (type) => type,
    useRef: (initial) => ({ current: initial }),
    useState,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (compute) => compute(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  return { react, runtime };
}
function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (!node || typeof node !== "object") return out;
  out.push(node);
  if ("children" in node) walk(node.children, out);
  return out;
}
function renderDialog(api, runtime, dialog) {
  runtime.cursor = 0;
  const tree = api.DialogHost({ dialog, promptRef: { current: null }, onSettle: (answer) => api.dialogStore.settle(answer) });
  // DialogHost returns a SeModal element; its body is in children and its actions in props.footer.
  return [...walk(tree), ...walk(tree.props.footer)];
}

test("official danger row is hidden only in marked session menus and restores every native state", async () => {
  const session = makeMenu({ session: true, locked: true });
  const workspace = makeMenu({ session: false });
  const roots = [session.root, workspace.root];
  const { test: api } = loadClientBundle({ document: domWith(roots), expose: EXPOSE });
  assert.equal(api.menuPrefs.snapshot().hideOfficialDelete, true, "hiding is the default");
  assert.deepEqual(api.nativeMenuRoots(), [session.root]);
  assert.deepEqual(api.nativeMenuOfficialButtons(session.root), [session.official, session.lockedButton]);
  api.syncNativeMenuVisibility();
  for (const button of [session.official, session.lockedButton]) {
    assert.equal(button.getAttribute("data-se-native-menu-hidden"), "true");
    assert.equal(button.disabled, true);
  }
  assert.equal(session.wrapper.getAttribute("data-se-native-menu-hidden"), "true", "the wrapper owns the native row layout");
  assert.equal(session.official.parentElement.getAttribute("data-se-native-menu-hidden"), undefined, "only the itemWrap wrapper is marked");
  assert.equal(session.archive.getAttribute("data-se-native-menu-hidden"), undefined);
  assert.equal(session.plugin.getAttribute("data-se-native-menu-hidden"), undefined, "the legacy plugin Delete is not touched");
  assert.equal(session.ownButton.disabled, false, "our own native danger row is not mistaken for the official one");
  assert.equal(session.ownButton.getAttribute("data-se-native-menu-hidden"), undefined);
  assert.equal(session.ownWrapper.getAttribute("data-se-native-menu-hidden"), undefined);
  assert.equal(session.nearName.getAttribute("data-se-native-menu-hidden"), undefined, "hashed class matching is exact");
  assert.equal(session.plugin.disabled, false);
  assert.equal(session.archive.disabled, false);
  assert.equal(session.nearName.disabled, false);
  assert.equal(workspace.official.disabled, false, "workspace Delete is never hidden");
  assert.equal(workspace.official.getAttribute("data-se-native-menu-hidden"), undefined);

  // React restoring disabled while the menu remains mounted is observed by the same sync.
  session.official.disabled = false;
  api.syncNativeMenuVisibility();
  assert.equal(session.official.disabled, true);

  // Switching the preference off restores the native row immediately; a host-disabled row stays disabled.
  api.menuPrefs.set({ hideOfficialDelete: false });
  await Promise.resolve();
  assert.equal(session.official.disabled, false);
  assert.equal(session.official.getAttribute("data-se-native-menu-hidden"), undefined);
  assert.equal(session.wrapper.getAttribute("data-se-native-menu-hidden"), undefined);
  assert.equal(session.lockedButton.disabled, true, "the hider never enables a row DSH disabled itself");
  assert.equal(session.lockedButton.getAttribute("data-se-native-menu-hidden"), undefined);

  // Switching it back on hides again; removing the marker (menu closing or a different menu) restores.
  api.menuPrefs.set({ hideOfficialDelete: true });
  await Promise.resolve();
  assert.equal(session.official.disabled, true);
  roots.splice(0, 1);
  api.syncNativeMenuVisibility();
  assert.equal(session.official.disabled, false);
  assert.equal(session.lockedButton.disabled, true);
  assert.equal(session.official.getAttribute("data-se-native-menu-hidden"), undefined);
});

test("the presentation observer re-hides a host-restored row and cleanup restores it", () => {
  const session = makeMenu({ session: true });
  const previous = globalThis.MutationObserver;
  let seen = null;
  class Observer {
    constructor(callback) { this.callback = callback; this.disconnected = false; }
    observe(target, options) { seen = { target, options, callback: this.callback }; }
    disconnect() { this.disconnected = true; }
  }
  globalThis.MutationObserver = Observer;
  try {
    const doc = domWith([session.root]);
    const { test: api } = loadClientBundle({ document: doc, expose: EXPOSE });
    const cleanup = api.installNativeMenuVisibility();
    assert.deepEqual(seen.options, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "class"] });
    assert.equal(seen.target, doc.documentElement);
    assert.equal(session.official.disabled, true);
    session.official.disabled = false;
    seen.callback();
    assert.equal(session.official.disabled, false, "the mutation callback coalesces into a microtask");
    return Promise.resolve().then(() => {
      assert.equal(session.official.disabled, true);
      cleanup();
      assert.equal(session.official.disabled, false);
      assert.equal(session.official.getAttribute("data-se-native-menu-hidden"), undefined);
      assert.equal(session.wrapper.getAttribute("data-se-native-menu-hidden"), undefined);
    });
  } finally {
    if (previous === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = previous;
  }
});

test("the row menu keeps its session marker even when both plugin rows are switched off", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const label = (key) => key;
  api.menuPrefs.set({ hidden: ["bogus", "delete", "reveal", "delete"] });
  assert.deepEqual(api.menuPrefs.snapshot(), { hidden: ["reveal", "delete"], hideOfficialDelete: true });
  api.menuPrefs.set({ hidden: ["nope"] });
  assert.deepEqual(api.menuPrefs.snapshot(), { hidden: [], hideOfficialDelete: true }, "an older host answer cannot unhide the native row");
  api.menuPrefs.set({ hidden: ["reveal", "delete"], hideOfficialDelete: true });
  const marked = api.SessionMenuItems({ sessionId: "s1", t: label });
  assert.ok(marked, "the marker stays mounted for the native row");
  const nodes = walk(marked.children);
  assert.ok(nodes.some((node) => node.type === "span" && node.props["data-se-session-menu"] === "" && node.props.hidden === true));
  assert.equal(nodes.some((node) => node.type === "button"), false, "both plugin rows are hidden");
  api.menuPrefs.set({ hidden: [], hideOfficialDelete: false });
  const visible = walk(api.SessionMenuItems({ sessionId: "s1", t: label }).children);
  assert.equal(visible.some((node) => node.props?.["data-se-session-menu"] === ""), false, "no marker when DSH official removal is enabled");
  assert.equal(visible.filter((node) => node.type === "button").length, 2);
  api.menuPrefs.set({ hidden: ["reveal", "delete"], hideOfficialDelete: false });
  assert.equal(api.SessionMenuItems({ sessionId: "s1", t: label }), null, "with the native row left visible there is nothing to render");
});

test("the settings switch defaults on and saves only its own boolean", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const writes = [];
  const t = (key) => key;
  const renderSwitch = (menu, saving = false) => {
    const tree = api.FeatureGroup({ t, header: { style: "auto", hidden: [] }, menu, sidebar: {}, strip: {}, saving, save: (patch) => writes.push(patch) });
    const nodes = walk(tree);
    assert.ok(nodes.some((node) => node.props?.label === "setMenuHideOfficial" && node.props?.hint === "setMenuHideOfficialHint"));
    return nodes.find((node) => typeof node.type === "function" && node.props?.title === "setMenuHideOfficial");
  };
  const on = renderSwitch({ hidden: ["delete"] });
  assert.equal(on.props.on, true, "an old document without the key keeps the default-on behavior");
  assert.equal(on.props.disabled, false);
  on.props.onToggle(false);
  assert.deepEqual(writes, [{ shell: { menu: { hideOfficialDelete: false } } }], "no plugin-row hidden list is sent");
  const off = renderSwitch({ hidden: ["delete"], hideOfficialDelete: false });
  assert.equal(off.props.on, false);
  off.props.onToggle(true);
  assert.deepEqual(writes.at(-1), { shell: { menu: { hideOfficialDelete: true } } });
  assert.equal(renderSwitch({ hidden: [] }, true).props.disabled, true);
});

test("delete confirmation punctuation is supplied once and the visual fixes have real CSS rules", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const detail = api.T("mutations.sessionsDeleteWithChoice", [1]);
  assert.equal(detail, "将删除 1 个会话。勾选下方选项可直接删除，不经过回收站。");
  const question = api.deleteConfirmationMessage(detail);
  assert.equal(question, "删除 将删除 1 个会话。勾选下方选项可直接删除，不经过回收站？");
  assert.ok(!question.includes("。？"), "the inner sentence stop must not sit next to the question mark");
  const directWarning = api.T("common.deleteDirectWarning");
  assert.equal(directWarning, "删除后不可恢复，确定删除？");
  assert.equal(api.deleteConfirmationMessage(detail, " " + directWarning), question + " " + directWarning);

  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.ok(css.includes('[data-se-native-menu-hidden="true"]{display:none!important}'), "the marked native row is actually removed from layout");
  assert.ok(css.includes(".se-shell .se-dlg-msg.is-warning{color:var(--sm-danger"), "the direct-delete warning takes the destructive colour");
  assert.match(css, /\.se-shell button\.se-dlg-danger,\s*\.se-shell \.act\.primary\.se-dlg-danger\{[^}]*background:#e5484d;[^}]*color:#fff/, "native and fallback destructive confirm buttons are solid red");
});

test("delete confirmation returns the ticked direct choice while an unticked or cancelled one keeps the bin", async () => {
  const hooks = hookRuntime();
  const { test: api } = loadClientBundle({ react: hooks.react, expose: EXPOSE });
  const options = { title: "Delete this session?", message: "Choose how.", confirmLabel: "Delete", cancelLabel: "Cancel" };
  let pending = api.askDeleteConfirm(options);
  let dialog = api.dialogStore.getSnapshot();
  assert.equal(dialog.kind, "confirm");
  assert.equal(dialog.danger, true);
  assert.equal(dialog.acknowledge, null, "ordinary deletion keeps the simple confirm");
  assert.equal(dialog.directOption, "直接删除", "the tick label carries no recycle-bin parenthetical");
  assert.equal(typeof dialog.directWarning, "string");
  assert.notEqual(dialog.directWarning, dialog.directOption, "the checked warning is not the neutral tick label");
  let nodes = renderDialog(api, hooks.runtime, dialog);
  let box = nodes.find((node) => node.type === "input" && node.props.type === "checkbox");
  const tickLabel = () => nodes.find((node) => node.type === "label" && String(node.props.className).includes("se-dlg-ack"));
  const bodyMessage = () => nodes.find((node) => node.type === "p" && String(node.props.className).includes("se-dlg-msg"));
  const confirmButton = () => nodes.find((node) => node.type === "button" && node.children?.join("") === "Delete");
  assert.ok(box, "the confirm carries a checkbox");
  assert.equal(box.props.checked, false, "soft delete is still the default");
  assert.equal(tickLabel().props.className, "se-dlg-ack", "the tick label is never the warning");
  assert.equal(tickLabel().children[1].children.join(""), dialog.directOption);
  assert.equal(bodyMessage().props.className, "se-dlg-msg");
  assert.equal(bodyMessage().children.join(""), dialog.message);
  assert.ok(confirmButton().props.className.split(/\s+/).includes("se-dlg-danger"), "the destructive confirm is visibly red in the fallback frame too");
  box.props.onChange({ target: { checked: true } });
  nodes = renderDialog(api, hooks.runtime, dialog);
  box = nodes.find((node) => node.type === "input" && node.props.type === "checkbox");
  assert.equal(box.props.checked, true);
  assert.equal(tickLabel().props.className, "se-dlg-ack", "the option stays neutral when ticked");
  assert.equal(tickLabel().children[1].children.join(""), dialog.directOption);
  assert.equal(bodyMessage().props.className, "se-dlg-msg is-warning", "the warning turns red in the message slot");
  assert.equal(bodyMessage().children.join(""), dialog.directWarning);
  // Unticking restores the ordinary message and returns to the recycle-bin path.
  box.props.onChange({ target: { checked: false } });
  nodes = renderDialog(api, hooks.runtime, dialog);
  assert.equal(bodyMessage().props.className, "se-dlg-msg");
  assert.equal(bodyMessage().children.join(""), dialog.message);
  nodes.find((node) => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } });
  nodes = renderDialog(api, hooks.runtime, dialog);
  confirmButton().props.onClick();
  assert.deepEqual(await pending, { confirmed: true, direct: true });
  assert.equal(api.dialogStore.getSnapshot(), null);

  // A fresh dialog starts unchecked even after the previous one chose direct deletion.
  pending = api.askDeleteConfirm(options);
  dialog = api.dialogStore.getSnapshot();
  hooks.runtime.cells = [];
  nodes = renderDialog(api, hooks.runtime, dialog);
  box = nodes.find((node) => node.type === "input" && node.props.type === "checkbox");
  assert.equal(box.props.checked, false);
  nodes = renderDialog(api, hooks.runtime, dialog);
  assert.equal(nodes.find((node) => node.type === "p" && String(node.props.className).includes("se-dlg-msg")).props.className, "se-dlg-msg", "a fresh dialog never inherits the red warning");
  confirmButton().props.onClick();
  assert.deepEqual(await pending, { confirmed: true, direct: false });

  pending = api.askDeleteConfirm(options);
  dialog = api.dialogStore.getSnapshot();
  hooks.runtime.cells = [];
  nodes = renderDialog(api, hooks.runtime, dialog);
  nodes.find((node) => node.type === "button" && node.children?.join("") === "Cancel").props.onClick();
  assert.deepEqual(await pending, { confirmed: false, direct: false });

  // The ordinary confirm keeps its boolean contract and has no extra checkbox.
  pending = api.askConfirm(options);
  dialog = api.dialogStore.getSnapshot();
  hooks.runtime.cells = [];
  nodes = renderDialog(api, hooks.runtime, dialog);
  assert.equal(nodes.some((node) => node.type === "input" && node.props.type === "checkbox"), false);
  const neutralConfirm = nodes.find((node) => node.type === "button" && node.children?.join("") === "Delete");
  assert.ok(!neutralConfirm.props.className.split(/\s+/).includes("se-dlg-danger"), "an ordinary confirm keeps its primary colour");
  neutralConfirm.props.onClick();
  assert.equal(await pending, true);
});

test("a notice has one close action and replacing a dialog settles it as cancelled", async () => {
  const hooks = hookRuntime();
  const { test: api } = loadClientBundle({ react: hooks.react, expose: EXPOSE });
  const direct = api.askDeleteConfirm({ title: "Delete?", confirmLabel: "Delete", cancelLabel: "Cancel" });
  const notice = api.askNotice({ title: "Delete permanently", message: "Backup kept; retry later." });
  assert.deepEqual(await direct, { confirmed: false, direct: false }, "a replaced confirm is never reported as accepted");
  const dialog = api.dialogStore.getSnapshot();
  assert.equal(dialog.kind, "notice");
  assert.equal(dialog.message, "Backup kept; retry later.");
  const nodes = renderDialog(api, hooks.runtime, dialog);
  const buttons = nodes.filter((node) => node.type === "button");
  assert.equal(buttons.length, 1, "a notice cannot be mistaken for a destructive confirmation");
  buttons[0].props.onClick();
  assert.equal(await notice, undefined);
  assert.equal(api.dialogStore.getSnapshot(), null);
});

/** Let the async deletion flow reach its confirmation before settling it. */
async function until(check) {
  for (let i = 0; i < 100; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (check()) return;
  }
  throw new Error("condition was not reached");
}

test("native session rows follow archive and keep the locale-bound official labels", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const contribution = api.nativeSessionMenuContribution();
  assert.equal(contribution.target, "session");
  assert.equal(contribution.id, "session-actions");
  assert.ok(contribution.order > 600, "archive is registered at order 600");
  assert.ok(contribution.order < 700, "DSH official delete is registered at order 700");
  let actions = contribution.resolve({ sessionId: "s1" });
  assert.deepEqual(actions.map((action) => action.id), ["reveal", "delete"]);
  for (const action of actions) {
    assert.equal(action.afterContent, true, "both rows live in the native footer after archive");
    assert.equal(action.separatorBefore, undefined, "the native footer border already separates the block");
    assert.ok(typeof action.label === "string" && action.label.length > 0);
    assert.ok(typeof action.label === "string" && action.label.length > 0, "labels are supplied by the bound locale");
  }
  assert.equal(actions[0].icon.key, "session-navigator.reveal");
  assert.equal(actions[1].icon.key, "session-navigator.delete");
  assert.notEqual(actions[0].danger, true);
  assert.equal(actions[1].danger, true, "the native row owns its danger tokens and hover");
  assert.equal(typeof actions[0].run, "function");
  assert.equal(typeof actions[1].run, "function");
  api.menuPrefs.set({ hidden: ["reveal"] });
  assert.deepEqual(contribution.resolve({ sessionId: "s1" }).map((action) => action.id), ["delete"]);
  api.menuPrefs.set({ hidden: ["delete"] });
  assert.deepEqual(contribution.resolve({ sessionId: "s1" }).map((action) => action.id), ["reveal"]);
  api.menuPrefs.set({ hidden: ["reveal", "delete"] });
  assert.deepEqual(contribution.resolve({ sessionId: "s1" }), []);
  api.menuPrefs.set({ hidden: [] });
  assert.deepEqual(contribution.resolve({ sessionId: "" }), []);
  assert.deepEqual(contribution.resolve(null), []);
});

test("native row icons carry the ownership marker so the hider leaves them alone", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const revealIcon = api.NativeSessionMenuIcon({ icon: { key: "session-navigator.reveal" } });
  assert.equal(typeof revealIcon.type, "function", "no DOM wrapper: the component itself resolves directly inside the host itemIcon");
  const reveal = revealIcon.type(revealIcon.props);
  assert.equal(reveal.type, "svg");
  assert.equal(reveal.props["data-se-native-menu-own"], "reveal");
  assert.equal(reveal.props.width, 14);
  assert.equal(reveal.props.height, 14);
  assert.equal(reveal.props.viewBox, "0 0 16 16");
  assert.equal(reveal.children.some((child) => child && typeof child === "object" && typeof child.type === "string"), false, "the glyph is direct SVG content, never baseline-aligned inside another span");
  const remove = api.NativeSessionMenuIcon({ icon: { key: "session-navigator.delete" } });
  const trash = remove;
  assert.equal(trash.type, "svg", "the delete glyph is directly centred, with no wrapper span");
  assert.equal(trash.props["data-se-native-menu-own"], "delete");
  assert.equal(trash.props.width, 14);
  assert.equal(trash.props.height, 14);
  assert.equal(trash.props.viewBox, "0 0 16 16");
  assert.equal(trash.props.width, 14);
  assert.equal(trash.props.height, 14);
  assert.equal(trash.props.strokeWidth, 1);
  assert.equal(trash.props.strokeLinecap, undefined, "official square caps, not rounded panel strokes");
  const paths = trash.props.dangerouslySetInnerHTML.__html;
  assert.equal(paths.match(/<path /g)?.length, 5);
  assert.equal(paths.match(/vector-effect="non-scaling-stroke"/g)?.length, 5);
  assert.match(paths, /M1\.28149 3\.88831H14\.7187/);
  assert.match(paths, /M2\.57349 3\.88831L3\.19366 13\.2943/);
  assert.match(paths, /M6\.44946 6\.98926V11\.1238/);
  assert.match(paths, /M9\.55054 6\.98926V11\.1238/);
  assert.equal(paths.match(/stroke="currentColor"/g)?.length, 5, "the native danger token supplies the icon colour");
});

test("native registration binds the settings dictionary and falls back to legacy rows on disposal", () => {
  const { test: api } = loadClientBundle({ expose: EXPOSE });
  const icons = [];
  const disposed = { menu: 0, icons: [0, 0], slots: 0 };
  let transition = null;
  let cleanup = null;
  const ctx = {
    effect(fn) { cleanup = fn(); return cleanup; },
    slots: {
      inject(name, factory) {
        assert.equal(name, "contextMenu.icon");
        const iterator = factory();
        for (let step = iterator.next(); !step.done; step = iterator.next()) assertEqualsRegistered(step.value);
        function assertEqualsRegistered(dispose) { assert.equal(typeof dispose, "function"); icons.at(-1).dispose = dispose; }
        return () => { disposed.slots++; for (const icon of icons) icon.dispose(); };
      },
      register(input, Icon) { const index = icons.length; icons.push({ input, Icon }); return () => { disposed.icons[index]++; }; },
    },
    locale: { bind(namespace) { assert.equal(namespace, "session-navigator"); return (key) => ({ hdrReveal: "在资源管理器中查看", hdrDelete: "删除" }[key] ?? key); } },
    get(name) { return name === "contextMenus" ? { register(input) { transition = input; return () => { disposed.menu++; }; } } : null; },
  };
  api.installNativeSessionMenu(ctx);
  assert.deepEqual(icons.map((icon) => icon.input), [
    { name: "contextMenu.icon", key: "session-navigator.reveal" },
    { name: "contextMenu.icon", key: "session-navigator.delete" },
  ]);
  assert.equal(disposed.icons[0], 0);
  assert.equal(transition.id, "session-actions");
  assert.deepEqual(transition.resolve({ sessionId: "s1" }).map((action) => action.label), ["在资源管理器中查看", "删除"]);
  const marker = api.SessionMenuItems({ sessionId: "s1", t: (key) => key });
  assert.equal(marker.type, "span", "native hosts keep only the session marker in the legacy slot");
  assert.equal(marker.props["data-se-session-menu"], "");
  cleanup();
  assert.equal(disposed.menu, 1);
  assert.equal(disposed.icons[0], 1);
  assert.equal(disposed.icons[1], 1);
  const legacy = api.SessionMenuItems({ sessionId: "s1", t: (key) => key });
  assert.ok(walk(legacy.children).some((node) => node.props?.["data-se-session-menu"] === ""), "legacy rows render again after disposal");
  assert.equal(walk(legacy.children).filter((node) => node.type === "button").length, 2);
});

test("native actions show localized labels, read running state and route soft or direct deletion", async () => {
  const hooks = hookRuntime();
  const state = { running: false, fail: false };
  const fetch = recordingFetch((call) => {
    if (call.method === "GET") return { ok: true, result: { running: state.running } };
    if (call.url.endsWith("/purge") && state.fail) return { ok: false, status: 409, code: "official-delete-pending", error: "kept" };
    return { ok: true, result: call.url.endsWith("/purge") ? { purged: ["s1"], errors: [], official: ["s1"], records: {}, recordsError: "" } : { trashed: ["s1"] } };
  });
  const { test: api } = loadClientBundle({ react: hooks.react, fetch, expose: EXPOSE });
  const strings = { hdrReveal: "Show in explorer", hdrDelete: "Delete", hdrDeleteTitle: "Delete this session?", hdrDeleteMessage: "It moves to the recycle bin.", hdrDeleteRunningMessage: "Close it in DSH first.", hdrCancel: "Cancel" };
  let cleanup = null;
  const ctx = {
    effect(fn) { cleanup = fn(); return cleanup; },
    slots: { inject() {}, register() { return () => {}; } },
    locale: { bind() { return (key) => strings[key] ?? key; } },
    get(name) { return name === "contextMenus" ? { register(input) { ctx.input = input; return () => {}; } } : null; },
  };
  api.installNativeSessionMenu(ctx);
  const remove = ctx.input.resolve({ sessionId: "s1" }).find((action) => action.id === "delete");
  assert.equal(remove.label, "Delete", "never the raw hdrDelete key");
  let pending = remove.run();
  await until(() => api.dialogStore.getSnapshot()?.kind === "confirm");
  let dialog = api.dialogStore.getSnapshot();
  assert.equal(dialog.title, strings.hdrDeleteTitle);
  assert.equal(dialog.message, strings.hdrDeleteMessage);
  assert.equal(dialog.confirmLabel, "Delete");
  assert.equal(dialog.cancelLabel, "Cancel");
  api.dialogStore.settle({ confirmed: true, direct: true });
  await pending;
  let writes = fetch.calls.filter((call) => call.method === "POST" && !call.url.endsWith("/bridge/commands"));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.endsWith("/purge"));
  assert.deepEqual(writes[0].body, { ids: ["s1"], direct: true });
  assert.equal(api.dialogStore.getSnapshot(), null, "a successful native delete needs no notice");
  state.running = true;
  pending = remove.run();
  await until(() => api.dialogStore.getSnapshot()?.kind === "confirm");
  dialog = api.dialogStore.getSnapshot();
  assert.equal(dialog.message, strings.hdrDeleteRunningMessage);
  api.dialogStore.settle({ confirmed: true, direct: false });
  await pending;
  writes = fetch.calls.filter((call) => call.method === "POST" && !call.url.endsWith("/bridge/commands"));
  assert.equal(writes.length, 2);
  assert.ok(writes[1].url.endsWith("/trash"));
  assert.deepEqual(writes[1].body, { ids: ["s1"] });
  state.running = false;
  state.fail = true;
  pending = remove.run();
  await until(() => api.dialogStore.getSnapshot()?.kind === "confirm");
  api.dialogStore.settle({ confirmed: true, direct: true });
  await until(() => api.dialogStore.getSnapshot()?.kind === "notice");
  dialog = api.dialogStore.getSnapshot();
  assert.equal(dialog.kind, "notice", "a failed native delete reports why the backup remains");
  assert.ok(typeof dialog.title === "string" && dialog.title.length > 0 && dialog.title !== "common.deletePermanently");
  assert.ok(typeof dialog.message === "string" && !dialog.message.startsWith("mutations."), "the official-error notice is localized, not a raw key");
  assert.ok(!dialog.message.includes("kept"), "the raw server message is not shown for a known official code");
  api.dialogStore.settle(undefined);
  await pending;
  assert.equal(api.dialogStore.getSnapshot(), null);
  state.fail = false;
  cleanup();
});
