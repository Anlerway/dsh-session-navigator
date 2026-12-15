/**
 * The settings page's render harness: a stateful React stand-in, the settings
 * document the host would answer with, and renderSettings(), which renders the
 * page against that document and hands back the tree plus the calls it made.
 */
import { loadClientBundle, recordingFetch } from "./client-bundle.mjs";

export const EXPOSE = ["SettingsSection", "settingsStore"];

/** Shallow dependency comparison; functions are never news. */
function sameDeps(previous, next) {
  if (previous.length !== next.length) return false;
  return previous.every((value, index) => Object.is(value, next[index]) || (typeof value === "function" && typeof next[index] === "function"));
}

/** A React stand-in with working state: hook storage is keyed by the component's
 * position in the tree, not by a global call counter, so a child that mounts on a
 * later pass cannot inherit its parent's slots. */
export function makeReact() {
  const scopes = new Map();
  const effectDeps = new Map();
  let cursor = 0;
  let cells = [];
  let pending = [];
  let dirty = false;

  const hook = (index, create) => {
    if (!(index in cells)) cells[index] = create();
    return cells[index];
  };
  const readIndex = () => cursor++;

  const React = {
    Component: class {
      constructor(props) {
        this.props = props;
        this.state = {};
      }
      setState(patch) {
        this.state = { ...this.state, ...(typeof patch === "function" ? patch(this.state) : patch) };
        dirty = true;
      }
    },
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => {
      const merged = { ...(props ?? {}) };
      if (children.length === 1) merged.children = children[0];
      else if (children.length > 1) merged.children = children;
      return { type, props: merged, children };
    },
    createPortal: (node) => node,
    memo: (type) => type,
    useRef: (initial) => hook(readIndex(), () => ({ current: initial })),
    useState: (initial) => {
      const cell = hook(readIndex(), () => ({ value: typeof initial === "function" ? initial() : initial }));
      const set = (next) => {
        const value = typeof next === "function" ? next(cell.value) : next;
        if (Object.is(value, cell.value)) return;
        cell.value = value;
        dirty = true;
      };
      return [cell.value, set];
    },
    useEffect: (effect, deps) => {
      const key = cells.scope + ":" + readIndex();
// Dependencies are compared the way React does, except that two functions always
// count as equal: this stand-in keeps a callback's first identity, so a `[load]`
// list would re-run on every paint. An omitted list means `[]`.
      const list = Array.isArray(deps) ? deps : [];
      const previous = effectDeps.get(key);
      if (previous && sameDeps(previous, list)) return;
      effectDeps.set(key, list);
      pending.push(effect);
    },
    useLayoutEffect: (effect) => React.useEffect(effect),
    useMemo: (compute) => compute(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };

  /** Render one pass, running each first-time effect. */
  async function settle(renderRoot) {
    for (let pass = 0; pass < 25; pass += 1) {
      pending = [];
      dirty = false;
      const tree = renderRoot();
      for (const effect of pending) {
        try {
          effect();
        } catch (error) {
          throw new Error("an effect threw: " + error?.message);
        }
      }
      // Let every awaited request land before deciding whether to paint again.
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (!dirty) return tree;
    }
    throw new Error("the settings page did not settle");
  }

  /** Walk the tree, calling components; host elements keep their props. */
  function render(element, path = "root") {
    if (element === null || element === undefined || typeof element !== "object") return element;
    if (Array.isArray(element)) return element.map((child, index) => render(child, `${path}[${index}]`));
    if (typeof element.type === "function") {
      const savedCursor = cursor;
      const savedCells = cells;
      cells = scopes.get(path) ?? [];
      cells.scope = path;
      scopes.set(path, cells);
      cursor = 0;
      let output;
      if (element.type.prototype && typeof element.type.prototype.render === "function") {
        output = new element.type(element.props).render();
      } else {
        output = element.type(element.props, ...(element.children ?? []));
      }
      cursor = savedCursor;
      cells = savedCells;
      return render(output, `${path}>`);
    }
    return {
      type: element.type,
      props: element.props,
      children: (element.children ?? []).map((child, index) => render(child, `${path}/${index}`)),
    };
  }

  return { React, settle, render };
}

/** Every host element in a rendered tree that matches a predicate. */
export function collect(element, match, out = []) {
  if (!element || typeof element !== "object") return out;
  if (Array.isArray(element)) {
    for (const child of element) collect(child, match, out);
    return out;
  }
  if (match(element)) out.push(element);
  for (const child of element.children ?? []) collect(child, match, out);
  return out;
}

/** An element's text, including nested text. */
export function textOf(element) {
  if (element === null || element === undefined) return "";
  if (typeof element === "string" || typeof element === "number") return String(element);
  if (Array.isArray(element)) return element.map(textOf).join("");
  return (element.children ?? []).map(textOf).join("");
}

export const byClass = (name) => (element) => {
  const className = typeof element.props?.className === "string" ? element.props.className : "";
  return className.split(/\s+/).includes(name);
};

/** The settings document the host would answer with. */
export function settingsDocument(mode, component, uiLang = "auto", wallpaper = null, entry = "sidebar", entryPhysics = true, entryStyle = "folder", gpu = true, strip = null) {
  return {
    settings: {
// The detached-window wallpaper: the panel at its default density unless a case says otherwise.
      wallpaper: wallpaper ?? { enabled: true, blur: 0, frost: 60, dim: 10, sync: false, custom: "", customName: "" },
      shell: {
        open: { mode },
        modal: { dim: 0, closeOnBackdrop: true, free: null },
        window: { gpu, alwaysOnTop: false, bounds: null },
        header: { style: "auto" },
// The entry location is the sidebar footer, the shape an upgraded install keeps;
// the physics effect ships on, because a ball that falls is the built-in feel;
// the ball style defaults to the folder, the mark an upgrade already shows.
        entry: { mode: entry, physics: entryPhysics, style: entryStyle },
// The conversation strip: off until asked for, drawing the recent sessions, twelve of them.
        strip: strip ? { ...strip } : { enabled: false, mode: "recent", limit: 12 },
      },
      list: { autoCollapse: false, showArchived: true },
// Search index: the cache is on and the idle build is off, the defaults of a fresh install.
      search: { indexIdle: false },
// AI summary: no model chosen yet, and every piece of session metadata goes into the prompt.
      summary: { provider: "", model: "", effort: "", fields: { title: true, description: true, tags: true } },
// Interface language: the shipped answer follows DSH; a case that pins one passes it in.
      ui: { lang: uiLang },
      dataDir: { current: null },
    },
    revision: 4,
    capabilities: { component },
    dataDir: "C:/data",
// The build number rides along so the about group can print it without a request.
    version: "1.0.0",
  };
}

/** The model catalogue a host with one provider would answer with. */
export function defaultCatalog() {
  return {
    providers: [
      {
        id: "wb-proxy",
        name: "WB Proxy",
        models: [
          {
            id: "deepseek-v4.1-flash",
            name: "DeepSeek V4.1 Flash",
            description: "1M window",
            efforts: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
            ],
            defaultEffort: "low",
          },
          { id: "hy3", name: "hy3", description: "", efforts: [], defaultEffort: null },
        ],
      },
    ],
    failures: [],
    at: 1_700_000_000_000,
  };
}

/** An idle summarizer, in the shape `GET /summarize/state` returns. */
export function idleState() {
  return {
    running: false,
    cancelled: false,
    total: 0,
    done: 0,
    failed: 0,
    pending: 0,
    current: null,
    lastError: "",
    lastFailureId: "",
    startedAt: null,
    finishedAt: null,
    summarized: 0,
    spend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, runs: 0, failures: 0 },
  };
}

/** What `GET /release-notes` answers with: a title and the blocks the host
 * parsed out of the document. The shapes here are the contract in
 * src/domain/notes.js — h / p / list / hr. */
export function releaseNotes() {
  return {
    title: "更新说明：V1.1.0",
    bytes: 160,
    updatedAt: 0,
    blocks: [
      { kind: "p", runs: [{ text: "主要改动" }] },
      { kind: "list", ordered: true, items: [[{ text: "会话内容搜索" }], [{ text: "性能优化" }]] },
      { kind: "hr" },
      { kind: "h", level: 2, runs: [{ text: "新增" }] },
      { kind: "list", ordered: false, items: [[{ text: "更新说明弹窗", bold: true }, { text: "：设置里就能看" }]] },
    ],
  };
}

/** One render of the page, through the driver so its hooks get a stable scope. */
export const page = (driver, api, t) => driver.render(driver.React.createElement(api.SettingsSection, { t }));

/** The real `t` replaces `{name}` placeholders. Tests usually match on the bare
 * key, so interpolation is opt-in — but a case that asserts on a number needs it,
 * and the key is kept in front of the text so both assertions still work. */
export const interpolating = (key, vars = {}) =>
  key.replace(/\{(\w+)\}/g, (whole, name) => (name in vars ? String(vars[name]) : whole)) +
  (Object.keys(vars).length ? `(${Object.values(vars).join(", ")})` : "");

/** Render the page against a document, and hand back the tree and the calls. */
export async function renderSettings({
  mode = "panel",
  component = "absent",
  update = null,
  clear = null,
  interpolate = false,
// Search index: what GET /search/index answers, and what the two buttons are
// answered with. An object with ok: false makes the button fail.
  index = null,
  rebuildIndex = null,
  clearIndex = null,
// AI summary: the model catalogue, the queue's state, the stored summaries with
// their spend ledger, and whether the "not summarized" button has work to hand over.
  catalog = null,
  summarizeState = null,
  summaries = null,
  pendingIds = [],
// What POST /summarize/pending answers, when a case needs the host to refuse.
  pendingReply = null,
// Update notes: the parsed document, or { ok: false } when the host has no file.
  notes = null,
// Browser component: what a scan of DSH's home finds. Mutable below, so an
// install or a borrow can change what the next status read says.
  scan = null,
// The status payload, when a case needs more than a phase — a borrowed runtime
// is ready *and* remembers whose tree it is.
  componentInfo = null,
// Interface language: which code the document holds, so a saved choice renders as selected.
  uiLang = "auto",
// Data directory: what GET /datadir answers. A case that restores leaves the stub
// holding the new location, as the host would after the migration.
  dataDirInfo = null,
// Detached-window wallpaper: what GET /settings answers for the wallpaper group.
  wallpaper = null,
// Wallpaper Engine library: what GET /wallpaper/engine answers, so a case can render the picker.
  engineLibrary = null,
// Optional WebWallGL runtime: what GET /wallpaper/runtime answers, and what a manual install answers.
  runtime = null,
  runtimeInstall = null,
// The custom wallpaper GET /wallpaper reports as applied, so a case can render the Replace/Clear controls.
  wallpaperFile = null,
// Modals: what GET /settings answers for shell.modal (the scrim opacity lives there).
  modal = null,
// Entry location: what GET /settings answers for shell.entry, so a case can open
// the page on an install that already chose the ball.
  entry = "sidebar",
// Physics effect: whether the ball falls, so a case can render the switch off.
  entryPhysics = true,
// Ball style: which face the page should show as selected.
  entryStyle = "folder",
// GPU acceleration: whether the detached window may use hardware acceleration, so
// a case can render the switch off or watch it turn itself off.
  gpu = true,
// Milliseconds a settings write takes to answer, so a case can watch what a
// control does while its previous write is still out.
  putDelay = 0,
// Shortcuts: the overrides the keymap group starts from, so a case can render a
// custom chord, a lost conflict, and a reset button with something to clear.
  keys = null,
// The conversation strip: what GET /settings answers for shell.strip, so a case can
// open the page in opened mode or with a ceiling other than twelve.
  strip = null,
} = {}) {
  let componentState = componentInfo ?? { phase: component, version: "1.0.0", installed: component === "ready" };
  let dataDir = dataDirInfo;
  let currentUiLang = uiLang;
  let currentWallpaper = settingsDocument(mode, component, currentUiLang, wallpaper).settings.wallpaper;
  let currentRuntime = runtime ?? { phase: "absent", installed: false, version: "3.2.0", bytes: 0, received: 0, total: 0, error: "" };
  let currentEntry = entry;
  let currentEntryPhysics = entryPhysics;
  let currentEntryStyle = entryStyle;
  let currentGpu = gpu;
  let currentStrip = strip ? { ...strip } : null;
  let currentModal = { ...settingsDocument(mode, component, currentUiLang, null).settings.shell.modal, ...(modal ?? {}) };
  // Each write answers with the counter it wrote, the way the host does: a
  // second write that waited for the first therefore cites the newer number,
  // and a case can tell "waited" from "raced" by reading If-Match.
  let settingsRevision = settingsDocument(mode, component, currentUiLang, null).revision;
  let currentKeys = keys ? { ...keys } : {};
  const settingsWrite = (call) => {
    if (call.body.ui?.lang) currentUiLang = call.body.ui.lang;
    if (call.body.shell?.entry?.mode) currentEntry = call.body.shell.entry.mode;
    if (typeof call.body.shell?.entry?.physics === "boolean") currentEntryPhysics = call.body.shell.entry.physics;
    if (call.body.shell?.entry?.style) currentEntryStyle = call.body.shell.entry.style;
    if (typeof call.body.shell?.window?.gpu === "boolean") currentGpu = call.body.shell.window.gpu;
    // The strip merges like the host's own document: a patch may carry one field or all three.
    if (call.body.shell?.strip) {
      currentStrip = { enabled: false, mode: "recent", limit: 12, ...(currentStrip ?? {}), ...call.body.shell.strip };
    }
    const doc = settingsDocument(call.body.shell?.open?.mode ?? mode, component, currentUiLang, currentWallpaper, currentEntry, currentEntryPhysics, currentEntryStyle, currentGpu, currentStrip);
    doc.settings.shell.modal = { ...currentModal };
    if (call.body.shell?.header) doc.settings.shell.header = call.body.shell.header;
    if (call.body.shell?.modal) {
      Object.assign(doc.settings.shell.modal, call.body.shell.modal);
      currentModal = doc.settings.shell.modal;
    }
    if (call.body.wallpaper) {
      Object.assign(doc.settings.wallpaper, call.body.wallpaper);
      currentWallpaper = doc.settings.wallpaper;
    }
    if (call.body.list) Object.assign(doc.settings.list, call.body.list);
    if (call.body.keys) currentKeys = call.body.keys.bindings ?? {};
    if (call.body.search) Object.assign(doc.settings.search, call.body.search);
    if (call.body.summary) {
      const patch = call.body.summary;
      doc.settings.summary = {
        ...doc.settings.summary,
        ...patch,
        fields: { ...doc.settings.summary.fields, ...(patch.fields ?? {}) },
      };
    }
    doc.settings.keys = { bindings: currentKeys };
    settingsRevision += 1;
    return { ok: true, result: { settings: doc.settings, revision: settingsRevision } };
  };
  const fetchImpl = recordingFetch(async (call) => {
// The page may name its interface language (`?lang=ja`); the route table matches
// paths, so the query stays on `call.url` for assertions only.
    const path = call.url.replace(/^.*?\/api/, "").split("?")[0];
    if (path === "/settings" && call.method === "GET") {
      const doc = settingsDocument(mode, component, currentUiLang, currentWallpaper, currentEntry, currentEntryPhysics, currentEntryStyle, currentGpu, currentStrip);
      doc.settings.shell.modal = { ...currentModal };
      doc.settings.keys = { bindings: currentKeys };
      doc.revision = settingsRevision;
      return { ok: true, result: doc };
    }
    if (path === "/settings" && call.method === "PUT") {
      const answer = () => settingsWrite(call);
      if (putDelay > 0) return new Promise((resolve) => setTimeout(() => resolve(answer()), putDelay));
      return answer();
    }
    if (path === "/wallpaper" && call.method === "GET") {
      return { ok: true, result: { file: wallpaperFile } };
    }
    if (path === "/wallpaper/engine" && call.method === "GET") {
      return { ok: true, result: engineLibrary ?? { available: false, items: [], activeId: "" } };
    }
    if (path === "/wallpaper/runtime" && call.method === "GET") {
      return { ok: true, result: currentRuntime };
    }
    if (path === "/wallpaper/runtime" && call.method === "DELETE") {
      currentRuntime = {
        phase: "absent",
        installed: false,
        version: currentRuntime.version || "3.2.0",
        bytes: 0,
        received: 0,
        total: 0,
        error: "",
      };
      return { ok: true, result: currentRuntime };
    }
    if (path === "/wallpaper/runtime/install" && call.method === "POST") {
      const answer = runtimeInstall ?? { phase: "installed", installed: true, version: "3.2.0", bytes: 1132796, received: 1132796, total: 1132796, error: "" };
      if (answer.ok !== false) currentRuntime = answer;
      return answer.ok === false ? answer : { ok: true, result: answer };
    }
// AI fields. The catalogue is what the model `<select>` and the effort one are drawn from.
    if (path === "/summarize/catalog") {
      return { ok: true, result: catalog ?? defaultCatalog() };
    }
    if (path === "/summarize/state") {
      return { ok: true, result: summarizeState ?? idleState() };
    }
    if (path === "/summaries") {
      return {
        ok: true,
        result: summaries ?? {
          sessions: {},
          spend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, runs: 0, failures: 0 },
          pending: pendingIds,
          revision: 2,
          choice: { provider: "", model: "", effort: "" },
        },
      };
    }
    if (path === "/summarize/pending") {
      if (pendingReply) return pendingReply;
      if (pendingIds.length === 0) {
        return { ok: false, code: "nothing-pending", error: "所有会话都已经有描述和标签了" };
      }
      return { ok: true, result: { ...idleState(), running: true, total: pendingIds.length } };
    }
    if (path === "/summarize") {
      return { ok: true, result: { ...idleState(), running: true, total: (call.body?.ids ?? []).length } };
    }
    if (path === "/summarize/cancel") {
      return { ok: true, result: { ...idleState(), cancelled: true } };
    }
// The component group re-probes on mount and reports the phase upward, so the
// launch chips have to agree with it — a stub that answered nothing would leave the
// detached window disabled however the document was written. Below: search index,
// a page that reports the index and has two buttons that change it.
    if (path === "/search/index") {
      return {
        ok: true,
        result: index ?? {
          indexed: 63,
          total: 63,
          pending: 0,
          cache: { enabled: true, bytes: 4096, exists: true, sessions: 63 },
          building: false,
        },
      };
    }
    if (path === "/search/index/rebuild") {
      if (rebuildIndex && rebuildIndex.ok === false) return rebuildIndex;
      return {
        ok: true,
        result: rebuildIndex ?? {
          indexed: 0,
          total: 0,
          pending: 0,
          cache: { enabled: true, bytes: 0, exists: false, sessions: 0 },
          building: false,
        },
      };
    }
    if (path === "/search/index/clear") {
      if (clearIndex && clearIndex.ok === false) return clearIndex;
      return {
        ok: true,
        result: clearIndex ?? {
          freedBytes: 4096,
          sessions: 63,
          indexed: 0,
          total: 0,
          pending: 0,
          cache: { enabled: true, bytes: 0, exists: false, sessions: 0 },
          building: false,
        },
      };
    }
    if (path === "/datadir") {
      return { ok: true, result: dataDir ?? {} };
    }
    if (path === "/datadir/inspect") {
      const target = call.body?.target ?? "";
      return {
        ok: true,
        result: {
          target,
          current: dataDir?.current ?? "C:/data",
          defaultDir: dataDir?.defaultDir ?? target,
          isDefault: target === dataDir?.defaultDir,
          exists: true,
          writable: true,
          sameVolume: true,
          mode: "move",
          sizeBytes: 0,
          currentSizeBytes: dataDir?.sizeBytes ?? 0,
        },
      };
    }
    if (path === "/datadir/migrate") {
      const target = call.body?.target ?? "";
      if (dataDir) dataDir = { ...dataDir, current: target, recorded: target, atDefault: true, restorable: false };
      return {
        ok: true,
        result: { target, mode: call.body?.mode ?? "move", steps: ["copied", "recorded", "signpost-cleared", "pointer", "removed"], revision: 6 },
      };
    }
    if (path === "/component/status") {
      return { ok: true, result: componentState };
    }
// The manual scan is read-only on the host and never touches the runtimes it finds,
// so the stub only has to name them.
    if (path === "/component/scan") {
      if (scan && scan.ok === false) return scan;
      return { ok: true, result: { home: "C:/Users/me/.dsh", candidates: [], ...(scan ?? {}) } };
    }
// Borrowing arrives as an install with a path in the body; a real host then reports
// ready + borrowed, which is what the page must render.
    if (path === "/component/install") {
      componentState = call.body?.borrowed
        ? { phase: "ready", version: "1.0.0", installed: true, source: "borrowed", sizeBytes: 0, borrowed: call.body.borrowed }
        : { phase: "downloading", version: "1.0.0", installed: false, receivedBytes: 0, totalBytes: 100 };
      return { ok: true, result: componentState };
    }
    if (path === "/component/remove") {
      componentState = { phase: "absent", version: "1.0.0", installed: false };
      return { ok: true, result: componentState };
    }
// The about group: the update check, the cache clear and the link opener are the
// only routes here that do something irreversible-ish, so the stub answers each
// one explicitly instead of with a bare {}.
    if (path.startsWith("/update")) {
      return update
        ? { ok: true, result: update }
        : { ok: false, code: "update-unreachable", error: "npm registry is not reachable" };
    }
    if (path === "/cache/clear") {
      const result = (await (typeof clear === "function" ? clear(call) : clear)) ?? { freedBytes: 0, caches: [], tmp: { removed: 0, bytes: 0 }, downloads: { removed: 0, bytes: 0 }, staging: { removed: 0, bytes: 0 }, manifest: { removed: 0, bytes: 0 }, skipped: [], tookMs: 1 };
// A real clear takes the bytes out of the cache bucket, which is what the
// size-on-disk row reads back: the stub shrinks both by the same amount.
      if (result.ok !== false && dataDir && typeof dataDir.sizeBytes === "number") {
        const freed = result.freedBytes ?? 0;
        dataDir = {
          ...dataDir,
          sizeBytes: Math.max(0, dataDir.sizeBytes - freed),
          ...(Array.isArray(dataDir.usage)
            ? { usage: dataDir.usage.map((entry) => (entry.key === "cache" ? { ...entry, bytes: Math.max(0, entry.bytes - freed) } : entry)) }
            : {}),
        };
      }
      return { ok: true, result };
    }
    if (path === "/release-notes") {
      if (notes && notes.ok === false) return notes;
      return { ok: true, result: notes ?? releaseNotes() };
    }
    if (path === "/about/open") {
      return { ok: true, result: { target: call.body?.target ?? "", url: "", opened: true } };
    }
// Clear data: the stub answers with the summary a real host returns, so the page's
// "freed N" line has something to print.
    if (path === "/data/reset") {
      return {
        ok: true,
        result: {
          freedBytes: 2048,
          documents: { tree: { removed: true, bytes: 1024 }, settings: { removed: true, bytes: 1024 } },
          trash: { removed: 2, bytes: 0 },
          quarantine: { removed: 0, bytes: 0 },
          tmp: { removed: 0, bytes: 0 },
          keptLocation: null,
          dataDir: "C:/data",
          tookMs: 3,
        },
      };
    }
    return { ok: true, result: {} };
  });
  const driver = makeReact();
  const { test: api } = loadClientBundle({ fetch: fetchImpl, expose: EXPOSE, react: driver.React });
  const t = (key, vars) => (interpolate ? interpolating(key, vars) : key);
  const tree = await driver.settle(() => page(driver, api, t));
  return { tree, calls: fetchImpl.calls, driver, api, t };
}
