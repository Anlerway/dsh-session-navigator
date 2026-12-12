/**
 * dsh-session-navigator — the Electron helper's main process, running *inside* the downloaded browser component, not
 * inside DSH. One window, no Node integration, no remote content: the page is the Host's own explorer route on
 * loopback, the same module the in-app panel runs, and the token stays in the preload. Shipped as a CommonJS main.
 */

const { app, BrowserWindow, ipcMain, screen, shell, session } = require("electron");
const { join } = require("node:path");
const { existsSync, readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { createConnection } = require("node:net");

const TOKEN = process.env.DSH_SE_HELPER_TOKEN ?? "";
const PORT = Number(process.env.DSH_SE_HELPER_PORT ?? 0);
const WEB_PORT = Number(process.env.DSH_SE_WEB_PORT ?? 0);
const DATA_DIR = process.env.DSH_SE_DATA_DIR ?? "";
const WINDOW_FILE = DATA_DIR ? join(DATA_DIR, "detached", "window.json") : "";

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
 * origin with `/session-navigator/api` is what lets it load the panel's module and call the API without a token.
 * @returns {string} the page URL, or "" when the port is unknown */
function pageUrl() {
  if (!WEB_PORT) return "";
  return `http://127.0.0.1:${WEB_PORT}/session-navigator/api/ui?lang=${pageLang}`;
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
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      } else if (message.type === "close") {
        app.quit();
      } else if (message.type === "lang") {
        applyLang(message.lang);
      } else if (message.type === "hello-ok") {
        controlReady = true;
        if (gpuReport) {
          send("gpu", gpuReport);
          gpuReport = null;
        }
      }
    }
  });
  socket.on("error", () => {
    control = null;
    controlReady = false;
  });
  socket.on("close", () => {
    control = null;
    controlReady = false;
  });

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
      // The page and the API share an origin, so the preload carries no API access and no helper token.
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The preload attaches the Host token to API requests, so the page needs network access to 127.0.0.1 only.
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
  win.once("ready-to-show", () => win?.show());
  const showTimer = setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();
  }, 2500);
  showTimer.unref?.();
  win.webContents.on("did-finish-load", () => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();
  });
  win.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error(`session-navigator detached: page failed to load (${code} ${description}) ${url}`);
  });
  // The renderer's own errors are the only signal a broken page gives; without this a thrown error is an empty window.
  win.webContents.on("console-message", (_event, level, message, line, source) => {
    if (level >= 2) console.error(`session-navigator detached: ${source}:${line} ${message}`);
  });
  // The Host owns the remembered geometry but can only learn it if this process reports it: `bounds` was wired into
  // the launcher from the start and nothing ever sent it, so every reopen landed on the fallback size.
  const reportBounds = throttle(() => {
    if (win && !win.isDestroyed() && !win.isMinimized() && !win.isMaximized()) {
      send("bounds", { bounds: win.getBounds() });
    }
  }, 500);
  win.on("resize", reportBounds);
  win.on("move", reportBounds);
  win.on("close", () => {
    persistBounds();
    if (win && !win.isDestroyed() && !win.isMinimized() && !win.isMaximized()) {
      send("bounds", { bounds: win.getBounds() });
    }
  });
  win.on("closed", () => {
    win = null;
    send("closed", {});
    app.quit();
  });
  // A renderer that crashed or was reloaded leaves a window that exists but cannot hear commands; a log line is the
  // only signal the Host ever gets.
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error(`session-navigator detached: renderer gone (${details?.reason ?? "unknown"})`);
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
  else if (action === "focus") {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return { maximized: win.isMaximized() };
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
});
app.on("child-process-gone", (_event, details) => {
  if (details?.type === "GPU") {
    console.error(`session-navigator detached: gpu process gone (${details.reason ?? "unknown"})`);
    if (!quitting) reportGpu(`gpu-process-${details.reason ?? "gone"}`);
  }
});

app.whenReady().then(() => {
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
  connectControl();
  createWindow();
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
