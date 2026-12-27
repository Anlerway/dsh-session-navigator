/**
 * The host half: mounts one `/session-navigator/api`-prefixed route on the DSH webserver, with the sidecar store in the
 * data directory beside `~/.dsh` (see src/paths.js). Only service wiring, route dispatch, capability probing and error
 * mapping live here; behaviour is in domain/, data access in sources/ and store/.
 */

import { join } from "node:path";
import { getService, capabilities as probeCapabilities } from "./capabilities.js";
import { componentManagerFor } from "./component/manager.js";
import { createDetachedController } from "./detached/launcher.js";
import { tagVocabulary } from "./domain/annotations.js";
import { mergeSettings, normalizeSettings } from "./domain/settings.js";
import { dshHome } from "./dsh/home.js";
import { statusFor } from "./errors.js";
import { createApiToken, registerAdmission } from "./host/admission.js";
import { createBridge } from "./host/bridge.js";
import { notesLanguage, readNotes } from "./host/changelog.js";
import { migrateFlagsToShortcuts } from "./host/flags.js";
import { reconcileMoves } from "./host/move.js";
import { readNotesSeen } from "./host/notes-seen.js";
import { createPendingDrafts } from "./host/pending-drafts.js";
import { flushSessionProjection } from "./host/projection.js";
import { createSessionSync } from "./host/session-sync.js";
import { createStatusBoard } from "./host/status-board.js";
import { createStartupEnhance } from "./host/startup-enhance.js";
import { createStorageWatch } from "./host/storage-watch.js";
import { createSummarizer } from "./host/summarize.js";
import { createThemeStore } from "./host/theme.js";
import { reconcileTrash } from "./host/trash.js";
import { pluginVersion } from "./host/update.js";
import { fail, ok, readJsonBody, routeOf, send } from "./http.js";
import { normalizeLang } from "./lang.js";
import { dataPaths, ensureDataDir, resolveDataDir } from "./paths.js";
import { createIndexBuilder, log, readOverlay, runningSessionIds, searchSessionContent, sessionForSummary } from "./plugin-runtime.js";
import { UI_ASSETS, clientBuild, serveAsset, serveClientModule } from "./routes/assets.js";
import { announceWrite, assertSameOrigin, errorCodeOf } from "./routes/dispatch-support.js";
import { expectedRevision, knownDirectory, newId, sameTokens, shortcutSessionTargets } from "./routes/shared.js";
import { createContentIndex } from "./sources/content.js";
import { createReader } from "./sources/reader.js";
import { openDocuments } from "./store/documents.js";
import { codedError } from "./store/sidecar.js";
import { libraryRoutes } from "./routes/library.js";
import { foldersRoutes } from "./routes/folders.js";
import { layoutRoutes } from "./routes/layout.js";
import { settingsRoutes } from "./routes/settings.js";
import { summariesRoutes } from "./routes/summaries.js";
import { releaseRoutes } from "./routes/release.js";
import { maintenanceRoutes } from "./routes/maintenance.js";
import { sessionsRoutes } from "./routes/sessions.js";
import { toolsRoutes } from "./routes/tools.js";
import { bridgeRoutes } from "./routes/bridge.js";
import { wallpaperRoutes } from "./routes/wallpaper.js";
import { wallpaperLiveRoutes } from "./routes/wallpaper-live.js";
import { detachedRoutes } from "./routes/detached.js";

export const name = "dsh-session-navigator";
// Only the HTTP server is a hard dependency: the detached window serves its own local page and no longer loads the DSH
// app, and asking for `connection` would make every profile without that service fail to load.
export const inject = ["webServer"];

/**
 * A `:name` segment is decoded into `req.params` before the handler runs, so path parameters arrive with the request.
 *
 * @typedef {(api: PluginApi, req: any, res: any, url: URLSearchParams) => Promise<any> | any} RouteHandler
 */

/**
 * @param {any} ctx
 */
export function apply(ctx) {
  const webServer = getService(ctx, "webServer");
  if (!webServer || typeof webServer.register !== "function") return;

  // The data directory can move: after a migration it is swapped in place, so later requests read and write the new
  // directory without a restart.
  let dataDir = resolveDataDir();
  let paths = dataPaths(dataDir);
  let documents = openDocuments(paths);

  const openAt = (dir) => {
    const created = ensureDataDir(dir);
    if (created.created) log(ctx, "info", `data directory created at ${dir}`);
    dataDir = dir;
    paths = dataPaths(dir);
    documents = openDocuments(paths);
  };
  openAt(dataDir);

  // ── Electron component + detached window ─────────────────────────────────
  // Both are optional: without the component plugin everything else works, and `POST /detached/open` is refused with a
  // reason.
  const componentFor = (dir) => componentManagerFor(dir, { ctx });
  let component = componentFor(dataDir);
  let detached = null;
  /* The panel and the detached window are documents that cannot reach each other; this is their only meeting point (see
   * src/host/bridge.js). */
  const bridge = createBridge();
  /* The last session states the panel announced: `uiSession` is known only to the DSH render layer, and keeping the last
   * one lets the host answer the window itself (see src/host/status-board.js). */
  const statusBoard = createStatusBoard();
  /* The live palette the panel pushes and the detached window reads. */
  const theme = createThemeStore();

  /** Record that this machine cannot use the GPU (a fact, not a preference) so the next launch does not spawn a process
   * doomed to fall back to software rendering; the Settings toggle stays the user's override. @param {{ reason?: string }} report */
  const rememberGpuUnavailable = async (report) => {
    try {
      const current = normalizeSettings(await documents.settings.read());
      if (current.shell.window.gpu === false) return;
      await documents.settings.mutate((draft) => {
        Object.assign(draft, mergeSettings(draft, { shell: { window: { gpu: false } } }));
      });
      log(ctx, "warn", `detached: GPU unavailable (${report?.reason ?? "unknown"}); software rendering from the next launch`);
    } catch (error) {
      log(ctx, "warn", `detached: could not remember the GPU fallback: ${error?.message ?? error}`);
    }
  };

  // One credential per plugin load for the detached window: it is handed to the helper, which stores it as the API
  // cookie in its own profile, and accepted only by the provider registered on the Connection below. A plugin stop
  // stops the helper; the next load mints a new token and the helper it launches stores that one.
  const apiToken = createApiToken();

  const detachedFor = () => {
    if (detached) return detached;
    detached = createDetachedController({
      dataDir,
      apiToken,
      // It must be `.cjs`: the package says "type": "module", so a `.js` file loads as ESM and the helper's
      // `require("electron")` throws "require is not defined in ES module scope" before any window opens.
      helperMain: join(import.meta.dirname ?? new URL(".", import.meta.url).pathname, "detached", "main.cjs"),
      runtime: async () => {
        const status = await component.status();
        // `component.binary` is the installed (or borrowed) runtime; `component.paths.binary` is the unstamped default,
        // which does not exist once an install was released. A borrowed tree belongs to another plugin and is not
        // writable, so the app directory is passed explicitly.
        return {
          binary: component.binary,
          ready: status.phase === "ready",
          appDir: status.borrowed ? component.paths.helperApp : null,
          borrowed: status.borrowed ?? null,
        };
      },
      webPort: () => (typeof webServer.port === "number" ? webServer.port : Number(process.env.DSH_WEB_PORT ?? 0)),
      hardwareAcceleration: async () => normalizeSettings(await documents.settings.read()).shell.window.gpu !== false,
      onGpu: (report) => {
        if (report?.available === false) void rememberGpuUnavailable(report);
      },
      /** Turn window → host reports into bridge commands: the OS window belongs to the helper, only it knows whether it is
       * closed or still loading, and the same bus the window already uses spares the panel a second channel. */
      onEvent: (event) => {
        if (event === "closed") bridge.publish("window-closed", null);
        else if (event === "hello") bridge.publish("window-open", null);
      },
      log: (level, message) => log(ctx, level === "warn" ? "warn" : "info", message),
      profileKey: dataDir,
    });
    return detached;
  };

  /** @type {PluginApi} */
  const api = {
    ctx,
    get dataDir() {
      return dataDir;
    },
    get paths() {
      return paths;
    },
    get documents() {
      return documents;
    },
    /** A migration in flight, or null. Writes are refused while it is set. */
    migration: null,
    /** Point the plugin at another directory (used by the migration). */
    reopen: (dir) => {
      const previous = detached;
      detached = null;
      try {
        previous?.stop();
      } catch {
        /* teardown is best effort; the new data directory still has to open */
      }
      openAt(dir);
      // The component lives inside the data directory and a migration moves it along, so the manager is rebuilt at the
      // new root.
      component = componentFor(dir);
      void startupEnhance.sync();
    },
    /** Electron component state machine (install / remove / status). */
    get component() {
      return component;
    },
    /** Detached window controller (spawn / focus / close). */
    get detached() {
      return detachedFor();
    },
    /** Whether a window is on screen, without creating the controller: the getter above spawns it and binds the control
     * socket on first read, so a plain boolean (cache cleanup asking whether Chromium holds the profile) asks here. */
    get detachedOpen() {
      return detached?.running === true;
    },
    /** A hidden prewarm is still starting or waiting for its crash retry, so it has no live child yet. */
    get detachedPending() {
      return detached?.pendingWarmup === true;
    },
    /** The panel ↔ window command bus. */
    bridge,
    /** The last session states announced through that bus. */
    statusBoard,
    /** The panel's last reported palette (see /theme). */
    theme,
    /** Capability snapshot, async because the component phase hits the disk. Do not read `component.snapshot`: that is an
     * in-memory record only `status()` refreshes against the disk, and reading it leaves machines that installed Electron
     * reporting no Electron component forever. */
    capabilities: async () => {
      const status = await component.status();
      return probeCapabilities(ctx, {
        dataDir,
        component: status.phase,
      });
    },
    reader: createReader({
      dshHome: () => dshHome(),
      // The live service is optional: `getService` is asked again on every read, so rows that appear only after this
      // plugin loaded are picked up too.
      workspaceService: () => getService(ctx, "workspaceRegistry"),
      runningIds: () => runningSessionIds(ctx),
      // The sidecar adds user folders, placement and the bin index to the derived tree; broken documents degrade inside
      // the reader to "no folders, empty bin" instead of taking the whole listing down.
      overlay: () => readOverlay(documents),
      /* A getter rather than a captured string: the data directory can move at runtime (a migration rebuilds `paths`) and
       * the manifest has to follow. */
      manifestPath: () => paths.manifest,
      manifestTmpDir: () => paths.tmpDir,
    }),
    /** The session content index: the only panel state that cannot be derived from a listing. Lazy and bounded, reading no
     * log until content is searched; its cache file is disposable and rebuildable, so it follows the live `paths` and
     * moves with the data directory. */
    content: createContentIndex({
      store: {
        get path() {
          return paths.contentIndex;
        },
        get tmpDir() {
          return paths.tmpDir;
        },
      },
    }),
    /** The background half of the search-index setting: "build while idle" spends a slice between requests and "rebuild"
     * runs the same loop on demand, so two builds never read the same logs twice. */
    indexBuilder: createIndexBuilder(),
  };

  // Hand the manifest to the next launch on exit: that covers a process killed inside its quiet window (the usual case),
  // which would otherwise pay one full scan next time. Not awaited — dispose is synchronous and the write atomic, so an
  // unfinished write leaves the old file, not a broken one.
  ctx.effect?.(() => () => void api.reader.flushManifest(), "session-navigator: sessions manifest");

  /** AI fields. Kept outside the object literal above because they need `api` itself, which the literal cannot reference
   * while it is being defined; `getLlm` is a getter for the same reason — llm may activate later. */
  api.summarizer = createSummarizer({
    getLlm: () => getService(ctx, "llm"),
    /* Use the GUI's own model catalog: the route the settings page offers carries the same name and effort id as the rest
     * of DSH, not a second set of this plugin's; a profile without sessionController falls back to walking the llm
     * registry. */
    getSessionController: () => getService(ctx, "sessionController"),
    /* Both closures read `documents`: a migration replaces it, and a captured sidecar would keep writing the old files. */
    summaries: {
      read: () => documents.summaries.read(),
      mutate: (mutator, revision) => documents.summaries.mutate(mutator, revision),
    },
    settings: async () => normalizeSettings(await documents.settings.read()),
    /* The tag words this user already uses, shown to the model so it reuses old tags instead of inventing synonyms. */
    existingTags: async () => tagVocabulary(await documents.annotations.read()).map((row) => row.tag),
    session: (id) => sessionForSummary(api, id),
    log: (level, message) => log(ctx, level === "warn" ? "warn" : "info", message),
  });

  /** Make the panel follow DSH: DSH creates sessions, renames, archives and runs them itself, and without this the panel
   * would stay on yesterday's list. Built after `api`, because structured events invalidate the reader. */
  const sync = createSessionSync({
    ctx,
    bridge,
    reader: api.reader,
    runningIds: () => runningSessionIds(ctx),
    flushProjection: (sessionId, session) => flushSessionProjection(ctx, sessionId, session),
    log: (level, message) => log(ctx, level === "warn" ? "warn" : "info", message),
  });
  ctx.effect?.(() => () => sync.dispose(), "session-navigator: session sync");

  // Two kinds of write send no notification and can only be heard here: archive / pin edit `storages/workspace.json`
  // directly, and deleting a session in the DSH sidebar removes its directory without `session/disposed` (that event
  // belongs to the kernel, which a session nobody runs never reaches). Stat the registry and `readdir` `sessions/` every
  // few hundred milliseconds to close both gaps without walking the whole session tree.
  const storageWatch = createStorageWatch({
    dshHome: () => dshHome(),
    bridge,
    runningIds: () => runningSessionIds(ctx),
    // The reader walks exactly the tree whose change was just noticed, so its cache is dropped here (without waiting for
    // the 1.5 s TTL) and the re-read the event triggers sees the new layout.
    invalidate: () => api.reader.invalidate(),
    log: (level, message) => log(ctx, level === "warn" ? "warn" : "info", message),
  });
  ctx.effect?.(() => () => storageWatch.dispose(), "session-navigator: storage watch");

  /** "New session" inside a folder: DSH only creates drafts at a workspace root and folders are this plugin's concept, so
   * the panel reports the intent first and then asks DSH for the draft. That order is the only one available — DSH
   * decides the session id. */
  api.pendingDrafts = createPendingDrafts({
    readSnapshot: () => api.reader.snapshot({}),
    place: async (sessionId, parent) => {
      await api.documents.tree.mutate((draft) => {
        draft.sessionPlacement ??= {};
        draft.sessionPlacement[sessionId] = parent;
      });
      // This write answers no request and nobody announces it: the panel that clicked the button is long gone and the
      // detached window never sent a fetch. One event, and both documents re-read their own bootstrap.
      try {
        api.bridge.publish("sessions-changed", {
          reason: "placed",
          refresh: true,
          structural: false,
          running: [...runningSessionIds(ctx)],
        });
      } catch {
        /* a bus that is down must not undo a placement that landed */
      }
    },
    log: (level, message) => log(ctx, level === "warn" ? "warn" : "info", message),
  });
  ctx.effect?.(() => () => api.pendingDrafts.dispose(), "session-navigator: pending drafts");

  // Startup enhancement is a Host policy over the one detached renderer: eligible at start → warm it hidden;
  // a successful settings/wallpaper/component write → reconcile again. The coordinator is lazy and owns no process
  // until both the switches and an actually applied wallpaper say it should.
  const startupEnhance = createStartupEnhance(api, { log: (level, message) => log(ctx, level, message) });
  api.startupEnhance = startupEnhance;
  ctx.effect?.(() => () => startupEnhance.dispose(), "session-navigator: startup enhancement");

  // Repair for a crash between "index written" and "payload moved": promote when it arrived, drop it when it did not.
  // Best effort, and a failure must not affect serving.
  reconcileTrash(api).catch(() => {});
  reconcileMoves(api).catch(() => {});
  // Favourites / todos used to be annotation marks and are now shortcut containers: a one-way, idempotent, best-effort
  // migration, see src/host/flags.js.
  migrateFlagsToShortcuts(api, newId).catch(() => {});

  /* Runtimes an uninstall could not delete (scanners, indexers, helpers that had not exited) stay on the pending-delete
   * list, and the process holding them has just exited — the first moment they can go. Not awaited: the plugin has to
   * serve requests right away. */
  component
    .sweep()
    .then((result) => {
      if (result?.removed?.length > 0) {
        log(ctx, "info", `Electron component: removed ${result.removed.length} leftover director(ies) from a previous uninstall`);
      }
    })
    .catch(() => {});

  // The route keeps the host's default `required` policy. The in-app panel presents DSH's own session cookie; the
  // detached window is another Electron process whose Chromium profile never sees that cookie, so it presents one the
  // Host minted for it, accepted by the Connection provider registered below. The policy is not `anonymous`: that
  // skipped the cookie/Peer admission every other plugin route goes through.
  const dispose = webServer.register({
    kind: "prefix",
    path: "/session-navigator/api",
    handler: (req, res) => handle(api, req, res),
  });

  if (typeof dispose === "function") {
    ctx.effect?.(() => dispose, "session-navigator: api routes");
  }
  // Asked for separately from the hard `webServer` dependency so a profile without `connection` still loads the
  // plugin: its API keeps the default requirement and the detached window cannot be admitted there. A nested service
  // must be injected by name as well, so the authentication sub-service is listed beside its parent. The child fiber
  // belongs to this plugin, and disposing it removes the provider and ends its Peer.
  ctx.inject?.(["connection", "connection.authentication"], (connectionCtx) => {
    registerAdmission(connectionCtx, {
      token: apiToken,
      log: (level, message) => log(ctx, level, message),
    });
  });
  // Read the existing settings at plugin start instead of waiting for the first save. Errors are logged by the
  // coordinator and never stop the API routes from serving.
  void startupEnhance.sync();

  // The helper is a child process: nobody else stops it when the plugin is disabled or reloaded, and the window would outlive
  // the code that owned it.
  ctx.effect?.(() => () => {
    try {
      api.detached.stop();
    } catch {
      /* the controller may never have been created */
    }
  }, "session-navigator: detached helper");
}

/** Routes whose body is the payload: a wallpaper is an image or video, base64 would turn 200 MB into 270 MB, and the
 * dispatcher's JSON reader caps at 8 MB. These read the socket to disk themselves, so `readJsonBody` must not run and the
 * content type is taken from the file. */
const RAW_BODY_ROUTES = new Set(["POST /wallpaper/custom"]);

/** The route table: handlers live in src/routes/, grouped by panel area, and a key is "METHOD /path" without the API
 * prefix. A few must stay here because two tests read this file as text. @type {Record<string, RouteHandler>} */
const ROUTES = {
  ...libraryRoutes,
  ...foldersRoutes,
  ...layoutRoutes,
  ...settingsRoutes,
  ...summariesRoutes,
  ...releaseRoutes,
  ...maintenanceRoutes,
  ...sessionsRoutes,
  ...toolsRoutes,
  ...bridgeRoutes,
  ...detachedRoutes,
  ...wallpaperRoutes,
  ...wallpaperLiveRoutes,


  /** The theme DSH is using right now, as CSS custom properties: a `file://` window cannot read the app's stylesheets and
   * every `--dsw-alias-*` falls back to the hard-coded dark set; the panel is a child of the app document and sees the
   * live tokens, so it reports them and the window applies them at its root. The token list is fixed: this route colours
   * one window, it does not scrape the host UI's CSS. */
  "GET /theme": async (api, req) => {
    return api.theme.snapshot();
  },


  /** Record the panel's live theme for /theme to answer the window with. Memory only: the theme is process state (DSH
   * reloads it from its own settings at start), and persisting it would let a stale palette outlive the theme that made it. */
  "POST /theme": async (api, req) => {
    const before = api.theme.snapshot();
    const next = api.theme.record(req.body ?? {});
    /* The window reads the palette once at load, so every theme change has to be announced; otherwise open windows keep the
     * old colours. Only a real change is announced: the panel reports on mount and on every class/style change of the
     * document element, and repainting each time would mean a round trip each time. */
    if (!before || before.mode !== next.mode || !sameTokens(before.tokens, next.tokens)) {
      api.bridge.publish("theme-changed", { mode: next.mode });
    }
    return next;
  },


  /** The detached window runs the panel's own modules (the page, the shim that stands in for DSH, and the stylesheet that
   * stretches the overlay to a full window) — one UI, two surfaces. Same origin is what makes it work: a `file://` page
   * cannot import plugin modules or fetch the API with a token, while the page served here shares an origin with
   * `/session-navigator/api`, so the modules' existing fetch calls work unchanged. These are also the only routes that do
   * not answer with a JSON envelope. */
  "GET /ui": async (api, req, res) => serveAsset(res, UI_ASSETS.page, "text/html; charset=utf-8"),

  "GET /ui/window.css": async (api, req, res) => serveAsset(res, UI_ASSETS.stylesheet, "text/css; charset=utf-8"),

  "GET /ui/shim.js": async (api, req, res) => serveAsset(res, UI_ASSETS.shim, "text/javascript; charset=utf-8"),

  "GET /ui/wallpaper.js": async (api, req, res) => serveAsset(res, UI_ASSETS.wallpaper, "text/javascript; charset=utf-8"),

  /** The optional live frame: only a page and its script; the runtime and project files come from wallpaper-live routes. */
  "GET /ui/wallpaper-live.html": async (api, req, res) => serveAsset(res, UI_ASSETS.wallpaperLivePage, "text/html; charset=utf-8"),

  "GET /ui/wallpaper-live.js": async (api, req, res) => serveAsset(res, UI_ASSETS.wallpaperLive, "text/javascript; charset=utf-8"),

  "GET /ui/client.js": async (api, req, res) => serveClientModule(res),


  /** The build stamp of the client modules on disk: after a plugin update an old panel keeps running the old modules until
   * it reloads, which looks the same as being broken. The client compares it with its own stamp and prompts a reload. */
  "GET /version": async () => ({ build: clientBuild(), version: pluginVersion() }),

  "GET /ui/react.js": async (api, req, res) => serveAsset(res, UI_ASSETS.react, "text/javascript; charset=utf-8"),

  "GET /ui/react-dom.js": async (api, req, res) => serveAsset(res, UI_ASSETS.reactDom, "text/javascript; charset=utf-8"),

  "GET /ui/icon.png": async (api, req, res) => serveAsset(res, UI_ASSETS.icon, "image/png"),

  "GET /ui/ball-folder.png": async (api, req, res) => serveAsset(res, UI_ASSETS.ballFolder, "image/png"),

  "GET /ui/ball-deepseek.png": async (api, req, res) => serveAsset(res, UI_ASSETS.ballDeepseek, "image/png"),

  "GET /ui/ball-chatgpt.png": async (api, req, res) => serveAsset(res, UI_ASSETS.ballChatgpt, "image/png"),

  "GET /ui/ball-claude.png": async (api, req, res) => serveAsset(res, UI_ASSETS.ballClaude, "image/png"),

  "GET /ui/ball-grok.png": async (api, req, res) => serveAsset(res, UI_ASSETS.ballGrok, "image/png"),


  /** Update notes: the text comes from the file under docs/changelog/ picked by UI language, never from strings in the
   * plugin source (see src/host/changelog.js; the markdown subset is src/domain/notes.js). `version` rides along so the
   * client can judge "was this read already" without a second request, and `seen` is the other half of that judgment. */
  "GET /release-notes": async (api, req, res, query) => {
    const settings = normalizeSettings(await api.documents.settings.read());
    return {
      ...(await readNotes({ language: notesLanguage(query?.get("lang"), settings) })),
      version: pluginVersion(),
      seen: await readNotesSeen(api.paths.notesSeen),
    };
  },


  /** List Electron runtimes other plugins already installed, so one can be borrowed instead of downloading 150 MB again.
   * Read-only: it lists directories under the DSH home and reads Electron's own version file. */
  "GET /component/scan": async (api) => api.component.scan({ home: dshHome() }),


  /** Open (or focus) the detached window: `lang` is the language the calling DSH is using, and the window is another
   * process with its own document that cannot ask DSH — only the panel knows. Unknown or absent means Chinese, which is
   * also the window's own default. */
  "POST /detached/open": async (api, req) => {
    const status = await api.component.status();
    if (status.phase !== "ready") {
      throw codedError("component-not-installed", "download the Electron component before opening a detached window");
    }
    const result = await api.detached.open({ lang: normalizeLang(req.body?.lang) || "zh" });
    return { open: true, ...result };
  },
};

/** Compile a route pattern into a matcher: a `:name` segment is a parameter, a trailing `*` is the decoded remainder
 * joined with `/` (at least one segment), everything else is literal.
 * @param {string} pattern e.g. `PATCH /folders/:id`
 * @returns {{ method: string, segments: string[], match: (path: string) => Record<string, string> | null }} */
function compileRoute(pattern) {
  const [method, path] = pattern.split(" ");
  const segments = path.split("/").filter(Boolean);
  const wildcard = segments.at(-1) === "*";
  const fixed = wildcard ? segments.length - 1 : segments.length;
  return {
    method,
    segments,
    match(candidate) {
      const parts = candidate.split("/").filter(Boolean);
      if (wildcard ? parts.length <= fixed : parts.length !== fixed) return null;
      /** @type {Record<string, string>} */
      const params = {};
      for (let index = 0; index < fixed; index += 1) {
        const expected = segments[index];
        const actual = parts[index];
        if (expected.startsWith(":")) {
          try {
            params[expected.slice(1)] = decodeURIComponent(actual);
          } catch {
            // A `%` that does not start an escape (`/folders/%zz`) throws URIError: treat it as no match, so a malformed
            // URL is a 404 rather than an unhandled rejection escaping the handler's try/catch.
            return null;
          }
          continue;
        }
        if (expected !== actual) return null;
      }
      if (wildcard) {
        try {
          params["*"] = parts.slice(fixed).map((part) => decodeURIComponent(part)).join("/");
        } catch {
          return null;
        }
      }
      return params;
    },
  };
}

const COMPILED = Object.entries(ROUTES).map(([pattern, handler]) => ({
  ...compileRoute(pattern),
  handler,
}));

/** Dispatch one request through the route table.
 * @param {PluginApi} api
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res */
async function handle(api, req, res) {
  const route = routeOf(req.url);
  if (!route) return fail(res, 404, "bad-request", "unknown route");

  const method = (req.method ?? "GET").toUpperCase();
  /** @type {any} */
  let matched = null;
  /** @type {Record<string, string>} */
  let params = {};
  for (const entry of COMPILED) {
    if (entry.method !== method) continue;
    const result = entry.match(route.path);
    if (result) {
      matched = entry;
      params = result;
      break;
    }
  }
  if (!matched) return fail(res, 404, "bad-request", `no route for ${method} ${route.path}`);

  try {
    // A migration rewrites every sidecar: a write let through mid-flight is either lost in the copy or revives the old
    // directory.
    if (api.migration && method !== "GET" && method !== "HEAD" && !route.path.startsWith("/datadir")) {
      throw codedError("migration-in-progress", "a data directory migration is running");
    }
    if (method !== "GET" && method !== "HEAD") {
      const rawBody = RAW_BODY_ROUTES.has(method + " " + route.path);
      assertSameOrigin(req, rawBody);
      if (!rawBody) {
        /** @type {any} */ (req).body = await readJsonBody(req);
      }
    }
    /** @type {any} */ (req).params = params;
    const result = await matched.handler(api, req, res, route.query);
    // A streaming route (SSE) has taken over the response: writing an envelope now would corrupt the event stream.
    if (res.writableEnded || res.headersSent) return;
    ok(res, result);
    announceWrite(api, route.path, method);
    // An explicit close-and-clear ended the helper on purpose: reconciling now would immediately warm a new one and
    // recreate the profile that was just removed.
    const closedForClear = route.path === "/cache/clear" && req.body?.closeWindow === true;
    if (method !== "GET" && method !== "HEAD" && !closedForClear) api.startupEnhance?.sync?.();
    // The panel just got what it asked for, and with "build while idle" on this is the moment for an index slice; the
    // switch is checked inside the builder, so no setting is read here.
    api.indexBuilder.nudge(api);
  } catch (err) {
    const code = errorCodeOf(err);
    const status = statusFor(code);
    log(api.ctx, "warn", `${method} ${route.path} failed: ${err?.message ?? err}`);
    if (!res.writableEnded) fail(res, status, code, String(err?.message ?? err));
  }
}

// Re-exported for tests: the envelope helpers, both halves of the revision contract, and the dispatcher itself. `handle`
// is here because the error mapping lives only on its catch path (whether one throw is a 400 or a 500 depends on a table
// row), and routes-contract pins every route through the real dispatcher.
export { ROUTES, expectedRevision, handle, send, statusFor };

export { announceWrite, createIndexBuilder, knownDirectory, searchSessionContent, shortcutSessionTargets };
