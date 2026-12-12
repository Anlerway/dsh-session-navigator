/**
 * dsh-session-navigator — settings document shape.
 *
 * One place that knows every setting the plugin stores, so the sidecar default,
 * the HTTP coercion and the settings page can never drift apart.
 *
 * The document is nested on purpose:
 *
 *   {
 *     shell: {
 *       open:   { mode },                 <- 默认打开方式: 浮窗 or 独立弹窗
 *       header: { style },                <- 会话界面按钮样式: 自动 or 仅显示图标
 *       entry:  { mode, physics },       <- 入口位置: 左下角 or 悬浮球 or 全部; 物理效果
 *       guide:  { seen },                 <- 使用引导: the version whose tour was finished
 *       guide:  { seen },                 <- 使用引导: the version whose tour was finished
 *       modal:  { sizing, size, percent, dim, closeOnBackdrop },
 *       window: { gpu, alwaysOnTop, bounds }, <- rendering and geometry of 独立窗口
 *     },
 *     list: {
 *       autoCollapse,   <- 自动折叠: fold a container after entering it
 *       showArchived,   <- 显示已归档的会话: hide the greyed-out tail instead
 *       hideBlank, collapseSubagents,
 *       dateFormat,     <- 日期格式: 详细日期 or 距今时间
 *       sizeFormat,     <- 大小单位: 自动转换 or 固定 KB
 *     },
 *     search: {
 *       indexIdle,      <- 允许空闲时自动建立: build it before it is asked for
 *       // The index file itself has no switch: it is always kept.
 *     },
 *     summary: {
 *       provider, model, effort,   <- AI 字段 › 模型与强度 (empty = let the host pick)
 *       fields: { title, description, tags },  <- 生成哪几项
 *     },
 *     keys: {
 *       bindings,       <- 快捷键: only the shortcuts the user moved (see
 *                          domain/keymap.js — the catalog lives there)
 *     },
 *     ui:        { lang },               <- 界面语言: "auto" follows DSH, else a code
 *     dataDir:   { current },
 *     wallpaper: {
 *       enabled,        <- 独立窗口美化: draw a picture under the panel at all
 *       blur,           <- 图片模糊度 as a percentage: how soft the picture is (0)
 *       frost,          <- 面板磨砂度 as a percentage: how much tint the panel keeps (60)
 *       dim,            <- 壁纸暗度 as a percentage: a black veil over the picture (10)
 *       sync,           <- 跟随壁纸插件: mirror wallpaper-engine's choice
 *       custom,         <- uploaded file's name inside <dataDir>/wallpaper/
 *       customName,     <- the name it was uploaded under, for the row
 *     },
 *   }
 *
 * `settings.v1.json` is written by `store/sidecar.js`, which merges a patch onto
 * the stored payload. Normalisation here is therefore total: whatever is on
 * disk, the host hands the client a complete, type-correct object.
 *
 * Hard constraint 10 in 实现粗规划.md lives here too: `modal.dim` defaults to 0
 * (no scrim, no darkening) and is capped at 0.8, because the panel must stay
 * readable over a wallpaper.
 */

import { LANGS } from "../lang.js";
import { normalizeKeyBindings } from "./keymap.js";
import { isUsableDataDir } from "../paths.js";

/**
 * How the panel's size is expressed.
 *
 *   fixed   — a pixel size that does not change when the browser resizes, so
 *             the panel keeps its exact geometry (what a desktop window does).
 *   percent — a share of the viewport, so the panel grows with the window.
 *
 * The two are kept apart instead of being folded into one preset list: "80%"
 * and "1280px" are different intents, and a single list would have to guess
 * which one the user meant when they resized.
 */
export const MODAL_SIZING = Object.freeze(["fixed", "percent"]);

/** Preset fixed sizes, in pixels; the client maps them to CSS. */
export const MODAL_FIXED_SIZES = Object.freeze(["sm", "md", "lg", "xl"]);

/** Preset percentage sizes, as a share of the viewport. */
export const MODAL_PERCENT_SIZES = Object.freeze(["p50", "p70", "p85", "p100"]);

/** Upper bound for the scrim, so a wallpaper never goes black. */
export const MAX_DIM = 0.8;

/**
 * The ceiling 模糊度, 磨砂度 and 壁纸暗度 all share: they are percentages.
 *
 * Each one spends its number on a different surface — the picture's blur, the
 * panel's tint, a black veil — and 100 always means "as far as that surface
 * goes" (a 40 px blur, an opaque panel, an unreadable picture).
 */
export const MAX_WALLPAPER_PERCENT = 100;

/**
 * The one shape a stored custom-wallpaper file name may take.
 *
 * The host names the file itself and always writes `wallpaper.<ext>`, so this
 * is a re-read check rather than a sanitizer: anything else in the document is a
 * hand-edited file and is dropped instead of being joined onto a path.
 */
export const CUSTOM_FILE = /^wallpaper\.[a-z0-9]{2,5}$/;

/**
 * Where the explorer opens when it is launched from DSH's sidebar.
 *
 *   panel    — 浮窗: the in-page overlay, no extra process, always available.
 *   detached — 独立弹窗: the Electron window, which needs the Electron component.
 *   docked   — 右侧栏: a tab in DSH's own right sidebar, so the explorer stands
 *              beside the conversation instead of over it. It needs a host that
 *              ships the right sidebar; a launch on any other host falls back to
 *              浮窗 and says so.
 *
 * 浮窗 is the default because it cannot fail: the detached window needs a
 * component that may not be installed, the right sidebar does not exist on every
 * DSH release, and a launch that lands nowhere is the worst answer for a button
 * that looks ready.
 */
export const OPEN_MODES = Object.freeze(["panel", "detached", "docked"]);

/**
 * Whose workspace browser DSH's left sidebar draws.
 *
 *   native — DSH's own list, the one every other plugin expects to find.
 *   tree   — this plugin's tree: the same folders, workspaces and sessions the
 *            panel shows, drawn in the sidebar so a session is one click from
 *            the conversation instead of three (open panel, find row, click).
 *
 * 原生 is the default because the sidebar is the host's chrome, not ours: a
 * plugin that silently takes it over is a plugin whose first bug costs the user
 * every other way into DSH. The switch is a button in the sidebar footer, so
 * turning it on is one click and turning it off is the same click.
 */
export const SIDEBAR_MODES = Object.freeze(["native", "tree"]);

/**
 * What the tree's 视图 menu can change (the header that the tree replaces).
 *
 *   layout  — 按会话树 (the folders, workspaces and sessions this plugin owns)
 *             or 单列表 (every session in one flat list). The host's own header
 *             offers three grouping modes; the two a *tree* sidebar can honour
 *             are these — 按工作区 is the host's list, which is the 原生 mode
 *             one button away.
 *   archive — 隐藏已归档 / 显示全部 / 显示已归档, the host's own three states for
 *             the archived tail.
 *
 * Persisted beside "mode" because they are the same kind of fact: how this rail
 * draws, not what the library contains.
 */
export const SIDEBAR_LAYOUTS = Object.freeze(["tree", "list"]);
export const SIDEBAR_ARCHIVE_FILTERS = Object.freeze(["hide", "all", "only"]);

/**
 * How the five buttons in DSH's conversation header are labelled.
 *
 *   auto — icon + word while the window is wide enough, icon alone when the
 *          header gets narrow (the responsive rule the strip always had).
 *   icon — icon alone at every width, for users who know the glyphs and want
 *          the strip to take as little of the title bar as possible.
 *   off  — no strip at all: DSH keeps its own header actions, for someone who
 *          works from the panel and its keyboard shortcuts.
 *
 * Every style but off keeps the label as `title`/`aria-label`, so a bare glyph
 * is never the only name a screen reader or a hover tooltip can give the
 * button. A single button is turned off through `hidden` (HEADER_ACTION_KEYS),
 * which trims the strip without taking it away.
 */
export const HEADER_STYLES = Object.freeze(["auto", "icon", "off"]);

/**
 * The buttons the conversation strip may draw, in the order it draws them.
 *
 * `shell.header.hidden` is a list of these keys and only these: a build that
 * adds a sixth button shows it even though an older document never named it,
 * because the list is an opt-out and not an opt-in.
 */
export const HEADER_ACTION_KEYS = Object.freeze(["archive", "favorite", "todo", "reveal", "delete"]);

/**
 * Where the launcher lives.
 *
 *   sidebar — 左下角: DSH's sidebar footer, the entry every build has had.
 *   ball    — 悬浮球: a round button parked halfway down the right edge,
 *             for a sidebar that is collapsed, crowded by other plugins,
 *             or simply not where the eye goes. It can be dragged anywhere
 *             and thrown; the landing spot belongs to this browser.
 *   both    — 全部: both shapes at once, so the entry is wherever the user
 *             reaches first.
 *   off     — 全部关闭: no entry at all. The panel is then reachable through
 *             打开面板 (快捷键 panel.open) or DSH's own settings page, which is
 *             exactly what someone who wants the chrome gone is asking for.
 *
 * 左下角 is the default because it is the shipped behaviour: a settings
 * file written before this key existed must not sprout a button nobody
 * asked for. The ball stays on top while the panel is open, so the same
 * control can also close what it opened.
 */
export const ENTRY_MODES = Object.freeze(["sidebar", "ball", "both", "off"]);

/**
 * What the floating ball is made of.
 *
 *   folder   — the shipped blue folder, the least surprising choice.
 *   deepseek — the blue-haired maid already used by the desktop surfaces.
 *   chatgpt  — the white-haired dragon girl.
 *   claude   — the orange-haired maid with a sunflower.
 *   grok     — the blonde devil with an axe.
 *
 * The names are also the file stems under assets/ball; the route table serves
 * one fixed file per stem, so an unknown value can only fall back to folder.
 */
export const BALL_STYLES = Object.freeze(["folder", "deepseek", "chatgpt", "claude", "grok"]);

/**
 * The rows this plugin adds to DSH's own session menu.
 *
 * `shell.menu.hidden` names the ones the user turned off. Like the header
 * strip the list is an opt-out: a row is shown unless a document names it,
 * so a later build's row is not born invisible in an old settings file. Only
 * this plugin's rows are managed here — the host draws the rest of the menu.
 */
export const MENU_ACTION_KEYS = Object.freeze(["reveal", "delete"]);

/**
 * How a row spells its timestamp.
 *
 *   date     — 详细日期: the clock time itself (`10-18 06:55`).
 *   relative — 距今时间: `3 天前`, with the unit following the distance.
 *
 * A date is what you want when comparing two rows; a relative time is what you
 * want when scanning for "the one I was in earlier". Neither is right for
 * everyone, so the choice is stored rather than guessed from row width.
 */
export const DATE_FORMATS = Object.freeze(["date", "relative"]);

/**
 * How a row spells a size.
 *
 *   auto — the largest unit that keeps the number readable (B / KB / MB / GB).
 *   kb   — 固定 KB: one unit for every row, so a column can be compared by eye
 *          at the cost of reading `18734 KB` where `18.3 MB` would do.
 */
export const SIZE_FORMATS = Object.freeze(["auto", "kb"]);

/**
 * The legacy 折叠子智能体 choice, kept only to migrate a stored document.
 *
 * The setting is a switch now (`list.collapseSubagents`), because two states
 * were the whole choice; the words survived as a picker and made a binary
 * preference look like a mode. `expanded` maps to `false`.
 */
export const SUBAGENT_MODES = Object.freeze(["collapsed", "expanded"]);

/**
 * Which language the panel itself is written in.
 *
 *   "auto" — follow DSH: the host's own 界面语言 decides (see docs/i18n.md).
 *   a code — the user overrode it for this plugin only.
 *
 * The override exists because DSH's language list and this plugin's dictionary
 * list are not the same list: DSH ships zh/en/ja/es/fr/de/ru/pt, while the panel
 * also speaks 한국어 and 繁體中文, and no host switch can reach those two. The
 * codes are not enumerated here — they come from src/lang.js, the one authority
 * every runtime copy is checked against.
 */
export const UI_LANGS = Object.freeze(["auto", ...LANGS]);

/**
 * A fresh settings document.
 *
 * @returns {any}
 */
export function defaultSettings() {
  return {
    shell: {
      // 默认打开方式 — 浮窗 out of the box (see OPEN_MODES).
      open: { mode: "panel" },
      // 侧边栏 — whose workspace browser the left sidebar draws (see
      // SIDEBAR_MODES). 原生 until the user asks for the tree. Once the tree is
      // on, "layout" and "archive" say what its 视图 menu was last set to
      // (SIDEBAR_LAYOUTS / SIDEBAR_ARCHIVE_FILTERS): 按会话树 and 隐藏已归档 out
      // of the box, which is what the host's own browser header ships too.
      sidebar: { mode: "native", layout: "tree", archive: "hide", entry: true },
      // 会话界面按钮样式 — words until the strip runs out of room (see
      // HEADER_STYLES); the old responsive behaviour is the default. `hidden`
      // names the buttons turned off one by one (see HEADER_ACTION_KEYS).
      header: { style: "auto", hidden: [] },
      // 入口位置 — the sidebar footer, where the entry has always been (see
      // ENTRY_MODES). 物理效果 is on by default: a thrown ball falls, bounces
      // and settles, which is what a ball is expected to do. The ball wears the
      // folder until the user picks another face (see BALL_STYLES).
      entry: { mode: "sidebar", physics: true, style: "folder" },
      // 使用引导 — the version whose tour was last finished (see GUIDE_VERSION in
      // the client). "" means never, which is both a fresh install and a document
      // written before this key existed: the 1.2.x → 1.3.0 upgrade sees the tour
      // once, exactly like a first launch.
      guide: { seen: "" },
      // 使用引导 — the version whose tour was last finished (see GUIDE_VERSION in
      // the client). "" means never, which is both a fresh install and a document
      // written before this key existed: the 1.2.x → 1.3.0 upgrade sees the tour
      // once, exactly like a first launch.
      guide: { seen: "" },
      // 会话右键菜单 — the rows this plugin adds to DSH's own session menu.
      // `hidden` is the opt-out list (see MENU_ACTION_KEYS): a row is shown
      // unless the user turns it off, so a later build's row is visible.
      menu: { hidden: [] },
      modal: {
        sizing: "fixed",
        size: "md",
        percent: "p70",
        dim: 0,
        closeOnBackdrop: true,
      },
      // 独立窗口的渲染与几何。gpu 默认开启，显卡或驱动不支持时由 helper 回报、
      // Host 落成 false；bounds 为 null 表示"从未摆过"，客户端居中一次后记下。
      window: { gpu: true, alwaysOnTop: false, bounds: null },
    },
    // 归档 = 视觉降权, never hidden (hard constraint 3), so the default keeps
    // showing it; folding a container is a convenience, not a behaviour.
    list: {
      autoCollapse: false,
      showArchived: true,
      // 折叠子智能体 — a run that delegated ten times has ten child rows and
      // none of them is a session the user can act on (see domain/subagents.js),
      // so they fold under the parent by default. The per-parent twist still
      // opens one either way.
      collapseSubagents: true,
      // 过滤空会话 — a session that never started a turn holds nothing to read:
      // it is what a launch that closed the window before typing leaves behind.
      // Hidden by default, and the count stays visible in the status bar.
      hideBlank: true,
      // 日期格式 — 详细日期 out of the box: it is what the list always showed,
      // and "3 天前" is a reading of the same number, not a better one.
      dateFormat: "date",
      // 大小单位 — 自动转换, for the same reason.
      sizeFormat: "auto",
    },
    // 搜索索引 — the 会话内容 scope (search scope dialog) is the one field that
    // cannot be matched from the session list's own metadata: it reads every
    // conversation log, which takes seconds on a large library. The index file
    // itself has no switch: it is derived data inside the plugin's own
    // directory, and a search that answers right after a restart is the whole
    // reason it exists. The one switch left is about *when* that cost is paid.
    search: {
      // 允许空闲时自动建立 — build the index while the panel is idle, in slices,
      // instead of the first time the user types into 会话内容. On by default:
      // an index only pays off once it is there, and the build is bounded (one
      // 250 ms slice per idle tick), so leaving it off moves the whole cost onto
      // the first search.
      // The switch stays: 清除数据 / 删除缓存 still park the loop, and a user who
      // does not want logs read in the background can turn it off.
      indexIdle: true,
    },
    // AI 字段 — which model writes the fields, and which fields
    // it is asked for.
    //
    // The route is stored as three empty strings until the user picks one, and
    // empty means "whatever this profile has": a document that pinned a model
    // id would break the day that id leaves the profile, and the settings page
    // shows the resolved route next to the pickers so the choice is never a
    // mystery.
    summary: {
      provider: "",
      model: "",
      // 强度 — an adapter-owned reasoning effort id. `""` is "the model's own
      // default", which is the only value that is meaningful across adapters.
      effort: "",
      // 生成哪几项 — this is what the model is asked to *produce*, not what it is
      // shown: the conversation is always the input. `title` may be switched off
      // and still be written per row from the right-click menu; the sweep only
      // looks at the description and the tags, so switching both of
      // those off leaves 一键补齐 with nothing to do.
      fields: { title: true, description: true, tags: true },
    },
    // 快捷键 — overrides only, never the catalog: an empty map means "every
    // shortcut is where this build put it", so a later build can move a default
    // without rewriting anybody's document, and a command this build does not
    // know is dropped instead of lingering as a dead binding.
    keys: { bindings: {} },
    // 界面语言 — "auto" follows DSH (see UI_LANGS).
    ui: { lang: "auto" },
    dataDir: { current: null },
    // 独立窗口美化 — the picture under the panel in the detached window.
    //
    // On out of the box: the window has always mirrored DSH's own wallpaper, and
    // a feature that shipped and then went quiet is worse than one that is
    // plainly on. `sync` is the same statement about the *source*: mirror
    // wallpaper-engine's choice, or show only a picture the user uploaded.
    wallpaper: {
      enabled: true,
      // Sharp picture, a panel that keeps two-thirds of its body so the text
      // stays readable, and a touch of shade under it. These are the numbers the
      // three sliders revert to.
      blur: 0,
      frost: 60,
      dim: 10,
      sync: true,
      // The uploaded file's name inside `<dataDir>/wallpaper/`, and the name it
      // was uploaded under. Empty means "nothing uploaded".
      custom: "",
      customName: "",
    },
  };
}

/**
 * Merge a client patch onto the stored document, keeping only known keys.
 *
 * The merge is deliberately shallow at the top and two levels deep inside
 * `shell`; an unknown key is dropped here rather than being written to disk and
 * confusing the next version of the plugin.
 *
 * @param {any} current stored payload (may be null on first run)
 * @param {any} patch incoming partial document
 * @returns {any} merged, unnormalised
 */
export function mergeSettings(current, patch) {
  const base = current && typeof current === "object" ? current : {};
  const incoming = patch && typeof patch === "object" ? patch : {};
  /** @type {any} */
  const merged = { ...base };

  if (incoming.shell && typeof incoming.shell === "object") {
    const shell = { ...(base.shell && typeof base.shell === "object" ? base.shell : {}) };
    if (incoming.shell.open && typeof incoming.shell.open === "object") {
      shell.open = {
        ...(shell.open && typeof shell.open === "object" ? shell.open : {}),
        ...incoming.shell.open,
      };
    }
    // 侧边栏 — whose browser the left rail draws (see SIDEBAR_MODES). A
    // one-field object replaced whole, like `menu`: the client always sends
    // both halves of the choice.
    if (incoming.shell.sidebar && typeof incoming.shell.sidebar === "object") {
      // Merged, not replaced: the settings page writes only "mode", and a
      // replace would reset the user's 视图 choice every time they saved it.
      shell.sidebar = {
        ...(shell.sidebar && typeof shell.sidebar === "object" ? shell.sidebar : {}),
        ...incoming.shell.sidebar,
      };
    }
    if (incoming.shell.header && typeof incoming.shell.header === "object") {
      shell.header = {
        ...(shell.header && typeof shell.header === "object" ? shell.header : {}),
        ...incoming.shell.header,
      };
    }
    if (incoming.shell.entry && typeof incoming.shell.entry === "object") {
      shell.entry = {
        ...(shell.entry && typeof shell.entry === "object" ? shell.entry : {}),
        ...incoming.shell.entry,
      };
    }
    // 会话右键菜单 — a row list replaced whole, like the keymap: the client
    // always sends the full opt-out list, and a row-by-row merge would make a
    // row it once hid impossible to show again.
    // 使用引导 — one version string, merged like `entry`: the tour writes it on
    // its own and must not disturb a 视图 choice saved beside it.
    if (incoming.shell.guide && typeof incoming.shell.guide === "object") {
      shell.guide = {
        ...(shell.guide && typeof shell.guide === "object" ? shell.guide : {}),
        ...incoming.shell.guide,
      };
    }
    // 使用引导 — one version string, merged like `entry`: the tour writes it on
    // its own and must not disturb a 视图 choice saved beside it.
    if (incoming.shell.guide && typeof incoming.shell.guide === "object") {
      shell.guide = {
        ...(shell.guide && typeof shell.guide === "object" ? shell.guide : {}),
        ...incoming.shell.guide,
      };
    }
    if (incoming.shell.menu && typeof incoming.shell.menu === "object") {
      shell.menu = { hidden: incoming.shell.menu.hidden ?? [] };
    }
    if (incoming.shell.modal && typeof incoming.shell.modal === "object") {
      shell.modal = {
        ...(shell.modal && typeof shell.modal === "object" ? shell.modal : {}),
        ...incoming.shell.modal,
      };
    }
    if (incoming.shell.window && typeof incoming.shell.window === "object") {
      shell.window = {
        ...(shell.window && typeof shell.window === "object" ? shell.window : {}),
        ...incoming.shell.window,
      };
    }
    merged.shell = shell;
  }

  if (incoming.list && typeof incoming.list === "object") {
    merged.list = {
      ...(base.list && typeof base.list === "object" ? base.list : {}),
      ...incoming.list,
    };
  }

  if (incoming.search && typeof incoming.search === "object") {
    merged.search = {
      ...(base.search && typeof base.search === "object" ? base.search : {}),
      ...incoming.search,
    };
  }

  // 快捷键 — the override map is replaced whole, never merged key by key. The
  // client always sends every override it has, and JSON has no way to say
  // "delete this entry", so a per-key merge could unbind a shortcut but could
  // never put its default back.
  if (incoming.keys && typeof incoming.keys === "object" && incoming.keys.bindings && typeof incoming.keys.bindings === "object") {
    merged.keys = { bindings: incoming.keys.bindings };
  }

  if (incoming.summary && typeof incoming.summary === "object") {
    const summary = { ...(base.summary && typeof base.summary === "object" ? base.summary : {}) };
    if (incoming.summary.fields && typeof incoming.summary.fields === "object") {
      summary.fields = {
        ...(summary.fields && typeof summary.fields === "object" ? summary.fields : {}),
        ...incoming.summary.fields,
      };
    }
    for (const key of ["provider", "model", "effort"]) {
      if (typeof incoming.summary[key] === "string") summary[key] = incoming.summary[key];
    }
    merged.summary = summary;
  }

  // 界面语言 — one string replaced whole: it is a choice, not a sub-document,
  // and an unknown code is rejected by normalisation on the way out anyway.
  if (incoming.ui && typeof incoming.ui === "object" && typeof incoming.ui.lang === "string") {
    merged.ui = {
      ...(base.ui && typeof base.ui === "object" ? base.ui : {}),
      lang: incoming.ui.lang,
    };
  }

  if (incoming.wallpaper && typeof incoming.wallpaper === "object") {
    merged.wallpaper = {
      ...(base.wallpaper && typeof base.wallpaper === "object" ? base.wallpaper : {}),
      ...incoming.wallpaper,
    };
  }

  if (incoming.dataDir && typeof incoming.dataDir === "object") {
    merged.dataDir = {
      ...(base.dataDir && typeof base.dataDir === "object" ? base.dataDir : {}),
      ...incoming.dataDir,
    };
  }

  return merged;
}

/**
 * The entries of `value` that appear in `known`, in `known` order.
 *
 * Used for every opt-out list in the document: an unknown name is dropped (a
 * hand-edited file cannot hide a button that does not exist) and the result is
 * a fresh array, so a normalised document never shares storage with the raw
 * one it was read from.
 *
 * @param {any} value
 * @param {readonly string[]} known
 * @returns {string[]}
 */
function onlyKnownKeys(value, known) {
  if (!Array.isArray(value)) return [];
  const set = new Set(value);
  return known.filter((key) => set.has(key));
}

/**
 * Coerce a stored document into the exact shape the client may rely on.
 *
 * Out-of-range values fall back to the default instead of being echoed back and
 * confusing the UI; a value that survives this function is safe to render.
 *
 * @param {any} raw
 * @returns {any}
 */
export function normalizeSettings(raw) {
  const out = defaultSettings();
  if (!raw || typeof raw !== "object") return out;

  const shell = raw.shell && typeof raw.shell === "object" ? raw.shell : {};

  const open = shell.open && typeof shell.open === "object" ? shell.open : {};
  if (OPEN_MODES.includes(open.mode)) out.shell.open.mode = open.mode;

  const sidebar = shell.sidebar && typeof shell.sidebar === "object" ? shell.sidebar : {};
  if (SIDEBAR_MODES.includes(sidebar.mode)) out.shell.sidebar.mode = sidebar.mode;
  if (SIDEBAR_LAYOUTS.includes(sidebar.layout)) out.shell.sidebar.layout = sidebar.layout;
  if (SIDEBAR_ARCHIVE_FILTERS.includes(sidebar.archive)) out.shell.sidebar.archive = sidebar.archive;
  // 树状侧边栏入口 — whether the host's 工作区 header carries the switch button.
  if (typeof sidebar.entry === "boolean") out.shell.sidebar.entry = sidebar.entry;

  const header = shell.header && typeof shell.header === "object" ? shell.header : {};
  if (HEADER_STYLES.includes(header.style)) out.shell.header.style = header.style;
  out.shell.header.hidden = onlyKnownKeys(header.hidden, HEADER_ACTION_KEYS);

  const entry = shell.entry && typeof shell.entry === "object" ? shell.entry : {};
  if (ENTRY_MODES.includes(entry.mode)) out.shell.entry.mode = entry.mode;
  // 物理效果 — only a real boolean turns gravity off; a hand-edited string
  // falls back to the default instead of disabling the one playful control.
  if (typeof entry.physics === "boolean") out.shell.entry.physics = entry.physics;
  // 悬浮球样式 — the stems are a closed set; a hand-edited value falls back to
  // the folder rather than asking the route for an image that does not exist.
  if (BALL_STYLES.includes(entry.style)) out.shell.entry.style = entry.style;

  // 使用引导 — a version string, never shown: it is only compared, and only a
  // sane-sized one is kept so a hand-edited file cannot grow the document.
  const guide = shell.guide && typeof shell.guide === "object" ? shell.guide : {};
  if (typeof guide.seen === "string") out.shell.guide.seen = guide.seen.trim().slice(0, 24);

  const menu = shell.menu && typeof shell.menu === "object" ? shell.menu : {};
  out.shell.menu.hidden = onlyKnownKeys(menu.hidden, MENU_ACTION_KEYS);

  const modal = shell.modal && typeof shell.modal === "object" ? shell.modal : {};
  if (MODAL_SIZING.includes(modal.sizing)) out.shell.modal.sizing = modal.sizing;
  // The legacy preset names (sm/md/lg/full) still arrive from a settings file
  // written by an earlier build; fold them into the new fixed/percent split
  // instead of discarding the user's choice.
  if (MODAL_FIXED_SIZES.includes(modal.size)) out.shell.modal.size = modal.size;
  else if (modal.size === "full") {
    out.shell.modal.sizing = "percent";
    out.shell.modal.percent = "p100";
  }
  if (MODAL_PERCENT_SIZES.includes(modal.percent)) out.shell.modal.percent = modal.percent;
  if (Number.isFinite(modal.dim)) out.shell.modal.dim = Math.min(MAX_DIM, Math.max(0, modal.dim));
  if (typeof modal.closeOnBackdrop === "boolean") out.shell.modal.closeOnBackdrop = modal.closeOnBackdrop;

  const windowOptions = shell.window && typeof shell.window === "object" ? shell.window : {};
  if (typeof windowOptions.gpu === "boolean") out.shell.window.gpu = windowOptions.gpu;
  if (typeof windowOptions.alwaysOnTop === "boolean") out.shell.window.alwaysOnTop = windowOptions.alwaysOnTop;
  // An earlier document stores bounds on `modal.bounds`; fold them in so a user
  // keeps the position of their window.
  out.shell.window.bounds = normalizeBounds(windowOptions.bounds) ?? normalizeBounds(modal.bounds);

  const list = raw.list && typeof raw.list === "object" ? raw.list : {};
  if (typeof list.autoCollapse === "boolean") out.list.autoCollapse = list.autoCollapse;
  if (typeof list.showArchived === "boolean") out.list.showArchived = list.showArchived;
  if (typeof list.hideBlank === "boolean") out.list.hideBlank = list.hideBlank;
  if (DATE_FORMATS.includes(list.dateFormat)) out.list.dateFormat = list.dateFormat;
  if (SIZE_FORMATS.includes(list.sizeFormat)) out.list.sizeFormat = list.sizeFormat;
  // A document written by an earlier build stores the mode word instead of the
  // switch; fold it in *before* the switch itself so nobody's 展开 choice is
  // silently reset to folded, and a document carrying both prefers the switch.
  if (SUBAGENT_MODES.includes(list.subagents)) out.list.collapseSubagents = list.subagents !== "expanded";
  if (typeof list.collapseSubagents === "boolean") out.list.collapseSubagents = list.collapseSubagents;

  // 快捷键 — see domain/keymap.js: only known commands, only keys the panel can
  // actually see, and an override that repeats the shipped chord is dropped.
  const keys = raw.keys && typeof raw.keys === "object" ? raw.keys : {};
  out.keys.bindings = normalizeKeyBindings(keys.bindings);

  const search = raw.search && typeof raw.search === "object" ? raw.search : {};
  // `search.indexCache` is not part of the document. An earlier build's document
  // still carries it, so it is dropped here like any other unknown key — the cache
  // it named is always on.
  if (typeof search.indexIdle === "boolean") out.search.indexIdle = search.indexIdle;

  // AI 字段. The route ids are opaque strings owned by the llm
  // service, so they are bounded but not enumerated here: `""` means "let the
  // host pick", and anything longer than the bound is a corrupted document,
  // not a model name.
  const summary = raw.summary && typeof raw.summary === "object" ? raw.summary : {};
  for (const key of ["provider", "model", "effort"]) {
    const value = summary[key];
    if (typeof value === "string" && value.length <= 200) out.summary[key] = value.trim();
  }
  // `fields` says what the model is asked to *produce*; a document written with
  // the older `include` key still maps over — `include.note` was about the
  // note, and the note is the user's own description, so it becomes
  // `fields.description` — and the obsolete key is dropped on the next write.
  const legacy = summary.include && typeof summary.include === "object" ? summary.include : null;
  const fields = summary.fields && typeof summary.fields === "object"
    ? summary.fields
    : legacy && { title: legacy.title, description: legacy.note, tags: legacy.tags };
  if (fields) {
    for (const key of ["title", "description", "tags"]) {
      if (typeof fields[key] === "boolean") out.summary.fields[key] = fields[key];
    }
  }

  // 独立窗口美化. A document written before this group existed has no such key:
  // the defaults above are exactly what those builds did — mirror the wallpaper,
  // the panel as solid as it always was — so an absent group changes nothing.
  const wallpaper = raw.wallpaper && typeof raw.wallpaper === "object" ? raw.wallpaper : {};
  if (typeof wallpaper.enabled === "boolean") out.wallpaper.enabled = wallpaper.enabled;
  if (typeof wallpaper.sync === "boolean") out.wallpaper.sync = wallpaper.sync;
  for (const key of ["blur", "frost", "dim"]) {
    if (Number.isFinite(wallpaper[key])) {
      out.wallpaper[key] = Math.min(MAX_WALLPAPER_PERCENT, Math.max(0, Math.round(wallpaper[key])));
    }
  }
  // The name is written by the host, never by the client, so the pair is taken
  // or dropped together: a name with no file would point the window at a 404.
  if (typeof wallpaper.custom === "string" && CUSTOM_FILE.test(wallpaper.custom)) {
    out.wallpaper.custom = wallpaper.custom;
    out.wallpaper.customName =
      typeof wallpaper.customName === "string" && wallpaper.customName !== ""
        ? wallpaper.customName.slice(0, 120)
        : wallpaper.custom;
  }

  // 界面语言 — the enum is the dictionary list plus "auto"; a code this build
  // cannot draw falls back to following DSH rather than to a blank window.
  const ui = raw.ui && typeof raw.ui === "object" ? raw.ui : {};
  if (UI_LANGS.includes(ui.lang)) out.ui.lang = ui.lang;

  const dataDir = raw.dataDir && typeof raw.dataDir === "object" ? raw.dataDir : {};
  // `dataDir.current` decides where the sidecars and the trash live, so it is
  // the one string in this document that can move a recursive delete onto an
  // arbitrary path. It is validated with the same rule the migration target
  // uses; anything else is dropped rather than echoed back to the client.
  if (typeof dataDir.current === "string" && isUsableDataDir(dataDir.current)) {
    out.dataDir.current = dataDir.current.trim();
  }

  return out;
}

/**
 * A remembered window rectangle, or null when the record is unusable.
 *
 * Only the four numbers are kept: a stray key in the stored payload must never
 * reach the DOM as an inline style.
 *
 * @param {any} value
 * @returns {{ left: number, top: number, width: number, height: number } | null}
 */
export function normalizeBounds(value) {
  if (!value || typeof value !== "object") return null;
  const numbers = ["left", "top", "width", "height"].map((key) => Number(value[key]));
  if (!numbers.every((number) => Number.isFinite(number))) return null;
  const [left, top, width, height] = numbers;
  if (width < 240 || height < 180) return null;
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/**
 * CSS size for a modal, honouring the fixed/percent split.
 *
 * A fixed size is clamped to the viewport with `min()`, so choosing 1280px on a
 * 900px-wide browser shrinks the panel instead of pushing its edges off-screen.
 * A percentage is taken from the viewport directly, which is what "跟随窗口"
 * means to the user.
 *
 * @param {{ sizing?: string, size?: string, percent?: string } | null | undefined} modal
 * @returns {{ width: string, height: string }}
 */
export function modalSizeOf(modal) {
  const sizing = modal?.sizing === "percent" ? "percent" : "fixed";
  if (sizing === "percent") {
    const share = PERCENT_SHARES[modal?.percent] ?? PERCENT_SHARES.p70;
    return { width: `${share}vw`, height: `${share}vh` };
  }
  const preset = FIXED_SIZES[modal?.size] ?? FIXED_SIZES.md;
  return {
    width: `min(${preset.width}px, 94vw)`,
    height: `min(${preset.height}px, 90vh)`,
  };
}

/** Fixed presets, in CSS pixels. */
const FIXED_SIZES = Object.freeze({
  sm: { width: 860, height: 560 },
  md: { width: 1100, height: 720 },
  lg: { width: 1320, height: 820 },
  xl: { width: 1600, height: 960 },
});

/** Percentage presets, as whole viewport shares. */
const PERCENT_SHARES = Object.freeze({ p50: 50, p70: 70, p85: 85, p100: 100 });