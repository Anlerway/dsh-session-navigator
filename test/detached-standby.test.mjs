/**
 * Startup enhancement has two different kinds of hidden window: an on-demand helper that should show and exit on
 * close as before, and a Host-owned prewarm that starts unseen, rests after its wallpaper is warm, and retains the
 * same renderer after the user closes it. Drive the real main script against a small Electron stand-in.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/detached/main.cjs", import.meta.url), "utf8");
const preloadSource = readFileSync(new URL("../src/detached/preload.cjs", import.meta.url), "utf8");
const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));

/** @param {Record<string, string>} [extraEnv] */
function boot(extraEnv = {}) {
  const app = Object.assign(new EventEmitter(), {
    commandLine: { appendSwitch() {} },
    quitCalls: 0,
    whenReady: () => Promise.resolve(),
    getGPUFeatureStatus: () => ({ gpu_compositing: "enabled" }),
    disableHardwareAcceleration() {},
    quit() { app.quitCalls += 1; },
  });
  const handlers = new Map();
  const listeners = new Map();
  const powerMonitor = Object.assign(new EventEmitter(), {
    battery: false,
    isOnBatteryPower() { return this.battery; },
  });
  /** @param {string} name @param {Function} fn */
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => listeners.set(name, fn) };
  const windows = [];
  /** Every cookie the helper asks Electron to store, and how many windows existed at that moment. */
  const cookies = [];
  class WebContents extends EventEmitter {
    /** @type {boolean[]} */
    throttling = [];
    sent = [];
    /** @param {boolean} allowed */
    setBackgroundThrottling(allowed) { this.throttling.push(allowed); }
    setWindowOpenHandler() {}
    send(channel, ...args) { this.sent.push([channel, ...args]); }
  }
  class BrowserWindow extends EventEmitter {
    /** @param {any} options */
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new WebContents();
      this.visible = false;
      // A real cold window may reject show() until its renderer is ready. Tests can drop this to reproduce that.
      this.readyForShow = true;
      this.destroyed = false;
      this.focusCalls = 0;
      this.moveTopCalls = 0;
      this.alwaysOnTop = false;
      this.alwaysOnTopCalls = [];
      this.raiseLog = [];
      windows.push(this);
    }
    loadURL() { return Promise.resolve(); }
    show() { if (this.readyForShow) this.visible = true; }
    hide() { this.visible = false; }
    focus() { this.focusCalls += 1; this.raiseLog.push(`focus:${this.alwaysOnTop}`); }
    moveTop() { this.moveTopCalls += 1; this.raiseLog.push(`moveTop:${this.alwaysOnTop}`); }
    setAlwaysOnTop(flag) { this.alwaysOnTop = flag; this.alwaysOnTopCalls.push(flag); }
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    restore() {}
    minimize() {}
    maximize() {}
    unmaximize() {}
    getBounds() { return { x: 0, y: 0, width: 1280, height: 820 }; }
    /** A native close: the main script may preventDefault and hide instead. */
    close() {
      let prevented = false;
      this.emit("close", { preventDefault() { prevented = true; } });
      if (!prevented) {
        this.destroyed = true;
        this.visible = false;
        this.emit("closed");
      }
    }
    static getAllWindows() { return windows.filter((window) => !window.destroyed); }
  }
  const electron = {
    app,
    BrowserWindow,
    ipcMain,
    powerMonitor,
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    shell: { openExternal() {} },
    session: {
      defaultSession: {
        webRequest: { onBeforeRequest() {} },
        cookies: {
          set(details) {
            cookies.push({ ...details, windowsAtSet: windows.length });
            return Promise.resolve();
          },
        },
      },
    },
  };
  const env = { DSH_SE_WEB_PORT: "56851", ...extraEnv };
  const sandboxRequire = (id) => id === "electron" ? electron : require(id);
  runInNewContext(source, { require: sandboxRequire, process: { env, pid: 1234 }, console: { log() {}, error() {} }, setTimeout, clearTimeout, setInterval, clearInterval, URL, Map, Number, String, JSON, Object, Error, __dirname: "C:\\helper" }, { filename: "main.cjs" });
  /** @param {string} action */
  const invoke = (action) => handlers.get("se:window")({}, action);
  /** @param {any} sender */
  const warm = (sender) => listeners.get("se:warm")({ sender });
  return { app, windows, cookies, invoke, handlers, listeners, warm, powerMonitor };
}

/** Boot the real helper with a loopback control server, so a test can send it the Host's retain/focus messages. */
async function bootControlled(extraEnv = {}) {
  /** @type {import("node:net").Socket[]} */
  const sockets = [];
  /** @type {any[]} */
  const received = [];
  const buffers = new WeakMap();
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      const parts = `${buffers.get(socket) ?? ""}${chunk}`.split("\n");
      buffers.set(socket, parts.pop() ?? "");
      for (const part of parts) {
        if (!part.trim()) continue;
        try { received.push(JSON.parse(part)); } catch {}
      }
    });
    socket.on("error", () => {});
    sockets.push(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const h = boot({ DSH_SE_HELPER_PORT: String(port), DSH_SE_HELPER_TOKEN: "test-token", ...extraEnv });
  /** @param {any} message */
  const send = async (message) => {
    const deadline = Date.now() + 2000;
    while (sockets.length === 0) {
      if (Date.now() > deadline) throw new Error("the helper never connected to the control server");
      await sleep(5);
    }
    sockets[0].write(`${JSON.stringify(message)}\n`);
    await sleep(20);
  };
  return {
    ...h,
    received,
    send,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("without startup enhancement a normal helper shows on load and closing exits without retaining", async () => {
  const { app, windows } = boot();
  await sleep(0);
  assert.equal(windows.length, 1);
  const win = windows[0];
  assert.equal(win.options.webPreferences.backgroundThrottling, false);
  win.emit("ready-to-show");
  assert.equal(win.isVisible(), true);
  win.close();
  assert.equal(win.isDestroyed(), true);
  assert.equal(app.quitCalls, 1);
  assert.deepEqual(win.webContents.throttling, []);
});

test("the helper stores the Host's credential as an HttpOnly API cookie before the first window", async () => {
  const token = "0123456789abcdef0123456789abcdef0123456789abcdef";
  const { windows, cookies } = boot({ DSH_SE_API_TOKEN: token });
  await sleep(0);
  assert.equal(windows.length, 1);
  assert.deepEqual(cookies, [
    {
      url: "http://127.0.0.1:56851/",
      name: "dsh-se-session",
      value: token,
      path: "/session-navigator/api",
      httpOnly: true,
      sameSite: "strict",
      windowsAtSet: 0,
    },
  ]);
});

test("without a Host-minted credential the helper writes no API cookie", async () => {
  const { windows, cookies } = boot();
  await sleep(0);
  assert.equal(windows.length, 1);
  assert.deepEqual(cookies, []);
});

test("an enhanced prewarm stays hidden, rests after its first frame, and opens the very same warmed renderer", async () => {
  const { app, windows, invoke, warm } = boot({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  await sleep(0);
  const win = windows[0];
  assert.equal(win.options.show, false);
  assert.equal(win.options.webPreferences.backgroundThrottling, false, "warm up at full speed first");
  win.emit("ready-to-show");
  win.emit("show");
  assert.equal(win.isVisible(), false, "a prewarm must never flash on screen before it is requested");
  assert.deepEqual(win.webContents.throttling, []);

  warm({}); // a message from an unrelated sender is ignored
  assert.deepEqual(win.webContents.throttling, []);
  warm(win.webContents);
  assert.deepEqual(win.webContents.throttling, [true], "Chromium may pause the hidden animated wallpaper after it is warm");
  assert.equal(app.quitCalls, 0, "resting is not an exit: the renderer stays retained with no timer");

  await sleep(35);
  assert.equal(app.quitCalls, 0);
  assert.equal(win.isDestroyed(), false);
  const focused = invoke("focus");
  assert.equal(focused.maximized, false);
  assert.equal(windows.length, 1);
  assert.equal(win.isVisible(), true);
  assert.equal(win.focusCalls, 1);
  assert.deepEqual(win.raiseLog, ["moveTop:true", "focus:true"], "the explorer is raised while temporarily topmost");
  assert.deepEqual(win.alwaysOnTopCalls, [true, false], "normal stacking is restored after the raise");
  assert.equal(win.alwaysOnTop, false);
  assert.deepEqual(win.webContents.throttling, [true, false], "opening resumes the already warm wallpaper");

  warm(win.webContents);
  assert.deepEqual(win.webContents.throttling, [true, false], "a late warm hint cannot sleep a visible window");
  win.close();
  assert.equal(win.isDestroyed(), false, "closing while enhancement is active retains the warmed renderer");
  assert.equal(win.isVisible(), false);
  assert.equal(app.quitCalls, 0);
  assert.deepEqual(win.webContents.throttling, [true, false, true]);
  invoke("focus");
  assert.equal(win.isVisible(), true);
  assert.equal(win.focusCalls, 2);
  assert.deepEqual(win.alwaysOnTopCalls, [true, false, true, false], "reviving from standby raises it again without staying topmost");
  assert.equal(windows.length, 1);
  assert.deepEqual(win.webContents.throttling, [true, false, true, false]);
});

test("an unopened prewarm has a bounded warmup safety net but no retention expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { app, windows } = boot({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  await sleep(0);
  const win = windows[0];
  assert.deepEqual(win.webContents.throttling, []);
  t.mock.timers.tick(15_000);
  assert.deepEqual(win.webContents.throttling, [true], "a page that never signals is rested by the safety net");
  assert.equal(app.quitCalls, 0);
  assert.equal(win.isDestroyed(), false);
});

test("a renderer crash quits the helper instead of retaining a window that cannot draw", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: "1" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.emit("ready-to-show");
    h.warm(win.webContents);
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.equal(h.app.quitCalls, 1);
  } finally {
    await h.close();
  }
});

test("a warm helper exits when the Host connection is lost, while a visible window keeps running", async () => {
  const warm = await bootControlled({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  await sleep(0);
  await warm.close();
  await sleep(30);
  assert.equal(warm.app.quitCalls, 1);

  const visible = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: "1" });
  await sleep(0);
  const win = visible.windows[0];
  win.emit("ready-to-show");
  await visible.close();
  await sleep(30);
  assert.equal(visible.app.quitCalls, 0);
  assert.equal(win.isDestroyed(), false);
  assert.equal(win.isVisible(), true);
  visible.app.emit("before-quit");
  win.close();
  assert.equal(win.isDestroyed(), true);
  assert.equal(visible.app.quitCalls, 1);
});

test("real application quits always pass through retained standby", async () => {
  const explicit = boot({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  await sleep(0);
  const kept = explicit.windows[0];
  explicit.invoke("focus");
  explicit.app.emit("before-quit");
  kept.close();
  assert.equal(kept.isDestroyed(), true);
  assert.equal(explicit.app.quitCalls, 1);
});

test("a normal cold start before ready-to-show is not released by retain(false) and still shows", async () => {
  for (const retain of ["0", "1"]) {
    const h = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: retain });
    try {
      await sleep(0);
      const win = h.windows[0];
      assert.equal(win.isVisible(), false, "the window exists but has not painted yet");
      await h.send({ type: "retain", enabled: false });
      assert.equal(h.app.quitCalls, 0, "a cold start waiting for its first paint is not a hidden warmup");
      assert.equal(win.isDestroyed(), false);
      win.emit("ready-to-show");
      assert.equal(win.isVisible(), true, "the normal show path still completes");
      win.close();
      assert.equal(win.isDestroyed(), true);
      assert.equal(h.app.quitCalls, 1, "once the user closes it, nothing is retained");
    } finally {
      await h.close();
    }
  }
});

test("a cold start whose early show is dropped still presents in front at ready-to-show", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: "0" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.readyForShow = false;
    win.emit("did-finish-load");
    await sleep(20);
    assert.equal(win.isVisible(), false, "the dropped native show does not make the renderer visible");
    assert.equal(win.focusCalls, 0, "an invisible cold start must not pretend to be in front");
    assert.equal(h.received.some((message) => message.type === "phase" && message.phase === "visible"), false, "a dropped show does not consume the starting phase");

    win.readyForShow = true;
    win.emit("ready-to-show");
    await sleep(20);
    assert.equal(win.isVisible(), true, "ready-to-show retries the first presentation");
    assert.equal(win.focusCalls, 1, "the presented explorer is focused in front exactly once");
    assert.equal(win.moveTopCalls, 1, "the explorer is raised above the DSH window that launched it");
    assert.equal(h.received.filter((message) => message.type === "phase" && message.phase === "visible").length, 1, "the Host hears visible only after the window really is visible");
    win.emit("ready-to-show");
    assert.equal(win.focusCalls, 1, "a late ready signal does not steal focus again");
    assert.equal(win.moveTopCalls, 1, "a late ready signal does not reorder windows again");
    win.close();
    assert.equal(win.isDestroyed(), true);
    assert.equal(h.app.quitCalls, 1);
  } finally {
    await h.close();
  }
});

test("an explicit focus before ready-to-show keeps retrying instead of consuming the cold start", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: "0" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.readyForShow = false;
    assert.equal(h.invoke("focus").maximized, false);
    await sleep(20);
    assert.equal(win.isVisible(), false);
    assert.equal(h.received.some((message) => message.type === "phase" && message.phase === "visible"), false);
    assert.equal(h.app.quitCalls, 0, "an early focus request does not turn a cold start into standby");

    win.readyForShow = true;
    win.emit("ready-to-show");
    await sleep(20);
    assert.equal(win.isVisible(), true);
    assert.equal(win.focusCalls, 1);
    assert.equal(win.moveTopCalls, 1);
    assert.equal(h.received.filter((message) => message.type === "phase" && message.phase === "visible").length, 1);
    win.close();
    assert.equal(h.app.quitCalls, 1);
  } finally {
    await h.close();
  }
});

test("an open while warming retries a dropped first show even after ready-to-show was consumed hidden", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.readyForShow = false;
    win.emit("ready-to-show");
    assert.equal(h.invoke("focus").maximized, false);
    await sleep(80);
    assert.equal(win.isVisible(), false, "the hidden warmup still consumed its one ready signal");
    assert.equal(win.focusCalls, 0, "a dropped show must not pretend to be in front");
    assert.equal(win.moveTopCalls, 0);
    assert.equal(h.received.some((message) => message.type === "phase" && message.phase === "visible"), false);

    win.readyForShow = true;
    await sleep(120);
    assert.equal(win.isVisible(), true, "a later retry presents the warmed renderer without another ready-to-show");
    assert.equal(win.focusCalls, 1, "focus is applied once, after the window is really visible");
    assert.equal(win.moveTopCalls, 1);
    assert.equal(h.received.filter((message) => message.type === "phase" && message.phase === "visible").length, 1);
    await sleep(120);
    assert.equal(win.focusCalls, 1, "retrying stops once the presentation succeeds");
    assert.equal(win.moveTopCalls, 1);
    win.close();
    assert.equal(win.isDestroyed(), false, "an enhanced window still enters standby when the user closes it");
    assert.equal(win.isVisible(), false);
  } finally {
    await h.close();
  }
});

test("a hidden warmup that has never been presented is released by retain(false)", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.emit("ready-to-show");
    assert.equal(win.isVisible(), false, "a warmup ignores ready-to-show");
    await h.send({ type: "retain", enabled: false });
    assert.equal(h.app.quitCalls, 1, "turning enhancement off releases the unseen warmup");
  } finally {
    await h.close();
  }
});

test("retain(false) releases a retained standby window", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "1", DSH_SE_RETAIN_WARM: "1" });
  try {
    await sleep(0);
    const win = h.windows[0];
    h.invoke("focus");
    assert.equal(win.isVisible(), true);
    win.close();
    assert.equal(win.isDestroyed(), false);
    assert.equal(win.isVisible(), false, "a user close keeps the enhanced renderer hidden in standby");
    assert.equal(h.app.quitCalls, 0);
    await h.send({ type: "retain", enabled: false });
    assert.equal(h.app.quitCalls, 1, "the standby renderer is released when enhancement goes away");
  } finally {
    await h.close();
  }
});

test("retain(false) leaves a visible window alone and only its next user close exits", async () => {
  const h = await bootControlled({ DSH_SE_PREWARM: "0", DSH_SE_RETAIN_WARM: "1" });
  try {
    await sleep(0);
    const win = h.windows[0];
    win.emit("ready-to-show");
    assert.equal(win.isVisible(), true);
    await h.send({ type: "retain", enabled: false });
    assert.equal(h.app.quitCalls, 0, "a window the user can see is never closed from under them");
    assert.equal(win.isDestroyed(), false);
    assert.equal(win.isVisible(), true);
    win.close();
    assert.equal(win.isDestroyed(), true, "with retention off the next ordinary close exits");
    assert.equal(h.app.quitCalls, 1);
  } finally {
    await h.close();
  }
});

test("the helper reports battery power on load and whenever the machine plugs in or unplugs", async () => {
  const { windows, powerMonitor } = boot();
  await sleep(0);
  const win = windows[0];
  powerMonitor.battery = true;
  win.webContents.emit("did-finish-load");
  assert.deepEqual(win.webContents.sent, [["se:power", true]]);
  powerMonitor.battery = false;
  powerMonitor.emit("on-ac");
  assert.deepEqual(win.webContents.sent.at(-1), ["se:power", false]);
  powerMonitor.battery = true;
  powerMonitor.emit("on-battery");
  assert.deepEqual(win.webContents.sent.at(-1), ["se:power", true]);
  assert.equal(win.webContents.sent.length, 3);
  win.destroyed = true;
  powerMonitor.emit("on-ac");
  assert.equal(win.webContents.sent.length, 3, "a gone window receives nothing");
});

test("the preload caches the power state and replays it to the wallpaper listener", () => {
  let receive;
  const exposed = {};
  const ipcRenderer = {
    on(name, handler) { if (name === "se:power") receive = handler; },
    invoke: () => Promise.resolve(),
    send() {},
  };
  const contextBridge = { exposeInMainWorld(name, value) { exposed[name] = value; } };
  runInNewContext(preloadSource, { require: (id) => (id === "electron" ? { contextBridge, ipcRenderer } : require(id)) }, { filename: "preload.cjs" });
  assert.equal(typeof receive, "function");
  const seen = [];
  exposed.se.power(null);
  exposed.se.power((value) => seen.push(value));
  assert.deepEqual(seen, [], "nothing is reported before the helper answers");
  receive({}, true);
  assert.deepEqual(seen, [true]);
  const later = [];
  exposed.se.power((value) => later.push(value));
  assert.deepEqual(later, [true], "a listener attached later gets the cached state at once");
  exposed.se.power("not a function");
  receive({}, false);
  assert.deepEqual(seen, [true], "a replaced listener is no longer called");
  assert.deepEqual(later, [true, false]);
  receive({}, "yes");
  assert.deepEqual(later, [true, false, false], "only a real boolean true counts as battery power");
});
