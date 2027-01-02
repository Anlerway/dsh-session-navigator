/**
 * The settings document: defaults, merging and normalisation. It is the one place where a bad
 * value can leak into the UI from disk, so every branch of `normalizeSettings` is checked here
 * rather than discovered in a screenshot.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, parse } from "node:path";

import {
  BALL_STYLES,
  DATE_FORMATS,
  ENTRY_MODES,
  HEADER_ACTION_KEYS,
  HEADER_STYLES,
  MENU_ACTION_KEYS,
  MAX_DIM,
  MAX_WALLPAPER_PERCENT,
  MAX_WALLPAPER_FPS,
  MIN_WALLPAPER_FPS,
  DEFAULT_WALLPAPER_FPS,
  OPEN_MODES,
  SIDEBAR_ARCHIVE_FILTERS,
  SIDEBAR_EXPANDED_ID_MAX,
  SIDEBAR_EXPANDED_MAX,
  SIDEBAR_LAYOUTS,
  SIDEBAR_MODES,
  SIZE_FORMATS,
  STRIP_LIMIT_DEFAULT,
  STRIP_LIMIT_MAX,
  STRIP_LIMIT_MIN,
  STRIP_MODES,
  SUBAGENT_MODES,
  defaultSettings,
  mergeSettings,
  MODAL_FREE_MIN,
  normalizeBounds,
  normalizeFreeRect,
  normalizeSidebarExpanded,
  normalizeWallpaperFps,
  normalizeSettings,
} from "../src/domain/settings.js";

test("defaults keep the panel plain: 浮窗, the default box, no scrim", () => {
  const settings = defaultSettings();
  // Hard constraint 10: a wallpaper must never be darkened by default.
  assert.equal(settings.shell.modal.dim, 0);
  assert.equal(settings.shell.modal.closeOnBackdrop, true);
  // No rectangle until the user drags one: the stylesheet's own box is what a fresh install uses, and
  // the preset vocabulary is not in the document at all.
  assert.equal(settings.shell.modal.free, null);
  // The mode is the one size word left: it says how a rectangle is read, not how big it is.
  assert.equal(settings.shell.modal.sizing, "fixed");
  assert.equal("size" in settings.shell.modal, false);
  assert.equal("percent" in settings.shell.modal, false);
  assert.equal(settings.shell.window.gpu, true);
  assert.equal(settings.shell.window.alwaysOnTop, false);
  assert.equal(settings.shell.window.bounds, null);
  // The plugin stores no runtime preference: the browser component is not
  // shared with, or adopted from, any other plugin.
  assert.equal("component" in settings, false);
  // The default open mode is the floating window: the detached window needs the browser
  // component, and a launch that lands nowhere is worse than a modest one.
  assert.equal(settings.shell.open.mode, "panel");
  // Floating window, detached popup and right sidebar — the third lands in DSH's own sidebar,
  // and a build without one falls back at launch rather than at save time.
  assert.deepEqual([...OPEN_MODES], ["panel", "detached", "docked"]);
  // The retired "native modal" axis is gone too: it lived on shell.modal.
  assert.equal("presentation" in settings.shell.modal, false);
  assert.equal(settings.dataDir.current, null);
});

test("normalizeSettings always returns a complete document", () => {
  const settings = normalizeSettings(null);
  assert.deepEqual(settings, defaultSettings());
  assert.deepEqual(normalizeSettings({}), defaultSettings());
  assert.deepEqual(normalizeSettings("nonsense"), defaultSettings());
});

test("默认打开方式 is a closed vocabulary of three launch modes", () => {
  // Every real mode survives a round trip.
  for (const mode of OPEN_MODES) {
    assert.equal(normalizeSettings({ shell: { open: { mode } } }).shell.open.mode, mode);
  }
  // Anything else — including a hand-edited file, and the retired shell.openMode
  // that used to hold the same vocabulary one level up — lands on the floating window instead
  // of reaching the launch path as an unknown string.
  for (const legacy of ["window", "detached-window", "float", "auto", "nonsense", 42]) {
    assert.equal(normalizeSettings({ shell: { open: { mode: legacy } } }).shell.open.mode, "panel");
  }
  assert.equal(normalizeSettings({ shell: { openMode: "detached" } }).shell.open.mode, "panel");
});

test("a launch-mode patch merges without disturbing the modal group", () => {
  const merged = mergeSettings(defaultSettings(), { shell: { open: { mode: "detached" } } });
  assert.equal(merged.shell.open.mode, "detached");
  assert.equal(merged.shell.modal.free, null);
  assert.equal(merged.shell.modal.closeOnBackdrop, true);
});

test("侧边栏 is 原生 unless the document asks for the tree", () => {
  // The rail is host chrome: a document written before the key existed — and a
  // hand-edited value — has to leave DSH's own list standing.
  assert.equal(defaultSettings().shell.sidebar.mode, "native");
  assert.equal(normalizeSettings({}).shell.sidebar.mode, "native");
  assert.deepEqual([...SIDEBAR_MODES], ["native", "tree"]);
  for (const mode of SIDEBAR_MODES) {
    assert.equal(normalizeSettings({ shell: { sidebar: { mode } } }).shell.sidebar.mode, mode);
  }
  for (const bad of ["folders", "", true, 1, null]) {
    assert.equal(normalizeSettings({ shell: { sidebar: { mode: bad } } }).shell.sidebar.mode, "native");
  }
  // Three fields, one group. The client sends all three together, and the
  // settings page still writes only `mode` — a replace would reset the view choice every time
  // that page was saved, so the merge keeps what it had.
  const merged = mergeSettings(defaultSettings(), { shell: { sidebar: { mode: "tree" } } });
  assert.deepEqual(merged.shell.sidebar, { mode: "tree", layout: "tree", archive: "hide", sort: "default", entry: true, expanded: [] });
  assert.equal(merged.shell.open.mode, "panel", "the launch mode is untouched");
});

test("侧边栏 展开记录：bounded, deduplicated ids; other sidebar writes leave the list alone", () => {
  assert.deepEqual(defaultSettings().shell.sidebar.expanded, []);
  assert.deepEqual(normalizeSettings({}).shell.sidebar.expanded, []);
  assert.deepEqual(SIDEBAR_EXPANDED_MAX, 256);
  assert.deepEqual(SIDEBAR_EXPANDED_ID_MAX, 200);
  const kept = normalizeSidebarExpanded(["w-ws-1", "n-f-notes", "w-ws-1", 7, null, "", " w-ws-2", "w-ws-2 ", "n-" + "x".repeat(200), "n-ok"]);
  assert.deepEqual(kept, ["w-ws-1", "n-f-notes", "n-ok"]);
  for (const bad of [null, undefined, "w-ws-1", { 0: "w-ws-1", length: 1 }, true]) {
    assert.deepEqual(normalizeSidebarExpanded(bad), []);
    assert.deepEqual(normalizeSettings({ shell: { sidebar: { expanded: bad } } }).shell.sidebar.expanded, []);
  }
  const many = Array.from({ length: SIDEBAR_EXPANDED_MAX + 20 }, (_, index) => "node-" + index);
  const bounded = normalizeSettings({ shell: { sidebar: { expanded: many } } }).shell.sidebar.expanded;
  assert.equal(bounded.length, SIDEBAR_EXPANDED_MAX);
  assert.equal(bounded[0], "node-0");
  assert.equal(bounded.at(-1), "node-" + (SIDEBAR_EXPANDED_MAX - 1));
  // Selecting a new layout/mode must not close the user's branches; saving branches must not change the view.
  const remembered = mergeSettings(defaultSettings(), { shell: { sidebar: { expanded: ["w-ws-1", "n-f-notes"] } } });
  const viewed = mergeSettings(remembered, { shell: { sidebar: { layout: "list", mode: "tree" } } });
  assert.deepEqual(viewed.shell.sidebar.expanded, ["w-ws-1", "n-f-notes"]);
  assert.equal(viewed.shell.sidebar.layout, "list");
  const collapsed = mergeSettings(remembered, { shell: { sidebar: { expanded: [] } } });
  assert.deepEqual(collapsed.shell.sidebar.expanded, []);
  assert.equal(collapsed.shell.sidebar.layout, "tree");
  assert.equal(collapsed.shell.sidebar.mode, "native");
  assert.deepEqual(normalizeSettings(remembered).shell.sidebar.expanded, ["w-ws-1", "n-f-notes"]);
});

test("侧边栏的 视图 选择：按会话树 + 隐藏已归档, and a closed vocabulary", () => {
  // The host's own browser header ships by-session-tree and hide-archived; the tree asks the
  // same two questions, so it starts with the same answers.
  assert.equal(defaultSettings().shell.sidebar.layout, "tree");
  assert.equal(defaultSettings().shell.sidebar.archive, "hide");
  assert.deepEqual([...SIDEBAR_LAYOUTS], ["tree", "list"]);
  assert.deepEqual([...SIDEBAR_ARCHIVE_FILTERS], ["hide", "all", "only"]);
  for (const layout of SIDEBAR_LAYOUTS) {
    assert.equal(normalizeSettings({ shell: { sidebar: { layout } } }).shell.sidebar.layout, layout);
  }
  for (const archive of SIDEBAR_ARCHIVE_FILTERS) {
    assert.equal(normalizeSettings({ shell: { sidebar: { archive } } }).shell.sidebar.archive, archive);
  }
  for (const bad of ["flat", "", true, 1, null]) {
    assert.equal(normalizeSettings({ shell: { sidebar: { layout: bad } } }).shell.sidebar.layout, "tree");
    assert.equal(normalizeSettings({ shell: { sidebar: { archive: bad } } }).shell.sidebar.archive, "hide");
  }
});

test("会话界面按钮样式 is a closed vocabulary, defaulting to 自动", () => {
  // A document written before the key existed keeps the responsive behaviour
  // the strip always had, not a surprise icon-only bar.
  assert.equal(defaultSettings().shell.header.style, "auto");
  assert.equal(normalizeSettings({}).shell.header.style, "auto");
  assert.deepEqual([...HEADER_STYLES], ["auto", "icon", "off"]);
  for (const style of HEADER_STYLES) {
    assert.equal(normalizeSettings({ shell: { header: { style } } }).shell.header.style, style);
  }
  // Anything else falls back instead of reaching the strip as an unknown value.
  for (const bad of ["icons", "text", "", true, 1]) {
    assert.equal(normalizeSettings({ shell: { header: { style: bad } } }).shell.header.style, "auto");
  }
});

test("a header-style patch merges without disturbing its siblings", () => {  const merged = mergeSettings(defaultSettings(), { shell: { header: { style: "icon" } } });
  assert.equal(merged.shell.header.style, "icon");
  assert.equal(merged.shell.open.mode, "panel");
  assert.equal(merged.shell.modal.closeOnBackdrop, true);
  // A later patch that only touches the open mode keeps the saved button style.
  const again = mergeSettings(merged, { shell: { open: { mode: "detached" } } });
  assert.equal(again.shell.header.style, "icon");
});

test("标签条模式 is a closed vocabulary, and 数量 a clamped number", () => {
  assert.equal(defaultSettings().shell.strip.enabled, false);
  assert.equal(defaultSettings().shell.strip.mode, "opened", "a fresh document opens browser-like tabs");
  assert.equal(defaultSettings().shell.strip.limit, STRIP_LIMIT_DEFAULT);
  assert.deepEqual([...STRIP_MODES], ["recent", "opened"]);
  for (const mode of STRIP_MODES) {
    assert.equal(normalizeSettings({ shell: { strip: { mode } } }).shell.strip.mode, mode);
  }
  // An unknown word keeps the shape the document already had rather than inventing a third mode.
  for (const bad of ["tabs", "open", "", true, 1]) {
    assert.equal(normalizeSettings({ shell: { strip: { mode: bad } } }).shell.strip.mode, "opened");
  }
  assert.equal(normalizeSettings({ shell: { strip: { limit: 3 } } }).shell.strip.limit, 3);
  assert.equal(normalizeSettings({ shell: { strip: { limit: 99 } } }).shell.strip.limit, STRIP_LIMIT_MAX);
  assert.equal(normalizeSettings({ shell: { strip: { limit: 0 } } }).shell.strip.limit, STRIP_LIMIT_MIN);
  assert.equal(normalizeSettings({ shell: { strip: { limit: 7.6 } } }).shell.strip.limit, 8, "a stored fraction is rounded");
  // A hand-edited string is not a number: the default stands rather than NaN reaching the strip.
  assert.equal(normalizeSettings({ shell: { strip: { limit: "8" } } }).shell.strip.limit, STRIP_LIMIT_DEFAULT);
});

test("a strip patch merges without disturbing the switch or the limit", () => {
  const base = defaultSettings();
  base.shell.strip = { enabled: true, mode: "recent", limit: 8 };
  const merged = mergeSettings(base, { shell: { strip: { mode: "opened" } } });
  assert.equal(merged.shell.strip.mode, "opened");
  assert.equal(merged.shell.strip.enabled, true, "the switch survives a mode-only patch");
  assert.equal(merged.shell.strip.limit, 8, "and so does the limit");
});

test("入口位置 is a closed vocabulary of four, defaulting to the sidebar footer", () => {
  // off is the fourth: no launcher at all, for someone who opens the panel
  // with the open-panel shortcut and wants the corner left alone.
  assert.deepEqual([...ENTRY_MODES], ["sidebar", "ball", "both", "off"]);
  // A document written before the key existed keeps the entry where it always
  // was: an upgrade must not grow a second button nobody asked for.
  assert.equal(defaultSettings().shell.entry.mode, "sidebar");
  assert.equal(normalizeSettings({}).shell.entry.mode, "sidebar");
  assert.equal(normalizeSettings({ shell: { entry: {} } }).shell.entry.mode, "sidebar");
  for (const mode of ENTRY_MODES) {
    assert.equal(normalizeSettings({ shell: { entry: { mode } } }).shell.entry.mode, mode);
  }
  // Anything else falls back rather than reaching the footer as an unknown
  // string that matches none of its four shapes.
  for (const bad of ["floating", "corner", "", true, 2]) {
    assert.equal(normalizeSettings({ shell: { entry: { mode: bad } } }).shell.entry.mode, "sidebar");
  }
});

test("an entry patch merges without disturbing the launch mode", () => {
  const merged = mergeSettings(defaultSettings(), { shell: { entry: { mode: "both" } } });
  assert.equal(merged.shell.entry.mode, "both");
  assert.equal(merged.shell.open.mode, "panel");
  assert.equal(merged.shell.header.style, "auto");
  // And a later patch about the strip does not drop the chosen entry shape.
  const again = mergeSettings(merged, { shell: { header: { style: "icon" } } });
  assert.equal(again.shell.entry.mode, "both");
});

test("每个入口都能单独关掉，名单按目录顺序存", () => {
  // The two lists are the surfaces: the strip's five buttons and the two rows
  // this plugin adds to DSH's session menu. Nothing else can be named here,
  // so a renamed button cannot leave a stale opt-out behind.
  assert.deepEqual([...HEADER_ACTION_KEYS], ["archive", "favorite", "todo", "reveal", "delete"]);
  assert.deepEqual([...MENU_ACTION_KEYS], ["reveal", "delete"]);
  assert.deepEqual(defaultSettings().shell.header.hidden, []);
  assert.deepEqual(defaultSettings().shell.menu.hidden, []);
  // Duplicates and unknown names are dropped, and the survivors keep catalog
  // order so two documents that hide the same buttons compare equal.
  const swept = normalizeSettings({
    shell: { header: { hidden: ["delete", "archive", "delete", "nope"] }, menu: { hidden: ["delete"] } },
  });
  assert.deepEqual(swept.shell.header.hidden, ["archive", "delete"]);
  assert.deepEqual(swept.shell.menu.hidden, ["delete"]);
  // A style-only patch keeps the list: the two halves of the group travel
  // together from the page, but an older client sending just a style must not
  // silently bring hidden buttons back.
  const merged = mergeSettings(swept, { shell: { header: { style: "icon" } } });
  assert.deepEqual(merged.shell.header.hidden, ["archive", "delete"]);
  assert.equal(merged.shell.header.style, "icon");
  // The plugin's own row list is written whole by its checkboxes; an empty list means none hidden.
  // The sibling official-delete switch must survive that write (and vice versa).
  const cleared = mergeSettings(swept, { shell: { menu: { hidden: [] } } });
  assert.deepEqual(cleared.shell.menu.hidden, []);
  assert.equal(cleared.shell.menu.hideOfficialDelete, true);
});

test("官方删除默认隐藏，旧客户端只写插件行名单不会把它放出来", () => {
  assert.equal(defaultSettings().shell.menu.hideOfficialDelete, true);
  assert.equal(normalizeSettings({}).shell.menu.hideOfficialDelete, true);
  for (const bad of ["off", 0, 1, null, undefined]) {
    assert.equal(normalizeSettings({ shell: { menu: { hideOfficialDelete: bad } } }).shell.menu.hideOfficialDelete, true);
  }
  assert.equal(normalizeSettings({ shell: { menu: { hideOfficialDelete: false } } }).shell.menu.hideOfficialDelete, false);
  // A checkbox for a plugin row sends only hidden; it must keep the chosen native-row visibility.
  const custom = mergeSettings(defaultSettings(), { shell: { menu: { hidden: ["delete"], hideOfficialDelete: false } } });
  assert.equal(custom.shell.menu.hideOfficialDelete, false);
  assert.deepEqual(custom.shell.menu.hidden, ["delete"]);
  const oldClient = mergeSettings(custom, { shell: { menu: { hidden: ["reveal"] } } });
  assert.equal(oldClient.shell.menu.hideOfficialDelete, false);
  assert.deepEqual(oldClient.shell.menu.hidden, ["reveal"]);
  // Toggling the official row sends only its own boolean and leaves the plugin row checkboxes alone.
  const reHidden = mergeSettings(oldClient, { shell: { menu: { hideOfficialDelete: true } } });
  assert.equal(reHidden.shell.menu.hideOfficialDelete, true);
  assert.deepEqual(reHidden.shell.menu.hidden, ["reveal"]);
  assert.equal(normalizeSettings(reHidden).shell.menu.hideOfficialDelete, true);
});

test("物理效果 is on by default and travels independently of 入口位置", () => {
  assert.equal(defaultSettings().shell.entry.physics, true);
  assert.equal(normalizeSettings({}).shell.entry.physics, true);
  assert.equal(normalizeSettings({ shell: { entry: { physics: false } } }).shell.entry.physics, false);
  // A hand-edited document may not invent a third state.
  for (const bad of ["off", 0, 1, null]) {
    assert.equal(normalizeSettings({ shell: { entry: { physics: bad } } }).shell.entry.physics, true);
  }
  const moved = mergeSettings(defaultSettings(), { shell: { entry: { mode: "ball" } } });
  assert.equal(moved.shell.entry.mode, "ball");
  assert.equal(moved.shell.entry.physics, true, "moving the entry does not switch physics off");
  const still = mergeSettings(moved, { shell: { entry: { physics: false } } });
  assert.equal(still.shell.entry.mode, "ball", "switching physics off does not move the entry");
  assert.equal(still.shell.entry.physics, false);
});

test("悬浮球样式 is a closed vocabulary of five, defaulting to the folder", () => {
  assert.deepEqual([...BALL_STYLES], ["folder", "deepseek", "chatgpt", "claude", "grok"]);
  // An older document has no style key; the folder is the mark those builds
  // already drew, so an upgrade does not silently change the ball's face.
  assert.equal(defaultSettings().shell.entry.style, "folder");
  assert.equal(normalizeSettings({}).shell.entry.style, "folder");
  assert.equal(normalizeSettings({ shell: { entry: {} } }).shell.entry.style, "folder");
  for (const style of BALL_STYLES) {
    assert.equal(normalizeSettings({ shell: { entry: { style } } }).shell.entry.style, style);
  }
  // A hand-edited file must not ask the route for an image that is not served.
  for (const bad of ["folder.png", "gpt", "", true, 2]) {
    assert.equal(normalizeSettings({ shell: { entry: { style: bad } } }).shell.entry.style, "folder");
  }
  const merged = mergeSettings(defaultSettings(), { shell: { entry: { style: "grok" } } });
  assert.equal(merged.shell.entry.style, "grok");
  // The three entry keys change independently: picking a face does not move the
  // entry or switch physics off, and moving the entry keeps the face.
  assert.equal(merged.shell.entry.mode, "sidebar");
  assert.equal(merged.shell.entry.physics, true);
  const moved = mergeSettings(merged, { shell: { entry: { mode: "ball" } } });
  assert.equal(moved.shell.entry.style, "grok");
});

test("折叠子智能体 and 过滤空会话 are switches, both on by default", () => {
  // Folded is the default because a child is not a session the user can act on:
  // a run that delegated ten times must not push ten dead rows into the list.
  assert.equal(defaultSettings().list.collapseSubagents, true);
  assert.equal(normalizeSettings({}).list.collapseSubagents, true);
  assert.equal(normalizeSettings({ list: { collapseSubagents: false } }).list.collapseSubagents, false);
  // A non-boolean is not a choice: it falls back to the default instead of
  // being coerced, so a hand-edited file cannot invent a third state.
  for (const bad of ["expanded", 0, 1, null]) {
    assert.equal(normalizeSettings({ list: { collapseSubagents: bad } }).list.collapseSubagents, true);
  }
  // A document from the picker era stored a mode word; it must not reset the
  // user's expanded choice back to folded on upgrade.
  assert.equal(normalizeSettings({ list: { subagents: "expanded" } }).list.collapseSubagents, false);
  assert.equal(normalizeSettings({ list: { subagents: "collapsed" } }).list.collapseSubagents, true);
  // The new switch wins over a stale mode word in the same document.
  assert.equal(
    normalizeSettings({ list: { subagents: "collapsed", collapseSubagents: false } }).list.collapseSubagents,
    false,
  );

  // Hide empty sessions hides a session that never started a turn; on by default, and only an
  // explicit `false` turns it off.
  assert.equal(defaultSettings().list.hideBlank, true);
  assert.equal(normalizeSettings({}).list.hideBlank, true);
  assert.equal(normalizeSettings({ list: { hideBlank: false } }).list.hideBlank, false);
  for (const bad of ["yes", 0, 1, null]) {
    assert.equal(normalizeSettings({ list: { hideBlank: bad } }).list.hideBlank, true);
  }

  // The list group merges as one shallow object, so a later toggle keeps it.
  const merged = mergeSettings(defaultSettings(), { list: { collapseSubagents: false } });
  assert.equal(merged.list.collapseSubagents, false);
  assert.equal(merged.list.showArchived, true);
  assert.equal(mergeSettings(merged, { list: { showArchived: false } }).list.collapseSubagents, false);
});

test("日期格式 and 大小单位 are closed vocabularies, defaulting to what the list always showed", () => {
  // Detailed dates and auto conversion are the shipped behaviour: a new setting must not change
  // how an existing panel looks until the user asks for it.
  assert.equal(defaultSettings().list.dateFormat, "date");
  assert.equal(defaultSettings().list.sizeFormat, "auto");
  assert.deepEqual([...DATE_FORMATS], ["date", "relative"]);
  assert.deepEqual([...SIZE_FORMATS], ["auto", "kb"]);

  for (const good of DATE_FORMATS) {
    assert.equal(normalizeSettings({ list: { dateFormat: good } }).list.dateFormat, good);
  }
  for (const good of SIZE_FORMATS) {
    assert.equal(normalizeSettings({ list: { sizeFormat: good } }).list.sizeFormat, good);
  }
  // A hand-edited file cannot invent a third format: the value would reach a
  // formatter with no branch for it and print something nobody chose.
  for (const bad of ["Date", "relative ", "KB", 1, null, {}]) {
    assert.equal(normalizeSettings({ list: { dateFormat: bad } }).list.dateFormat, "date");
    assert.equal(normalizeSettings({ list: { sizeFormat: bad } }).list.sizeFormat, "auto");
  }

  // The two are independent, and a patch of one keeps the other.
  const merged = mergeSettings(defaultSettings(), { list: { dateFormat: "relative" } });
  assert.equal(merged.list.dateFormat, "relative");
  assert.equal(merged.list.sizeFormat, "auto");
  const both = mergeSettings(merged, { list: { sizeFormat: "kb" } });
  assert.equal(both.list.dateFormat, "relative");
  assert.equal(both.list.sizeFormat, "kb");
});

test("an older size vocabulary keeps its mode and drops its presets", () => {
  // The panel used to be sized by presets: `sizing` said fixed or percent, `size` and `percent` named the
  // preset. The mode is still the rule the card is drawn under, so it is read; the presets named four boxes
  // no surface can pick any more, so they must not reach the client.
  for (const modal of [
    { sizing: "fixed", size: "md", percent: "p70" },
    { sizing: "percent", size: "full" },
    { size: "xl" },
  ]) {
    const normalised = normalizeSettings({ shell: { modal } });
    assert.equal("size" in normalised.shell.modal, false);
    assert.equal("percent" in normalised.shell.modal, false);
    assert.equal(normalised.shell.modal.free, null, "and no rectangle is invented from it");
  }
  assert.equal(normalizeSettings({ shell: { modal: { sizing: "percent" } } }).shell.modal.sizing, "percent");
  // A hand-edited mode is not a rule the card could be drawn under.
  assert.equal(normalizeSettings({ shell: { modal: { sizing: "absolute" } } }).shell.modal.sizing, "fixed");
});

test("the scrim is clamped to [0, MAX_DIM]", () => {
  assert.equal(normalizeSettings({ shell: { modal: { dim: 0.35 } } }).shell.modal.dim, 0.35);
  assert.equal(normalizeSettings({ shell: { modal: { dim: -1 } } }).shell.modal.dim, 0);
  assert.equal(normalizeSettings({ shell: { modal: { dim: 4 } } }).shell.modal.dim, MAX_DIM);
  assert.equal(normalizeSettings({ shell: { modal: { dim: "0.5" } } }).shell.modal.dim, 0);
  assert.equal(MAX_DIM, 0.8);
});

test("使用引导 keeps the version it asked at, and nothing else", () => {
  // An empty string is the fresh install *and* every document written before
  // 1.3.0: both must still be offered the tour.
  assert.equal(defaultSettings().shell.guide.seen, "");
  assert.equal(normalizeSettings({}).shell.guide.seen, "");
  assert.equal(normalizeSettings({ shell: { guide: { seen: "  1.3.0  " } } }).shell.guide.seen, "1.3.0");
  // A hand-edited file cannot grow the document.
  assert.equal(normalizeSettings({ shell: { guide: { seen: "9".repeat(40) } } }).shell.guide.seen.length, 24);
  // Anything that is not a string is not a version: ask again.
  assert.equal(normalizeSettings({ shell: { guide: { seen: 42 } } }).shell.guide.seen, "");
  assert.equal(normalizeSettings({ shell: { guide: { seen: null } } }).shell.guide.seen, "");
  // A patch merges without disturbing the groups around it.
  const merged = mergeSettings(defaultSettings(), { shell: { guide: { seen: "1.3.0" } } });
  assert.equal(merged.shell.guide.seen, "1.3.0");
  assert.equal(merged.shell.modal.dim, defaultSettings().shell.modal.dim);
});

test("the GPU switch is a boolean and defaults to on", () => {
  assert.equal(defaultSettings().shell.window.gpu, true);
  assert.equal(normalizeSettings({ shell: { window: { gpu: false } } }).shell.window.gpu, false);
  assert.equal(normalizeSettings({ shell: { window: { gpu: true } } }).shell.window.gpu, true);
  // A string in a hand-edited document is not a switch: keep the default.
  assert.equal(normalizeSettings({ shell: { window: { gpu: "false" } } }).shell.window.gpu, true);
  assert.equal(normalizeSettings({ shell: { window: { alwaysOnTop: false } } }).shell.window.gpu, true);
});

test("remembered window bounds are validated, not echoed", () => {
  const good = normalizeBounds({ left: 10.4, top: 20.6, width: 900, height: 600 });
  assert.deepEqual(good, { left: 10, top: 21, width: 900, height: 600 });
  // Unusable shapes fall back to null instead of reaching the DOM as a style.
  assert.equal(normalizeBounds(null), null);
  assert.equal(normalizeBounds({}), null);
  assert.equal(normalizeBounds({ left: 0, top: 0, width: 10, height: 10 }), null);
  assert.equal(normalizeBounds({ left: "x", top: 0, width: 900, height: 600 }), null);
  assert.equal(normalizeSettings({ shell: { window: { bounds: good } } }).shell.window.bounds.left, 10);
  // Bounds used to live on shell.modal.bounds; they are folded over.
  assert.equal(normalizeSettings({ shell: { modal: { bounds: good } } }).shell.window.bounds.width, 900);
});

test("the panel's dragged rectangle is validated, and clearing it is one write", () => {
  const good = normalizeFreeRect({ unit: "fixed", left: 0.0315, top: 0.09, width: 900, height: 610 });
  assert.deepEqual(good, { unit: "fixed", left: 0.0315, top: 0.09, width: 900, height: 610 });
  // A share keeps four places and a pixel size keeps whole pixels, so a rectangle read back is the one
  // that was written.
  assert.deepEqual(normalizeFreeRect({ unit: "fixed", left: 0.03156, top: 0.5, width: 900.4, height: 610.6 }), {
    unit: "fixed",
    left: 0.0316,
    top: 0.5,
    width: 900,
    height: 611,
  });
  // Nothing unusable may reach the DOM as an inline style — and a rectangle with no unit predates the
  // share model, so guessing what its four numbers meant would move the card somewhere it never was.
  assert.equal(normalizeFreeRect(null), null);
  assert.equal(normalizeFreeRect({}), null);
  assert.equal(normalizeFreeRect({ left: 0.1, top: 0.1, width: 900, height: 600 }), null);
  assert.equal(normalizeFreeRect({ unit: "fixed", left: 0, top: 0, width: "x", height: 600 }), null);
  // A share outside the window is not a place on the screen.
  assert.equal(normalizeFreeRect({ unit: "fixed", left: 1.4, top: 0, width: 900, height: 600 }), null);
  // A panel has two panes to fill, so its floor is higher than a window's 240×180.
  assert.equal(normalizeFreeRect({ unit: "fixed", left: 0, top: 0, width: 400, height: 300 }), null);
  assert.equal(MODAL_FREE_MIN.width, 560);
  // Percent stores the size as a share too, which is what makes the card grow with the window.
  const share = { unit: "percent", left: 0.25, top: 0.25, width: 0.7031, height: 0.75 };
  assert.deepEqual(normalizeFreeRect(share), share);
  assert.equal(normalizeFreeRect({ unit: "percent", left: 0, top: 0, width: 0, height: 0.5 }), null);
  assert.equal(normalizeSettings({ shell: { modal: { free: good } } }).shell.modal.free.width, 900);
  assert.equal(normalizeSettings({}).shell.modal.free, null);
  // A drag merges onto the stored document without disturbing the group around it.
  const merged = mergeSettings(defaultSettings(), { shell: { modal: { free: good } } });
  assert.equal(merged.shell.modal.free.left, 0.0315);
  assert.equal(merged.shell.modal.closeOnBackdrop, true);
  // A double-click on the titlebar clears the rectangle with one write: null, and the card returns to
  // the stylesheet's default box.
  const cleared = mergeSettings(merged, { shell: { modal: { free: null } } });
  assert.equal(cleared.shell.modal.free, null);
});

test("picking a sizing mode keeps the rectangle the card is drawn in", () => {
  const free = { unit: "fixed", left: 0.1, top: 0.1, width: 900, height: 600 };
  const stored = mergeSettings(defaultSettings(), { shell: { modal: { free } } });
  const switched = mergeSettings(stored, { shell: { modal: { sizing: "percent" } } });
  assert.equal(switched.shell.modal.sizing, "percent");
  // A mode is never a reason to forget where the card is: the panel re-expresses this same rectangle under
  // the new rule, so switching changes what the numbers mean and nothing about what is on screen.
  assert.deepEqual(switched.shell.modal.free, free);
});

test("a data directory is remembered only when it is a place the plugin may own", () => {
  assert.equal(normalizeSettings({ dataDir: { current: "C:/tmp/se" } }).dataDir.current, "C:/tmp/se");
  assert.equal(normalizeSettings({ dataDir: { current: "   " } }).dataDir.current, null);
  assert.equal(normalizeSettings({ dataDir: { current: 42 } }).dataDir.current, null);
  // The string decides where a recursive delete runs, so a filesystem root and
  // DSH's own tree are refused here instead of being echoed back to the UI.
  assert.equal(normalizeSettings({ dataDir: { current: parse(process.cwd()).root } }).dataDir.current, null);
  assert.equal(normalizeSettings({ dataDir: { current: join(homedir(), ".dsh", "sessions") } }).dataDir.current, null);
  assert.equal(normalizeSettings({ dataDir: { current: homedir() } }).dataDir.current, null);
});

test("mergeSettings keeps known keys and drops unknown ones", () => {
  const merged = mergeSettings(defaultSettings(), {
    nonsense: true,
    shell: { modal: { dim: 0.2 } },
  });
  assert.equal(merged.shell.modal.dim, 0.2);
  // Sibling keys survive a partial nested patch.
  assert.equal(merged.shell.modal.closeOnBackdrop, true);
  assert.equal("nonsense" in merged, false);
});

test("mergeSettings does not mutate the document it was given", () => {
  const base = defaultSettings();
  const before = JSON.stringify(base);
  mergeSettings(base, { shell: { modal: { dim: 0.4 } } });
  assert.equal(JSON.stringify(base), before);
});

test("the plugin-owned content-index settings are gone, including from documents that saved them", () => {
  assert.equal("search" in defaultSettings(), false);
  for (const legacy of [{ indexCache: false }, { indexIdle: true }, { officialIndex: false }, { officialIndex: true }]) {
    const normalized = normalizeSettings({ search: legacy, list: { dateFormat: "relative" } });
    assert.equal("search" in normalized, false, JSON.stringify(legacy));
    assert.equal(normalized.list.dateFormat, "relative", "the rest of the document is untouched");
    const merged = mergeSettings({ ...defaultSettings(), search: legacy }, { search: legacy });
    assert.equal("search" in merged, false, JSON.stringify(legacy));
  }
});

test("独立窗口美化 is off by default, with a sharp picture, lighter frosted panel, no shade, and startup enhancement", () => {
  const wallpaper = defaultSettings().wallpaper;
  assert.equal(wallpaper.enabled, false, "the picture stays off until the user turns it on");
  assert.equal(wallpaper.blur, 0, "out of the box the picture is sharp");
  assert.equal(wallpaper.frost, 40, "the panel starts with a lighter frost");
  assert.equal(wallpaper.dim, 0, "the picture starts undimmed");
  assert.equal(wallpaper.fps, 20, "moving wallpapers start with a gentle 20 fps ceiling");
  assert.equal(wallpaper.startupEnhance, true, "preloading and retained warmup are opt-out");
  assert.equal(wallpaper.engineEnabled, false, "Wallpaper Engine is off by default until the user turns it on");
  assert.equal("liveIds" in wallpaper, false, "there are no per-wallpaper live switches to seed");
  assert.equal("sync" in wallpaper, false, "the old foreign-plugin sync flag is gone");
  assert.equal(wallpaper.custom, "", "no file until one is uploaded");
  assert.equal(wallpaper.customName, "");
});

test("wallpaper frame-rate ceiling stays a whole number from 5 through 60, with 20 as the fallback", () => {
  assert.equal(MIN_WALLPAPER_FPS, 5);
  assert.equal(MAX_WALLPAPER_FPS, 60);
  assert.equal(DEFAULT_WALLPAPER_FPS, 20);
  for (const [input, expected] of [[5, 5], [20, 20], [45, 45], [60, 60], [5.4, 5], [12.6, 13], [27.5, 28], [4.9, 5], [-12, 5], [0, 5], [60.4, 60], [61, 60], [999, 60]]) {
    assert.equal(normalizeWallpaperFps(input), expected, `${input} is bounded and rounded to a whole frame rate`);
  }
  for (const input of [undefined, null, "30", true, {}, [], NaN, Infinity, -Infinity]) {
    assert.equal(normalizeWallpaperFps(input), 20, `${String(input)} falls back to the default instead of turning motion off`);
  }
  assert.equal(normalizeSettings({}).wallpaper.fps, 20, "a profile saved before this option existed gets the default");
  assert.equal(normalizeSettings({ wallpaper: { fps: 30 } }).wallpaper.fps, 30);
  assert.equal(normalizeSettings({ wallpaper: { fps: "30" } }).wallpaper.fps, 20, "a string is not silently treated as a number");
  assert.equal(normalizeSettings({ wallpaper: { fps: 61 } }).wallpaper.fps, 60);
  assert.equal(normalizeSettings({ wallpaper: { fps: 4 } }).wallpaper.fps, 5);
  const current = normalizeSettings({ wallpaper: { enabled: true, blur: 25, frost: 70, dim: 10, mode: "custom", custom: "wallpaper.png", customName: "海边.png", fps: 35, startupEnhance: false } });
  const merged = mergeSettings(current, { wallpaper: { fps: 45 } });
  assert.equal(merged.wallpaper.fps, 45, "a partial save writes only the new frame ceiling");
  assert.equal(merged.wallpaper.blur, 25);
  assert.equal(merged.wallpaper.frost, 70);
  assert.equal(merged.wallpaper.dim, 10);
  assert.equal(merged.wallpaper.custom, "wallpaper.png");
  assert.equal(merged.wallpaper.startupEnhance, false);
});

test("startup enhancement is a boolean preference, distinct from the wallpaper and engine switches", () => {
  assert.equal(defaultSettings().wallpaper.startupEnhance, true);
  assert.equal(normalizeSettings({ wallpaper: { startupEnhance: false } }).wallpaper.startupEnhance, false);
  assert.equal(normalizeSettings({ wallpaper: { startupEnhance: "off" } }).wallpaper.startupEnhance, true);
  const partial = normalizeSettings({ wallpaper: { frost: 60, dim: 10, enabled: true } });
  assert.equal(partial.wallpaper.startupEnhance, true, "an absent switch adopts its default");
  assert.equal(partial.wallpaper.frost, 60, "stored sliders are preserved");
  assert.equal(partial.wallpaper.dim, 10);
});

test("pausing moving wallpapers on battery is a boolean preference that defaults on", () => {
  assert.equal(defaultSettings().wallpaper.pauseOnBattery, true);
  assert.equal(normalizeSettings({ wallpaper: { pauseOnBattery: false } }).wallpaper.pauseOnBattery, false);
  for (const invalid of ["off", 0, null, {}, []]) {
    assert.equal(normalizeSettings({ wallpaper: { pauseOnBattery: invalid } }).wallpaper.pauseOnBattery, true, `${String(invalid)} adopts the default`);
  }
  const current = normalizeSettings({ wallpaper: { pauseOnBattery: false, fps: 30 } });
  const merged = mergeSettings(current, { wallpaper: { fps: 40 } });
  assert.equal(merged.wallpaper.pauseOnBattery, false, "a partial save keeps the opt-out");
  assert.equal(merged.wallpaper.fps, 40);
});

test("Wallpaper Engine has one boolean master switch; unknown ids and removed keys are ignored", () => {
  const a = "we-0123456789abcdef";
  const b = "we-fedcba9876543210";
  const stored = normalizeSettings({ wallpaper: { enabled: true, engineEnabled: true, liveIds: [a, b], sync: true, frost: 30 } });
  assert.equal(stored.wallpaper.engineEnabled, true, "the master switch is kept");
  assert.equal("liveIds" in stored.wallpaper, false, "per-wallpaper ids are not read");
  assert.equal(stored.wallpaper.frost, 30);
  assert.equal("sync" in stored.wallpaper, false, "sync is not a setting");
  for (const invalid of ["true", 1, null, {}, []]) {
    assert.equal(normalizeSettings({ wallpaper: { engineEnabled: invalid } }).wallpaper.engineEnabled, false, "only a boolean turns it on: " + JSON.stringify(invalid));
  }
  assert.equal(normalizeSettings({ wallpaper: { engineEnabled: true, liveIds: [a] } }).wallpaper.engineEnabled, true);
  assert.equal(normalizeSettings({ wallpaper: { engineEnabled: false, liveIds: [a] } }).wallpaper.engineEnabled, false);
});

test("模糊度, 磨砂度 and 壁纸暗度 are percentages, clamped to the slider's own range", () => {
  for (const key of ["blur", "frost", "dim"]) {
    assert.equal(normalizeSettings({ wallpaper: { [key]: 12 } }).wallpaper[key], 12);
    assert.equal(normalizeSettings({ wallpaper: { [key]: -5 } }).wallpaper[key], 0, "there is nothing below " + key);
    assert.equal(normalizeSettings({ wallpaper: { [key]: 999 } }).wallpaper[key], MAX_WALLPAPER_PERCENT);
    assert.equal(normalizeSettings({ wallpaper: { [key]: 7.6 } }).wallpaper[key], 8, "the slider steps in whole percent");
    assert.equal(
      normalizeSettings({ wallpaper: { [key]: "8" } }).wallpaper[key],
      defaultSettings().wallpaper[key],
      "a string is not a percentage",
    );
  }
  assert.equal(MAX_WALLPAPER_PERCENT, 100, "the ceiling is a whole percentage");
});

test("a custom wallpaper name is a file name the route wrote, never a path", () => {
  const kept = normalizeSettings({ wallpaper: { custom: "wallpaper.mp4", customName: "海边.mp4" } });
  assert.equal(kept.wallpaper.custom, "wallpaper.mp4");
  assert.equal(kept.wallpaper.customName, "海边.mp4");
  // A bare name is all the route ever writes. A path is not, and keeping one
  // would let a hand-edited document point the media route at another file.
  assert.equal(normalizeSettings({ wallpaper: { custom: "../secrets.png" } }).wallpaper.custom, "");
  assert.equal(normalizeSettings({ wallpaper: { custom: "sub/wallpaper.png" } }).wallpaper.custom, "");
  assert.equal(normalizeSettings({ wallpaper: { custom: "C:\\Windows\\x.png" } }).wallpaper.custom, "");
  assert.equal(normalizeSettings({ wallpaper: { custom: 7 } }).wallpaper.custom, "");
  assert.equal(
    normalizeSettings({ wallpaper: { custom: "wallpaper.png", customName: "x".repeat(200) } }).wallpaper.customName.length,
    120,
    "the row prints this name; it is cut, not trusted",
  );
});

test("a keys patch replaces the whole override map, it does not merge per key", () => {
  // JSON has no "delete this entry", so a per-key merge could unbind a command
  // and never put its default back. The client always sends the full map, and
  // `{}` means reset to defaults — which only works if this replace is total.
  const stored = normalizeSettings({ keys: { bindings: { "session.rename": "mod+j", "list.cut": null } } });
  assert.deepEqual(stored.keys.bindings, { "session.rename": "mod+j", "list.cut": null });

  const patched = mergeSettings(stored, { keys: { bindings: { "session.new": "mod+shift+n" } } });
  assert.deepEqual(patched.keys.bindings, { "session.new": "mod+shift+n" }, "the stored overrides do not survive a patch");

  const reset = normalizeSettings(mergeSettings(patched, { keys: { bindings: {} } }));
  assert.deepEqual(reset.keys.bindings, {}, "an empty map is every command back on its default");

  // A command this build does not know, and a chord that repeats the shipped
  // one, are both dropped: neither says anything the default does not.
  const noise = normalizeSettings({ keys: { bindings: { "panel.close": "Escape", "no.such.command": "mod+k" } } });
  assert.deepEqual(noise.keys.bindings, {});
});

test("a wallpaper patch merges without disturbing the groups around it", () => {
  const merged = mergeSettings(defaultSettings(), { wallpaper: { blur: 10 } });
  assert.equal(merged.wallpaper.blur, 10);
  assert.equal(merged.wallpaper.enabled, false);
  assert.equal(merged.shell.modal.free, null);
});
