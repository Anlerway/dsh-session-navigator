/**
 * dsh-session-navigator — settings document shape: one place that knows every stored setting, so the
 * sidecar default, the HTTP coercion and the settings page cannot drift apart. Normalisation is
 * total: whatever is on disk, the host hands the client a complete, type-correct object.
 */

import { LANGS } from "../lang.js";
import { normalizeKeyBindings } from "./keymap.js";
import { isUsableDataDir } from "../paths.js";

/**
 * The smallest card a drag may leave behind. Below this the two panes have nothing left to show. The
 * client clamps to the same pair — it has to know the floor while the pointer is still down — while this
 * copy decides what a stored rectangle is allowed to be.
 */
export const MODAL_FREE_MIN = Object.freeze({ width: 560, height: 360 });

/**
 * The two rules a stored rectangle can be read under, and the whole of the size vocabulary: `fixed` keeps
 * the pixel width and height the user dragged, `percent` keeps the share of the window it covered. The
 * position is a share of the window either way, so the card travels with a window that grows instead of
 * staying on a pixel column that no longer means anything. There are no preset sizes to name.
 */
export const MODAL_SIZING = Object.freeze(["fixed", "percent"]);

/** Upper bound for the scrim, so a wallpaper never goes black. */
export const MAX_DIM = 0.8;

/**
 * The ceiling blur, frost and wallpaper-dim share: percentages, where 100 always means "as far as that
 * surface goes" — a 40 px blur, an opaque panel, an unreadable picture.
 */
export const MAX_WALLPAPER_PERCENT = 100;

/** The frame-rate ceiling a user can choose for moving wallpapers: whole frames per second, from 5 through 60, 20 by default. */
export const MIN_WALLPAPER_FPS = 5;
export const MAX_WALLPAPER_FPS = 60;
export const DEFAULT_WALLPAPER_FPS = 20;

/** Clamp a chosen frame ceiling to whole frames in 5–60; missing or non-numeric values mean the default. */
export function normalizeWallpaperFps(value) {
  if (!Number.isFinite(value)) return DEFAULT_WALLPAPER_FPS;
  return Math.min(MAX_WALLPAPER_FPS, Math.max(MIN_WALLPAPER_FPS, Math.round(value)));
}

/**
 * The one shape a stored custom-wallpaper name may take: the host always writes `wallpaper.<ext>`,
 * so this is a re-read check, and anything else is dropped rather than joined onto a path.
 */
export const CUSTOM_FILE = /^wallpaper\.[a-z0-9]{2,5}$/;

/**
 * Where the detached window takes its wallpaper from: `engine` follows the Wallpaper Engine application installed
 * on this machine (or one of its wallpapers picked in the selection bar), `custom` uses the picture uploaded here.
 */
const WALLPAPER_MODES = Object.freeze(["engine", "custom"]);

/**
 * An engine wallpaper is named by the host as `we-` plus sixteen hex digits of its project path; a stored id is
 * re-read through this rule and anything else is dropped.
 */
const ENGINE_WALLPAPER_ID = /^we-[0-9a-f]{16}$/;

/**
 * Where the explorer opens when it is launched from DSH's sidebar: `panel` the in-page overlay, no extra
 * process; `detached` the Electron window, which needs the Electron component; `docked` a tab in DSH's
 * right sidebar, falling back to `panel` on a host without one. `panel` is default because it cannot fail.
 */
export const OPEN_MODES = Object.freeze(["panel", "detached", "docked"]);

/**
 * Whose workspace browser DSH's left sidebar draws: `native` is DSH's own list, the one every other plugin
 * expects; `tree` is this plugin's tree (folders, workspaces and sessions, one click away). `native` is
 * default — the sidebar is the host's chrome, not ours.
 */
export const SIDEBAR_MODES = Object.freeze(["native", "tree"]);

/**
 * What the tree's view menu can change (the header the tree replaces): `layout` is the session tree (this
 * plugin's folders, workspaces and sessions) or one flat single list; `archive` is hide-archived /
 * show-all / show-archived, the host's three states for the archived tail. Persisted beside "mode": how
 * this rail draws, not what the library holds.
 */
export const SIDEBAR_LAYOUTS = Object.freeze(["tree", "list"]);
export const SIDEBAR_ARCHIVE_FILTERS = Object.freeze(["hide", "all", "only"]);
/** Ordering offered beside layout/archive: default activity, name, creation time, or the manual drag order. */
export const SIDEBAR_SORTS = Object.freeze(["default", "name", "created", "custom"]);

/**
 * Expanded rows in the tree sidebar. The list is a snapshot of the branches the user left open, kept on
 * the host so it follows them to another window or a fresh port (localStorage is partitioned per origin).
 * Bounds stop a corrupt or hand-edited document from turning every render into unbounded work.
 */
export const SIDEBAR_EXPANDED_MAX = 256;
export const SIDEBAR_EXPANDED_ID_MAX = 200;

/** Keep the first valid, distinct row ids in their original order; anything malformed is dropped. */
export function normalizeSidebarExpanded(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > SIDEBAR_EXPANDED_ID_MAX) continue;
    const id = raw.trim();
    if (id !== raw || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= SIDEBAR_EXPANDED_MAX) break;
  }
  return out;
}

/**
 * How the five buttons in DSH's conversation header are labelled: `auto` is icon + word while the
 * header is wide enough, `icon` alone at every width, `off` leaves DSH its own actions. Every style
 * but off keeps the label as `title`/`aria-label`, so a glyph is never the only name a screen reader
 * or tooltip can give the button; one button is dropped through `hidden` (HEADER_ACTION_KEYS).
 */
export const HEADER_STYLES = Object.freeze(["auto", "icon", "off"]);

/**
 * The buttons the conversation strip may draw, in draw order. `shell.header.hidden` lists these keys
 * as an opt-out, so a later build's sixth button is not born invisible in an old document.
 */
export const HEADER_ACTION_KEYS = Object.freeze(["archive", "favorite", "todo", "reveal", "delete"]);

/**
 * Where the launcher lives: `sidebar` DSH's sidebar footer, the entry every build has had; `ball` a round
 * button on the right edge, draggable and throwable, staying on top while the panel is open; `both` both
 * shapes at once; `off` no entry, the panel still reachable through the open-panel key or DSH's settings.
 * `sidebar` is default: a document written before this key existed must not sprout a button.
 */
export const ENTRY_MODES = Object.freeze(["sidebar", "ball", "both", "off"]);

/**
 * What the floating ball is made of — also the file stems under assets/ball, so an unknown value can
 * only fall back to folder: folder (the shipped blue folder), deepseek (blue-haired maid), chatgpt
 * (white-haired dragon girl), claude (orange-haired maid with a sunflower), grok (blonde devil with
 * an axe).
 */
export const BALL_STYLES = Object.freeze(["folder", "deepseek", "chatgpt", "claude", "grok"]);

/**
 * The rows this plugin adds to DSH's own session menu. `shell.menu.hidden` names the ones turned off,
 * again as an opt-out; the host draws the rest of the menu.
 */
export const MENU_ACTION_KEYS = Object.freeze(["reveal", "delete"]);

/**
 * What the strip above the conversation lists: `recent` the sessions last used, most recently used first;
 * `opened` the sessions this window opened, left to right in the order they were opened, each with its own
 * close button. `recent` is default — a document written before this key existed keeps the row it has drawn.
 */
export const STRIP_MODES = Object.freeze(["recent", "opened"]);

/** How many tabs `recent` may draw: enough to switch without scrolling, few enough to stay one row. */
export const STRIP_LIMIT_MIN = 3;
export const STRIP_LIMIT_MAX = 20;
export const STRIP_LIMIT_DEFAULT = 12;

/**
 * How a row spells its timestamp: `date` is the absolute date (`10-18 06:55`), `relative` the distance
 * (`3 days ago`). Comparing two rows wants a date; "the one I was in earlier" wants the distance.
 */
export const DATE_FORMATS = Object.freeze(["date", "relative"]);

/**
 * How a row spells a size: `auto` picks the largest unit that keeps the number readable (B / KB / MB / GB),
 * `kb` is a fixed KB so a column can be compared by eye.
 */
export const SIZE_FORMATS = Object.freeze(["auto", "kb"]);

/**
 * The legacy collapse-subagents choice, kept only to migrate a stored document: the setting is a switch now
 * (`list.collapseSubagents`), and `expanded` maps to `false`.
 */
export const SUBAGENT_MODES = Object.freeze(["collapsed", "expanded"]);

/**
 * Which language the panel itself is written in: "auto" follows DSH (docs/i18n.md), a code overrides it for
 * this plugin only — DSH's list lacks Korean and Traditional Chinese, and no host switch reaches those. The
 * codes come from src/lang.js rather than being enumerated here.
 */
export const UI_LANGS = Object.freeze(["auto", ...LANGS]);

/** @returns {any} A fresh settings document, every field at its shipped default. */
export function defaultSettings() {
  return {
    shell: {
      // Default open mode — the floating panel out of the box (see OPEN_MODES).
      open: { mode: "panel" },
      // Sidebar — native until the user asks for the tree (see SIDEBAR_MODES); "layout"/"archive" are what
      // the tree's view menu was last set to: the session tree and hide-archived.
      // `expanded` is the row ids last left unfolded; a missing list means no record yet (only the root).
      sidebar: { mode: "native", layout: "tree", archive: "hide", sort: "default", entry: true, expanded: [] },
      // Session header button style — words until the strip runs out of room (HEADER_STYLES); `hidden` names
      // the buttons turned off one by one (HEADER_ACTION_KEYS).
      header: { style: "auto", hidden: [] },
      // Entry position — the sidebar footer, where the entry has always been (see ENTRY_MODES); physics on:
      // a thrown ball falls, bounces and settles. The ball wears the folder (BALL_STYLES).
      entry: { mode: "sidebar", physics: true, style: "folder" },
      // Tour — the version whose tour was last finished (see GUIDE_VERSION in the client). "" means never,
      // which covers a fresh install and a document written before this key existed.
      guide: { seen: "" },
      // Session context menu — `hidden` is the opt-out list (see MENU_ACTION_KEYS).
      menu: { hidden: [] },
      // Recent-session strip — a row of sessions above the conversation, the way a browser lines up its tabs.
      // Off out of the box: it is a second way to switch sessions, and a header that grows a row is not what
      // every user wants first. `mode` picks what the row lists (see STRIP_MODES) and `limit` how many of the
      // most recent sessions `recent` draws.
      strip: { enabled: false, mode: "opened", limit: STRIP_LIMIT_DEFAULT },
      modal: {
        dim: 0,
        closeOnBackdrop: true,
        // How a stored rectangle is read (see MODAL_SIZING). Fixed is the default: it is what the card looks
        // like before anything is dragged.
        sizing: "fixed",
        // The rectangle the user last dragged the panel to, or null for the default box. A double-click on
        // the titlebar or a handle clears it; the mode above says what its width and height mean.
        free: null,
      },
      // Detached window rendering and geometry: gpu is on, and the helper reports back when the graphics
      // stack cannot do it, so the host settles on false. bounds null means never placed; the client centres
      // once and records that.
      window: { gpu: true, alwaysOnTop: false, bounds: null },
    },
    // Archived means dimmed, never hidden (hard constraint 3), so the default keeps showing it.
    list: {
      autoCollapse: false,
      showArchived: true,
      // Collapse subagents — a run that delegated ten times has ten child rows and none of them is a session
      // the user can act on (see domain/subagents.js). The per-parent twist still opens one.
      collapseSubagents: true,
      // Hide blank sessions — a session that never started a turn holds nothing to read; the count stays
      // visible in the status bar.
      hideBlank: true,
      // Date format — the absolute date out of the box.
      dateFormat: "date",
      // Size unit — automatic, for the same reason.
      sizeFormat: "auto",
    },
    // Search index — the session-content scope reads every conversation log, which takes seconds on a large
    // library. The index file itself has no switch (derived data); the one switch is *when* it is paid.
    search: {
      // Idle index build — build the index while the panel is idle (one 250 ms slice per tick) instead of on
      // the first session-content search. The switch stays for users who want no background read.
      indexIdle: true,
    },
    // AI fields — which model writes the fields, and which fields. Empty strings mean "whatever this profile
    // has": a pinned model id would break the day it leaves the profile.
    summary: {
      provider: "",
      model: "",
      // Effort — an adapter-owned reasoning effort id; `""` is "the model's own default".
      effort: "",
      // Which fields to generate — what the model is asked to *produce*; the conversation is always the input.
      // The sweep only looks at description and tags, so switching both off leaves the fill-all sweep idle.
      fields: { title: true, description: true, tags: true },
    },
    // Key shortcuts — overrides only, never the catalog: an empty map means "as this build shipped it".
    keys: { bindings: {} },
    // UI language — "auto" follows DSH (see UI_LANGS).
    ui: { lang: "auto" },
    dataDir: { current: null },
    // Detached window wallpaper — the picture under the panel in the detached window. Off out of the box; once on,
    // it follows the Wallpaper Engine application on this machine; `engineId` pins one of its wallpapers, `custom` is an upload.
    wallpaper: {
      enabled: false,
      // The three sliders: the image itself is sharp, the panel leaves a little frosted glass, and nothing darkens it.
      blur: 0,
      frost: 40,
      dim: 0,
      // Moving wallpapers (video clips and live WebWallGL scenes) share this ceiling in frames per second.
      fps: DEFAULT_WALLPAPER_FPS,
      // "engine" follows Wallpaper Engine; "custom" shows the uploaded file below.
      mode: "engine",
      // Empty follows whatever Wallpaper Engine currently uses; otherwise one of its installed wallpapers.
      engineId: "",
      // One opt-in for the whole Wallpaper Engine source, off by default. On, it draws the engine wallpaper in
      // the window (and renders web/scene projects live once WebWallGL is installed); off, the list is hidden
      // and the window stays plain unless a custom upload is chosen. It never downloads the runtime by itself.
      engineEnabled: false,
      // Keep the detached window's renderer preloaded (and its warmed window around after closing) only while an
      // applied wallpaper exists. Off or without a picture, the helper starts on demand and exits on close.
      startupEnhance: true,
      // Moving wallpapers pause while the machine runs on battery and resume when it is plugged in.
      pauseOnBattery: true,
      // The uploaded file's name inside `<dataDir>/wallpaper/`, and the name it was uploaded under.
      custom: "",
      customName: "",
    },
  };
}

/**
 * Merge a client patch onto the stored document, keeping only known keys: shallow at the top, two
 * levels deep inside `shell`, so an unknown key is dropped rather than written to disk.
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
    if (incoming.shell.sidebar && typeof incoming.shell.sidebar === "object") {
      // Sidebar — merged, not replaced: the settings page writes only "mode", and a replace would reset the
      // user's view choice on every save. `expanded` is the one snapshot field: a newer list replaces the
      // whole older list, while a write about mode/layout leaves it untouched.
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
    // Tour — one version string, merged like `entry`: the tour writes it on its own.
    if (incoming.shell.guide && typeof incoming.shell.guide === "object") {
      shell.guide = {
        ...(shell.guide && typeof shell.guide === "object" ? shell.guide : {}),
        ...incoming.shell.guide,
      };
    }
    // Session context menu — a row list replaced whole: the client always sends the full opt-out list.
    if (incoming.shell.menu && typeof incoming.shell.menu === "object") {
      shell.menu = { hidden: incoming.shell.menu.hidden ?? [] };
    }
    // Recent-session strip — merged like the other switches, so the settings page may send the switch alone.
    if (incoming.shell.strip && typeof incoming.shell.strip === "object") {
      shell.strip = {
        ...(shell.strip && typeof shell.strip === "object" ? shell.strip : {}),
        ...incoming.shell.strip,
      };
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

  // Key shortcuts — the override map is replaced whole: JSON cannot say "delete this entry", so a per-key
  // merge could unbind a shortcut but never put its default back.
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

  // UI language — one string replaced whole; an unknown code is rejected on the way out anyway.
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
 * @param {any} value
 * @param {readonly string[]} known
 * @returns {string[]} the `known` entries
 * present in `value`, in `known` order: every opt-out list, where a hand-edited name is dropped.
 */
function onlyKnownKeys(value, known) {
  if (!Array.isArray(value)) return [];
  const set = new Set(value);
  return known.filter((key) => set.has(key));
}

/**
 * Coerce a stored document into the exact shape the client may rely on: an out-of-range value falls
 * back to the default, so anything that survives is safe to render.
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
  if (SIDEBAR_SORTS.includes(sidebar.sort)) out.shell.sidebar.sort = sidebar.sort;
  // Tree sidebar entry — whether the host's workspace header carries the switch button.
  if (typeof sidebar.entry === "boolean") out.shell.sidebar.entry = sidebar.entry;
  out.shell.sidebar.expanded = normalizeSidebarExpanded(sidebar.expanded);

  const header = shell.header && typeof shell.header === "object" ? shell.header : {};
  if (HEADER_STYLES.includes(header.style)) out.shell.header.style = header.style;
  out.shell.header.hidden = onlyKnownKeys(header.hidden, HEADER_ACTION_KEYS);

  const entry = shell.entry && typeof shell.entry === "object" ? shell.entry : {};
  if (ENTRY_MODES.includes(entry.mode)) out.shell.entry.mode = entry.mode;
  // Physics — only a real boolean turns gravity off; a hand-edited string falls back to the default instead of
  // disabling the one playful control.
  if (typeof entry.physics === "boolean") out.shell.entry.physics = entry.physics;
  // Ball style — the stems are a closed set; a hand-edited value falls back to the folder rather than asking
  // the route for an image that does not exist.
  if (BALL_STYLES.includes(entry.style)) out.shell.entry.style = entry.style;

  // Tour — a version string, never shown; only a sane-sized one is kept.
  const guide = shell.guide && typeof shell.guide === "object" ? shell.guide : {};
  if (typeof guide.seen === "string") out.shell.guide.seen = guide.seen.trim().slice(0, 24);

  const menu = shell.menu && typeof shell.menu === "object" ? shell.menu : {};
  out.shell.menu.hidden = onlyKnownKeys(menu.hidden, MENU_ACTION_KEYS);

  const strip = shell.strip && typeof shell.strip === "object" ? shell.strip : {};
  // Only a real boolean turns the strip on; a hand-edited string leaves it off rather than drawing a row the
  // user never asked for.
  if (typeof strip.enabled === "boolean") out.shell.strip.enabled = strip.enabled;
  // The mode is a closed set, and the limit is clamped rather than trusted: a stored 200 would still draw a
  // row, but a row nobody can read. A hand-edited mode falls back to the shape this document already had.
  if (STRIP_MODES.includes(strip.mode)) out.shell.strip.mode = strip.mode;
  if (Number.isFinite(strip.limit)) {
    out.shell.strip.limit = Math.min(STRIP_LIMIT_MAX, Math.max(STRIP_LIMIT_MIN, Math.round(strip.limit)));
  }

  const modal = shell.modal && typeof shell.modal === "object" ? shell.modal : {};
  // A document written by a build with presets still carries `size` and `percent` on disk. Neither is read —
  // they named four boxes no surface can pick any more — but `sizing` is: it is the rule the card is drawn
  // under, and it survived the presets that used to sit beside it.
  if (Number.isFinite(modal.dim)) out.shell.modal.dim = Math.min(MAX_DIM, Math.max(0, modal.dim));
  if (typeof modal.closeOnBackdrop === "boolean") out.shell.modal.closeOnBackdrop = modal.closeOnBackdrop;
  if (MODAL_SIZING.includes(modal.sizing)) out.shell.modal.sizing = modal.sizing;
  // The dragged rectangle, validated like the window bounds: a rule and four usable numbers, or nothing.
  out.shell.modal.free = normalizeFreeRect(modal.free);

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
  // An earlier document stores the mode word instead of the switch: folded in *before* the switch so nobody's
  // expand choice is reset to folded; a document carrying both prefers the switch.
  if (SUBAGENT_MODES.includes(list.subagents)) out.list.collapseSubagents = list.subagents !== "expanded";
  if (typeof list.collapseSubagents === "boolean") out.list.collapseSubagents = list.collapseSubagents;

  // Key shortcuts — see domain/keymap.js: only known commands, only keys the panel can actually see, and an
  // override that repeats the shipped chord is dropped.
  const keys = raw.keys && typeof raw.keys === "object" ? raw.keys : {};
  out.keys.bindings = normalizeKeyBindings(keys.bindings);

  const search = raw.search && typeof raw.search === "object" ? raw.search : {};
  // `search.indexCache` is not part of the document: dropped like any other unknown key, its cache is
  // always on.
  if (typeof search.indexIdle === "boolean") out.search.indexIdle = search.indexIdle;

  // AI fields — the route ids are opaque strings owned by the llm service: bounded, not enumerated; `""` means
  // "let the host pick".
  const summary = raw.summary && typeof raw.summary === "object" ? raw.summary : {};
  for (const key of ["provider", "model", "effort"]) {
    const value = summary[key];
    if (typeof value === "string" && value.length <= 200) out.summary[key] = value.trim();
  }
  // `fields` says what the model produces; the older `include` key maps over (`include.note` becomes
  // `fields.description`) and is dropped on the next write.
  const legacy = summary.include && typeof summary.include === "object" ? summary.include : null;
  const fields = summary.fields && typeof summary.fields === "object"
    ? summary.fields
    : legacy && { title: legacy.title, description: legacy.note, tags: legacy.tags };
  if (fields) {
    for (const key of ["title", "description", "tags"]) {
      if (typeof fields[key] === "boolean") out.summary.fields[key] = fields[key];
    }
  }

  // Detached window wallpaper — an absent group changes nothing. `engineEnabled` opts in to Wallpaper Engine;
  // the optional live runtime is installed separately and never implied by it.
  const wallpaper = raw.wallpaper && typeof raw.wallpaper === "object" ? raw.wallpaper : {};
  if (typeof wallpaper.enabled === "boolean") out.wallpaper.enabled = wallpaper.enabled;
  if (typeof wallpaper.engineEnabled === "boolean") out.wallpaper.engineEnabled = wallpaper.engineEnabled;
  if (typeof wallpaper.startupEnhance === "boolean") out.wallpaper.startupEnhance = wallpaper.startupEnhance;
  if (typeof wallpaper.pauseOnBattery === "boolean") out.wallpaper.pauseOnBattery = wallpaper.pauseOnBattery;
  for (const key of ["blur", "frost", "dim"]) {
    if (Number.isFinite(wallpaper[key])) {
      out.wallpaper[key] = Math.min(MAX_WALLPAPER_PERCENT, Math.max(0, Math.round(wallpaper[key])));
    }
  }
  if (Number.isFinite(wallpaper.fps)) {
    out.wallpaper.fps = normalizeWallpaperFps(wallpaper.fps);
  }
  // The name is written by the host, so the pair is taken or dropped together: a name with no file
  // would point the window at a 404.
  if (typeof wallpaper.custom === "string" && CUSTOM_FILE.test(wallpaper.custom)) {
    out.wallpaper.custom = wallpaper.custom;
    out.wallpaper.customName =
      typeof wallpaper.customName === "string" && wallpaper.customName !== ""
        ? wallpaper.customName.slice(0, 120)
        : wallpaper.custom;
  }
  // An uploaded file with no explicit mode is a custom choice; everything else follows Wallpaper Engine.
  if (WALLPAPER_MODES.includes(wallpaper.mode)) {
    out.wallpaper.mode = wallpaper.mode;
  } else if (out.wallpaper.custom !== "") {
    out.wallpaper.mode = "custom";
  }
  if (typeof wallpaper.engineId === "string" && ENGINE_WALLPAPER_ID.test(wallpaper.engineId)) {
    out.wallpaper.engineId = wallpaper.engineId;
  }

  // UI language — a code this build cannot draw falls back to following DSH, not to a blank window.
  const ui = raw.ui && typeof raw.ui === "object" ? raw.ui : {};
  if (UI_LANGS.includes(ui.lang)) out.ui.lang = ui.lang;

  const dataDir = raw.dataDir && typeof raw.dataDir === "object" ? raw.dataDir : {};
  // `dataDir.current` decides where the sidecars and the trash live — the one string that can move a
  // recursive delete onto an arbitrary path; validated as a migration target, else dropped.
  if (typeof dataDir.current === "string" && isUsableDataDir(dataDir.current)) {
    out.dataDir.current = dataDir.current.trim();
  }

  return out;
}

/**
 * A remembered window rectangle, or null when the record is unusable. Only the four numbers are kept:
 * a stray key must never reach the DOM as an inline style.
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

/** A share of the window, kept to four places: 0.1234 of 1400 px is 172.76 px, and the digits past that
 * are noise the client would round away anyway. */
const toShare = (value) => Math.round(value * 1e4) / 1e4;

/**
 * The rectangle a drag left behind, or null when there is nothing usable to restore. Deliberately not
 * `normalizeBounds`: a panel has two panes to show, so its floor is larger than a window's. A rectangle
 * the screen has since shrunk under is left as it is — the client knows the viewport and clamps there.
 *
 * The shape says how to read itself: `left` and `top` are always shares of the window, so the card moves
 * with the window; `width` and `height` are pixels under `fixed` and shares under `percent`. A rectangle
 * with no unit predates that rule, and guessing what its four numbers meant would put the card somewhere
 * the user never dragged it — so it is dropped and the card opens at the default box.
 *
 * @param {any} value
 * @returns {{ unit: "fixed" | "percent", left: number, top: number, width: number, height: number } | null}
 */
export function normalizeFreeRect(value) {
  if (!value || typeof value !== "object") return null;
  if (!MODAL_SIZING.includes(value.unit)) return null;
  const numbers = ["left", "top", "width", "height"].map((key) => Number(value[key]));
  if (!numbers.every((number) => Number.isFinite(number))) return null;
  const [left, top, width, height] = numbers;
  // A share outside 0..1 is not a place on this screen; the client would only have to clamp it back in.
  if (left < 0 || left > 1 || top < 0 || top > 1) return null;
  if (value.unit === "percent") {
    if (!(width > 0) || width > 1 || !(height > 0) || height > 1) return null;
    return { unit: "percent", left: toShare(left), top: toShare(top), width: toShare(width), height: toShare(height) };
  }
  if (width < MODAL_FREE_MIN.width || height < MODAL_FREE_MIN.height) return null;
  return { unit: "fixed", left: toShare(left), top: toShare(top), width: Math.round(width), height: Math.round(height) };
}
