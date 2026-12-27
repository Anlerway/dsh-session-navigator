/**
 * dsh-session-navigator — the Electron helper's main process, running *inside* the downloaded browser component, not
 * inside DSH. One window, no Node integration, no remote content: the page is the Host's own explorer route on
 * loopback, and the API credential is a cookie this process stores in its own Chromium profile. Shipped as CommonJS.
 */

const { app, BrowserWindow, ipcMain, powerMonitor, screen, shell, session } = require("electron");
const { join } = require("node:path");
const { existsSync, readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { createConnection } = require("node:net");

const TOKEN = process.env.DSH_SE_HELPER_TOKEN ?? "";
const PORT = Number(process.env.DSH_SE_HELPER_PORT ?? 0);
const WEB_PORT = Number(process.env.DSH_SE_WEB_PORT ?? 0);
const DATA_DIR = process.env.DSH_SE_DATA_DIR ?? "";
const WINDOW_FILE = DATA_DIR ? join(DATA_DIR, "detached", "window.json") : "";
/** The credential the Host minted for this window's API requests. The API route uses the host's default admission, and
 * the Host's Connection provider accepts this value as a cookie: the window cannot present DSH's own session cookie,
 * which lives in another process's profile and its private IPC. */
const API_TOKEN = process.env.DSH_SE_API_TOKEN ?? "";
/** Must match ADMISSION_COOKIE in src/host/admission.js; this file ships without that module. */
const API_COOKIE = "dsh-se-session";
/** Startup enhancement is decided by the Host: only an enabled wallpaper with the switch on launches us hidden, and
 * only while those conditions hold does closing keep the warmed renderer. There is no timer and no on-disk copy. */
const startHidden = process.env.DSH_SE_PREWARM === "1";
let keepWarm = process.env.DSH_SE_RETAIN_WARM === "1";
/** Rest a hidden warmup after 15 seconds even if its wallpaper never reports a first frame. */
const WARM_FALLBACK_MS = 15_000;
/** How often a requested presentation retries until Windows actually makes the window visible. */
const PRESENT_RETRY_MS = 50;

/** The languages this plugin draws in: a copy of src/lang.js LANGS rather than an import, because this file travels
 * into the Electron runtime where that directory is not there; test/lang-chain.test.mjs keeps the copies honest. */
const LANGS = ["zh", "en", "ja", "ko", "de", "fr", "es", "ru", "pt", "zh-hant"];

/**
 * A region-tagged code belongs to its base language; anything else is "".
 * @param {unknown} value
 * @returns {string}
 */
function normalizeLang(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, "-") : "";
  // Traditional Chinese: DSH has no switch of its own, so the codes that reach the panel are zh-TW / zh-HK /
  // zh-MO / zh-Hant, from the plugin's own override or a window URL; all four mean the one traditional table.
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(raw) && LANGS.includes("zh-hant")) return "zh-hant";
  const base = raw.split("-")[0];
  return LANGS.includes(base) ? base : "";
}

/**
 * The language the shim draws the page in, as last reported by the panel: the window has its own document and no view
 * of DSH's locale, so the page is told in its URL. Mutable because a switch arrives later as a control message, and
 * the page has to be reloaded to pick it up.
 * @type {string} one of LANGS
 */
let pageLang = normalizeLang(process.env.DSH_SE_LANG) || "zh";

/** The page the window shows: the Host's own route on loopback rather than a `loadFile` copy, because sharing an
 * origin with `/session-navigator/api` is what lets it load the panel's module and call the API with the cookie
 * installed in this profile before the window opens.
 * @returns {string} the page URL, or "" when the port is unknown */
function pageUrl() {
  if (!WEB_PORT) return "";
  return `http://127.0.0.1:${WEB_PORT}/session-navigator/api/ui?lang=${pageLang}`;
}

/**
 * Store the Host's credential in this process's own Chromium profile, scoped to the API path. The Host only accepts
 * this cookie from a Connection provider it registered, so nothing else is granted by writing it here. A failure is
 * logged and the window still opens: the Host then refuses the API requests, which the page already handles.
 * @returns {Promise<void>}
 */
async function installApiCookie() {
  if (!API_TOKEN || !WEB_PORT) return;
  try {
    await session.defaultSession.cookies.set({
      url: `http://127.0.0.1:${WEB_PORT}/`,
      name: API_COOKIE,
      value: API_TOKEN,
      path: "/session-navigator/api",
      httpOnly: true,
      sameSite: "strict",
    });
  } catch (error) {
    console.error(`session-navigator detached: could not store the API credential (${error?.message ?? error})`);
  }
}

/** Switch the page's language, reloading it when it has to change: the shim fixes its dictionary at load, so a new
 * language means a new document. Nothing else changes — same URL, same origin, and the panel keeps state in the Host.
 * @param {unknown} lang the requested language, as the panel reported it */
function applyLang(lang) {
  const next = normalizeLang(lang) || "zh";
  if (next === pageLang) return;
  pageLang = next;
  const url = pageUrl();
  if (!win || !url) return;
  win.loadURL(url).catch((error) => {
    console.error(`session-navigator detached: reload for language failed: ${error?.message ?? error}`);
  });
}

/** The colour the frame is painted before the page has drawn anything: the caption buttons are page-drawn, so this
 * only stops a white flash between the window appearing and the stylesheet loading. */
const CAPTION_FALLBACK = { color: "#232324", symbol: "#e6e6e6" };

// Hardware acceleration is on by default: the page is a dense list with a video-capable wallpaper layer, and software
// compositing made both the window and the panel feel heavier than the same page inside DSH. `DSH_SE_DISABLE_GPU=1`
// is the escape hatch for a broken driver or a remote session, where the GPU process would take the window down.
const DISABLE_GPU = process.env.DSH_SE_DISABLE_GPU === "1";
const LOG_GPU = process.env.DSH_SE_GPU_LOG === "1";
if (DISABLE_GPU) app.disableHardwareAcceleration?.();
else {
  app.commandLine.appendSwitch("enable-gpu-rasterization");
  // Chromium's blocklist is conservative about virtual GPUs (VMware SVGA, VirtualBox, some RDP adapters); without
  // this the window starts a GPU process and then composites in software anyway — the case this option exists for.
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
}

/** @type {BrowserWindow | null} */
let win = null;
/** @type {import("node:net").Socket | null} */
let control = null;
/** The Host only accepts messages after it has answered the hello. */
let controlReady = false;
/** A GPU report that arrived before the handshake finished. */
let gpuReport = null;
/** A machine reports its missing GPU once, not once per frame. */
let gpuReported = false;
/** A GPU process torn down on quit is not a driver failure. */
let quitting = false;
/** Where the one window is in its presentation lifecycle. "starting" is a normal cold start that has not painted yet:
 * it is invisible only until ready-to-show, so it must never be mistaken for a hidden warmup. "warming" was created
 * unseen for startup enhancement, "visible" has been presented, and "standby" is a closed enhanced window kept warm. */
let phase = startHidden ? "warming" : "starting";
/** @type {NodeJS.Timeout | null} */
let warmFallbackTimer = null;
/** @type {NodeJS.Timeout | null} */
let presentRetryTimer = null;

/** Hidden by policy: safe to release when startup enhancement goes away (unlike a cold start still waiting to show). */
function hiddenForPolicy() {
  return phase === "warming" || phase === "standby";
}

/** Cancel the bounded warmup safety net; it is never a retention timer. */
function clearWarmFallback() {
  if (warmFallbackTimer !== null) {
    clearTimeout(warmFallbackTimer);
    warmFallbackTimer = null;
  }
}

function clearPresentRetry() {
  if (presentRetryTimer !== null) {
    clearTimeout(presentRetryTimer);
    presentRetryTimer = null;
  }
}

/** Stop doing work while hidden: called once the warmed wallpaper reports a rendered first frame (or the fallback
 * expires). The BrowserWindow and its Chromium cache stay alive until the Host turns enhancement off or DSH exits. */
function restWarm() {
  clearWarmFallback();
  if (phase !== "warming" || !win || win.isDestroyed() || win.isVisible()) return;
  win.webContents.setBackgroundThrottling(true);
}

function armWarmFallback() {
  clearWarmFallback();
  if (phase !== "warming") return;
  warmFallbackTimer = setTimeout(() => {
    warmFallbackTimer = null;
    restWarm();
  }, WARM_FALLBACK_MS);
  warmFallbackTimer.unref?.();
}

/** A window is only presented once it is actually visible: Windows can drop a show request made while the page is
 * still loading or a hidden warmup is resuming. Presentation retries until that check succeeds, then raises and
 * focuses the window once. An ignored request neither consumes the starting phase nor leaves the explorer hidden or
 * behind the window that launched it. */
function markPresented() {
  if (!win || win.isDestroyed() || phase !== "starting" || !win.isVisible()) return false;
  clearPresentRetry();
  phase = "visible";
  send("phase", { phase });
  raiseWindow();
  return true;
}

/** Windows can deny activation to a helper the user did not start directly, leaving it behind DSH. A momentary
 * topmost toggle puts it above the foreground window; clearing the flag returns it to normal stacking without hiding it. */
function raiseWindow() {
  win.setAlwaysOnTop(true);
  win.moveTop?.();
  win.focus();
  win.setAlwaysOnTop(false);
}

function presentWindow() {
  clearPresentRetry();
  if (!win || win.isDestroyed() || phase !== "starting") return;
  const attempt = () => {
    presentRetryTimer = null;
    if (!win || win.isDestroyed() || phase !== "starting") return;
    win.show();
    if (markPresented()) return;
    // A warmed window has already consumed ready-to-show and did-finish-load while hidden; only a repeated show
    // request can present it when the first one lands before Windows accepts the window as visible.
    presentRetryTimer = setTimeout(attempt, PRESENT_RETRY_MS);
    presentRetryTimer.unref?.();
  };
  attempt();
}

/** Bring the one window to the front, reviving it from retained standby if the user already closed it. */
function showWindow() {
  if (!win || win.isDestroyed()) return;
  clearWarmFallback();
  // Back to normal unthrottled timers before it is seen. Chromium makes the document visible again here, which
  // resumes the warmed WebWallGL frame; the first frame was already rendered before the hidden warmup was rested.
  win.webContents.setBackgroundThrottling(false);
  if (win.isMinimized()) win.restore();
  // An explicit focus may arrive while warming or before the first paint. From here the window is requested by the
  // user, so it is no longer hidden by policy and a dropped show is retried instead of leaving it invisible.
  if (phase === "warming") phase = "starting";
  if (phase === "starting") {
    presentWindow();
    return;
  }
  phase = "visible";
  send("phase", { phase });
  win.show();
  raiseWindow();
}

/** The close button hides the window and keeps its rendered scene warm indefinitely while the Host still allows
 * enhancement. Chromium only reports a hidden document (and lets the page pause its WebWallGL frame) when throttling
 * is allowed, so the standby window restores that default; showing it clears the flag again. Nothing is snapshotted. */
function enterStandby() {
  if (!win || win.isDestroyed() || !keepWarm) return;
  clearPresentRetry();
  phase = "standby";
  send("phase", { phase });
  clearWarmFallback();
  win.webContents.setBackgroundThrottling(true);
  win.hide();
}

/** Remembered geometry, clamped to a visible display. @returns {{ width: number, height: number, x?: number, y?: number }} */
function initialBounds() {
  const fallback = { width: 1280, height: 820 };
  try {
    if (!WINDOW_FILE || !existsSync(WINDOW_FILE)) return fallback;
    const raw = JSON.parse(readFileSync(WINDOW_FILE, "utf8"));
    const width = Number(raw.width);
    const height = Number(raw.height);
    const x = Number(raw.x);
    const y = Number(raw.y);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 720 || height < 480) return fallback;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { width, height };
    // A window restored onto a monitor that is gone would be invisible.
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      return x >= area.x - 40 && y >= area.y - 40 && x < area.x + area.width - 80 && y < area.y + area.height - 80;
    });
    return visible ? { width, height, x, y } : { width, height };
  } catch {
    return fallback;
  }
}

/**
 * @param {string} event
 * @param {any} payload
 */
function send(event, payload) {
  if (control?.writable) {
    try {
      control.write(`${JSON.stringify({ type: event, ...payload })}\n`);
    } catch {
      /* the Host is gone; the window stays usable read-only */
    }
  }
}

/** Chromium answers with the feature set it actually enabled; a missing report (older Electron) is not evidence
 * against the GPU.
 * @param {any} status
 * @returns {boolean} */
function gpuUsable(status) {
  const compositing = typeof status?.gpu_compositing === "string" ? status.gpu_compositing : "";
  return compositing === "" || compositing.startsWith("enabled");
}

/** Tell the Host that this machine cannot use the GPU: the settings page owns the switch, so the helper reports the
 * fact and the Host remembers it for the next launch. Queued until `hello-ok` — earlier it would look like an
 * unauthenticated client and the Host would drop the connection.
 * @param {string} reason
 * @param {any} [status] */
function reportGpu(reason, status) {
  if (DISABLE_GPU || gpuReported) return;
  gpuReported = true;
  gpuReport = { available: false, reason, status: status ?? null };
  if (!controlReady) return;
  send("gpu", gpuReport);
  gpuReport = null;
}

/** Run `fn` at most once per `ms`, trailing edge: a resize fires dozens of events per second, and writing the geometry
 * (plus posting it to the Host) on each would turn a drag into a disk-thrashing loop.
 * @param {() => void} fn
 * @param {number} ms
 * @returns {() => void} */
function throttle(fn, ms) {
  let timer = null;
  return () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        fn();
      } catch {
        /* geometry memory is a convenience */
      }
    }, ms);
    timer.unref?.();
  };
}

function persistBounds() {
  if (!win || win.isDestroyed() || !WINDOW_FILE) return;
  try {
    mkdirSync(join(WINDOW_FILE, ".."), { recursive: true });
    writeFileSync(WINDOW_FILE, `${JSON.stringify(win.getBounds(), null, 2)}\n`, "utf8");
  } catch {
    /* geometry memory is a convenience */
  }
}

function connectControl() {
  if (!PORT) return;
  controlReady = false;
  const socket = createConnection({ host: "127.0.0.1", port: PORT });
  control = socket;
  socket.setEncoding("utf8");
  socket.write(`${JSON.stringify({ type: "hello", token: TOKEN, pid: process.pid })}\n`);

  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      if (!part.trim()) continue;
      let message;
      try {
        message = JSON.parse(part);
      } catch {
        continue;
      }
      if (message.type === "focus" && win) {
        showWindow();
      } else if (message.type === "close") {
        quitting = true;
        app.quit();
      } else if (message.type === "lang") {
        applyLang(message.lang);
      } else if (message.type === "retain") {
        keepWarm = message.enabled === true;
        // Only a hidden warmup or a retained standby is released here. A normal cold start is still `starting` until
        // its first paint and a presented window belongs to the user: neither is closed from under them. The next
        // user close of a visible window exits normally because the retention condition is already false.
        if (!keepWarm && hiddenForPolicy()) {
          quitting = true;
          app.quit();
        }
      } else if (message.type === "hello-ok") {
        controlReady = true;
        send("phase", { phase });
        if (gpuReport) {
          send("gpu", gpuReport);
          gpuReport = null;
        }
      }
    }
  });
  const lost = () => {
    if (control === socket) {
      control = null;
      controlReady = false;
    }
    // A visible window remains usable on its own. A hidden warmup without its Host has no one to release it and
    // would keep the Chromium profile and runtime locked forever, so it exits.
    if (!quitting && hiddenForPolicy()) {
      quitting = true;
      app.quit();
    }
  };
  socket.on("error", lost);
  socket.on("close", lost);

  const heartbeat = setInterval(() => send("ping", {}), 20_000);
  heartbeat.unref?.();
}

function createWindow() {
  const bounds = initialBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 720,
    minHeight: 480,
    show: false,
    // The taskbar and Alt-Tab entry must not be Electron's atom, which reads as "some Electron app": the plugin's own
    // folder mark, shipped as a PNG, keeps the window identifiable without a build step.
    icon: join(__dirname, "..", "..", "assets", "icon.png"),
    // Frameless: the page draws its own title bar, the tab strip is the drag region, and the three controls come from
    // the page too (`mountCaption` in shim.js) rather than from Electron's `titleBarOverlay` — that overlay is native
    // chrome, cannot read the panel's tokens, and refused to paint at all here while still reporting itself visible.
    frame: false,
    // Opaque: a transparent window is not composited with the rounding and shadow of a normal one, and this value is
    // only ever seen if the page fails to load at all.
    backgroundColor: CAPTION_FALLBACK.color,
    webPreferences: {
      // The page and the API share an origin and the API cookie is HttpOnly in this profile, so the preload carries
      // no API access and no credential.
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The page fetches its module and the API on loopback only, so network access is limited to 127.0.0.1.
      webSecurity: true,
      // This window is a monitor: opened, left in the background, read later. Chromium throttles timers in a hidden
      // page — the 1 s status pull collapses to about a call a minute — so throttling is off for this window alone
      // (the panel runs inside the DSH page and keeps the browser's normal behaviour).
      backgroundThrottling: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    // A popup is still a new OS window this helper does not manage: send real links to the browser, refuse the rest.
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // The window stays on the page it was opened with: links go to the user's browser, navigation away is refused, and
  // within the page's own origin is allowed — that is what a reload does.
  win.webContents.on("will-navigate", (event, url) => {
    if (WEB_PORT && url.startsWith(`http://127.0.0.1:${WEB_PORT}/`)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  // A window that never paints would stay invisible forever: `ready-to-show` is the normal path, and the timer is the
  // fallback for a renderer that failed to paint at all (a page syntax error, no GPU, a Host that is not answering).
  win.once("ready-to-show", () => {
    presentWindow();
  });
  const showTimer = setTimeout(() => {
    if (phase === "starting" && win && !win.isDestroyed()) presentWindow();
  }, 2500);
  showTimer.unref?.();
  win.webContents.on("did-finish-load", () => {
    sendPower();
    if (phase === "starting" && win && !win.isDestroyed()) presentWindow();
  });
  win.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error(`session-navigator detached: page failed to load (${code} ${description}) ${url}`);
  });
  // The renderer's own errors are the only signal a broken page gives; without this a thrown error is an empty window.
  win.webContents.on("console-message", (_event, level, message, line, source) => {
    if (level >= 2) console.error(`session-navigator detached: ${source}:${line} ${message}`);
  });
  const persistBoundsLater = throttle(persistBounds, 500);
  win.on("resize", persistBoundsLater);
  win.on("move", persistBoundsLater);
  win.on("close", (event) => {
    persistBounds();
    // A user close is a request to put the monitor away, not to throw away the renderer it already warmed. Quit paths
    // (the Host's close command, plugin shutdown, enhancement disabled) set `quitting` first and pass straight through.
    if (quitting || !keepWarm) return;
    event.preventDefault();
    enterStandby();
  });
  win.on("closed", () => {
    clearWarmFallback();
    clearPresentRetry();
    win = null;
    send("closed", {});
    app.quit();
  });
  // A renderer that crashed leaves a window that cannot draw or answer commands. Quit it so the Host can cold-start a
  // healthy one on the next Open, rather than retaining an unusable window in standby.
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error(`session-navigator detached: renderer gone (${details?.reason ?? "unknown"})`);
    quitting = true;
    app.quit();
  });

  // The window is the explorer, not the DSH app: it loads the Host's page, which is the plugin's module on the
  // plugin's origin, so it cannot show a second DSH.
  const url = pageUrl();
  if (!url) {
    console.error("session-navigator detached: the Host port is unknown, so there is no page to load");
    return;
  }
  win.loadURL(url).catch((error) => {
    console.error(`session-navigator detached: page failed to load: ${error?.message ?? error}`);
  });
  if (phase === "warming") armWarmFallback();
}

/** Tell the wallpaper layer whether the machine is running on battery, so it can pause moving wallpapers. */
function sendPower() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send("se:power", powerMonitor.isOnBatteryPower() === true);
}

/** The window's own three controls, and nothing else: the page draws the buttons (shim.js `mountCaption`) so they look
 * like the rest of the panel in either theme, and this side performs the action and reports the resulting maximised
 * state, which is what the middle glyph follows. */
ipcMain.handle("se:window", (_event, action) => {
  if (!win) return null;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  } else if (action === "close") win.close();
  else if (action === "focus") showWindow();
  return { maximized: win.isMaximized() };
});

/** The wallpaper layer reports its first rendered frame here. Only the loaded page may signal, and a signal arriving
 * after the user brought the window forward (or from an old document) cannot put it back to sleep. */
ipcMain.on("se:warm", (event) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
  restWarm();
});


// The detached window is a monitor and has to keep asking while it is not focused. `backgroundThrottling: false`
// covers the page's own timers; these two cover the process-level scheduling the renderer sits under, which the page
// cannot reach from JavaScript.
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

// A GPU process that dies is otherwise just a window that stops repainting: one Host log line tells a driver problem
// from a page problem, and the `DSH_SE_DISABLE_GPU=1` fallback is documented in docs/component.md.
app.on("before-quit", () => {
  quitting = true;
  clearWarmFallback();
  clearPresentRetry();
});
// Windows can end the session without a menu quit; never intercept that close as standby.
app.on("session-end", () => {
  quitting = true;
  clearWarmFallback();
  clearPresentRetry();
});
app.on("child-process-gone", (_event, details) => {
  if (details?.type === "GPU") {
    console.error(`session-navigator detached: gpu process gone (${details.reason ?? "unknown"})`);
    if (!quitting) reportGpu(`gpu-process-${details.reason ?? "gone"}`);
  }
});

app.whenReady().then(async () => {
  // The page comes from the Host on loopback, and no other origin may share its session: local assets, devtools and
  // loopback pass; everything else is cancelled before it leaves.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const allowed =
      url.startsWith("file://") ||
      url.startsWith("devtools://") ||
      url.startsWith("blob:") ||
      url.startsWith("data:") ||
      /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
    callback({ cancel: !allowed });
  });
  // Before the page exists: every request it makes to the Host must present this cookie.
  await installApiCookie();
  connectControl();
  createWindow();
  powerMonitor.on("on-battery", sendPower);
  powerMonitor.on("on-ac", sendPower);
  if (!DISABLE_GPU) {
    // `getGPUFeatureStatus()` reports what Chromium decided, not what it was asked for; a few seconds makes the answer
    // about this machine rather than about a process that has not started.
    setTimeout(() => {
      let status = null;
      try {
        status = app.getGPUFeatureStatus();
      } catch {
        return;
      }
      if (LOG_GPU) console.log(`session-navigator detached: gpu ${JSON.stringify(status)}`);
      if (!gpuUsable(status)) {
        console.error(`session-navigator detached: gpu unusable (${status?.gpu_compositing ?? "unknown"}); asking for software rendering`);
        reportGpu("feature-status", status);
      }
    }, 3000).unref?.();
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());
