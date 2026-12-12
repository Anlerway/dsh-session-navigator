/**
 * dsh-session-navigator — the detached-window helper processes: launcher.js is the Host-side lifecycle (spawn,
 * retry, focus, close, env, the `node:net` control channel), main.cjs runs inside the downloaded Electron runtime
 * and owns the BrowserWindow. `ELECTRON_RUN_AS_NODE` is the trap: inherited from DSH it leaves a plain Node child.
 */

import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { installHelperApp, writeHelperApp } from "../component/install.js";
import { normalizeLang } from "../lang.js";

/** Retry delays for a crashing helper, in milliseconds. */
const RETRY_DELAYS_MS = [1000, 3000, 8000];

/** The Chromium profile directory for one DSH profile: a dedicated `--user-data-dir` is mandatory, or the helper
 * fights the main app's single-instance lock.
 * @param {string} dataDir
 * @param {string} profileKey
 * @returns {string} */
function helperProfileDir(dataDir, profileKey) {
  const id = createHash("sha256").update(profileKey).digest("hex").slice(0, 16);
  return join(dataDir, "detached", "chromium", id);
}

/** What a profile directory is called: the first 16 hex digits of a sha256. */
const PROFILE_NAME = /^[0-9a-f]{16}$/;

/**
 * Remove the profiles an earlier profile key left behind: the directory name is the hash of the key, so a changed
 * key leaves tens of megabytes of Chromium cache under the current root that nothing will ever open again, and
 * the launch that knows the key sweeps its siblings instead. Only names shaped like a profile are candidates.
 * @param {string} root the `detached/chromium` directory
 * @param {string} keep the profile this launch is about to use
 * @returns {Promise<number>} how many directories were removed
 */
export async function sweepStaleProfiles(root, keep) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    // No root yet, which is what a first launch looks like.
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keep || !PROFILE_NAME.test(entry.name)) continue;
    try {
      await rm(join(root, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch {
      /* a window from the older build still holds it; the next launch retries */
    }
  }
  return removed;
}

/**
 * @param {string[]} lines
 * @returns {string[]} the lines that are safe to log
 */
function redactLines(lines) {
  return lines.filter((line) => line.trim() !== "" && !/token=|api[_-]?key|authorization|Bearer\s/i.test(line));
}

/**
 * Create the detached-window controller.
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.helperMain absolute path to main.cjs (inside the component); handed over as
 *   `DSH_SE_HELPER_MAIN`, because the app Electron starts lives inside the runtime and cannot know the install path
 * @param {() => Promise<{ binary: string, ready: boolean, appDir?: string | null }>} options.runtime `appDir` is set
 *   only for a runtime borrowed from another plugin: it names the app directory to pass as the first argument,
 *   because a borrowed tree's own `resources` must stay untouched
 * @param {() => number} options.webPort
 * @param {() => Promise<boolean>} [options.hardwareAcceleration] whether the detached window may use the GPU; read
 *   before every launch, since the switch is stored in settings and only applies to the next window
 * @param {(report: { available?: boolean, reason?: string, status?: any }) => void} [options.onGpu]
 *   called when the helper proves the GPU cannot be used
 * @param {(level: string, message: string) => void} [options.log]
 * @param {string} [options.profileKey]
 * @returns {object}
 */
export function createDetachedController(options) {
  const log = options.log ?? (() => {});
  const token = randomBytes(24).toString("hex");
  const profileKey = options.profileKey ?? "default";
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  /** @type {import("node:net").Server | null} */
  let server = null;
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  let port = 0;
  let failures = 0;
  let retryTimer = null;
  let stopped = false;
  /** Set when the window closed itself: `close` is only a *request*, and the exit a moment later must not be read as a crash and respawned. */
  let closedByUser = false;
  /**
   * The language the window should draw in, as last reported by the panel: a detached window cannot see DSH's
   * locale, so the answer rides in the open request and then in the helper's env. Kept here because a language
   * switch has to reach a window already on screen, which is a control message rather than a launch.
   * @type {"zh" | "en"}
   */
  let lang = "zh";

  /** Open the control socket on 127.0.0.1:0 — an ephemeral port handed to the helper through the environment, never written to disk.
   * @returns {Promise<{ port: number, token: string }>} */
  async function bind() {
    if (server) return { port, token };
    server = createServer((socket) => accept(socket));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("detached: control socket has no port");
    port = address.port;
    return { port, token };
  }

  /** @param {import("node:net").Socket} socket */
  function accept(socket) {
    socket.setEncoding("utf8");
    let authed = false;
    let buffer = "";
    const timer = setTimeout(() => {
      if (!authed) socket.destroy();
    }, 5000);
    timer.unref?.();

    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 1_000_000) {
        socket.destroy();
        return;
      }
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (!part.trim()) continue;
        let message;
        try {
          message = JSON.parse(part);
        } catch {
          socket.destroy();
          return;
        }
        if (!authed) {
          if (!tokenMatches(message?.token)) {
            socket.destroy();
            return;
          }
          authed = true;
          clearTimeout(timer);
          sockets.add(socket);
          socket.write(`${JSON.stringify({ type: "hello-ok" })}\n`);
          continue;
        }
        if (message?.type === "ping") socket.write(`${JSON.stringify({ type: "pong" })}\n`);
        else if (message?.type === "bounds") rememberBounds(message.bounds).catch(() => {});
        else if (message?.type === "gpu") {
          log(
            message.available === false ? "warn" : "info",
            `detached: GPU ${message.available === false ? "unavailable" : "ready"}${message.reason ? ` (${message.reason})` : ""}`,
          );
          if (typeof options.onGpu === "function") {
            try {
              options.onGpu(message);
            } catch {
              /* a listener that throws must not corrupt the control channel */
            }
          }
        } else if (message?.type === "closed") {
          sockets.delete(socket);
          child = null;
          closedByUser = true;
          notify("closed");
        } else if (message?.type === "hello-ok") {
          // The helper only writes this once the token matched: the earliest proof that a window is alive and listening.
          notify("hello");
        }
      }
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  }

    /**
   * @param {string} given
   * @returns {boolean}
   */
  function tokenMatches(given) {
    if (typeof given !== "string") return false;
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** @param {any} bounds */
  async function rememberBounds(bounds) {
    const { writeFile } = await import("node:fs/promises");
    const file = join(options.dataDir, "detached", "window.json");
    await mkdir(join(options.dataDir, "detached"), { recursive: true });
    await writeFile(file, `${JSON.stringify(bounds, null, 2)}\n`, "utf8");
  }

  /** Launch the helper if it is not already running. @returns {Promise<{ pid: number | null, port: number }>} */
  async function launch() {
    const runtime = await options.runtime();
    if (!runtime?.ready || !runtime.binary) {
      const error = new Error("the Electron component is not installed");
      error.code = "component-not-installed";
      throw error;
    }
    const control = await bind();
    if (child && child.exitCode === null) {
      // Single instance: ask the running window to come forward.
      broadcast({ type: "focus" });
      return { pid: child.pid ?? null, port: control.port };
    }

    // The switch belongs to settings, but the decision must be made before the child starts
    // (`app.disableHardwareAcceleration()` cannot run later); an explicit env var still wins.
    let useGpu = true;
    if (typeof options.hardwareAcceleration === "function") {
      try {
        useGpu = (await options.hardwareAcceleration()) !== false;
      } catch (error) {
        log("warn", `detached: could not read the GPU setting: ${error?.message ?? error}`);
      }
    }

    const userData = helperProfileDir(options.dataDir, profileKey);
    await mkdir(userData, { recursive: true });

    // A profile key that has changed leaves a directory nothing reads any more.
    const swept = await sweepStaleProfiles(dirname(userData), basename(userData));
    if (swept > 0) log("info", `detached: removed ${swept} stale Chromium profile(s)`);

    // An owned runtime carries the app at `<runtime>/resources/app`, which Electron finds with no path argument;
    // refreshing it here also repairs a runtime published by an older build. A *borrowed* runtime belongs to another
    // plugin and must not be written to, so its app lives under this plugin's data dir and is passed as an argument.
    if (runtime.appDir) await writeHelperApp(runtime.appDir);
    else await installHelperApp(dirname(runtime.binary));

    const env = {
      ...process.env,
      DSH_SE_HELPER_TOKEN: token,
      DSH_SE_HELPER_PORT: String(control.port),
      DSH_SE_WEB_PORT: String(options.webPort()),
      DSH_SE_LANG: lang,
      DSH_SE_DATA_DIR: options.dataDir,
      DSH_SE_HELPER_MAIN: options.helperMain,
    };
    // ★ The DSH desktop app runs with ELECTRON_RUN_AS_NODE=1; inheriting it leaves a plain Node process, no BrowserWindow.
    delete env.ELECTRON_RUN_AS_NODE;
    if (useGpu && process.env.DSH_SE_DISABLE_GPU !== "1") delete env.DSH_SE_DISABLE_GPU;
    else env.DSH_SE_DISABLE_GPU = "1";

    // An owned runtime gets no path argument: `electron.exe <script>` would go through the `default_app.asar` this
    // build does not install, while `resources/app` is the app now and Electron prefers it. A borrowed runtime does
    // get one — its `resources` is not ours — and Electron then runs that directory as the app.
    const args = runtime.appDir
      ? [runtime.appDir, `--user-data-dir=${userData}`]
      : [`--user-data-dir=${userData}`];
    const launched = spawn(runtime.binary, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child = launched;

    const forward = (chunk) => {
      for (const line of redactLines(String(chunk).split("\n"))) log("info", `detached: ${line}`);
    };
    launched.stdout?.setEncoding("utf8");
    launched.stderr?.setEncoding("utf8");
    launched.stdout?.on("data", forward);
    launched.stderr?.on("data", forward);

    launched.once("error", (error) => scheduleRetry(error.message));
    launched.once("exit", (code, signal) => {
      if (stopped) return;
      child = null;
      // A window the user closed is not a crash: respawning it would ignore the one instruction they gave.
      if (closedByUser) {
        closedByUser = false;
        failures = 0;
        log("info", "detached: window closed by the user");
        return;
      }
      scheduleRetry(`helper exited (${code ?? signal})`);
    });
    return { pid: launched.pid ?? null, port: control.port };
  }

  /** @param {string} reason */
  function scheduleRetry(reason) {
    failures += 1;
    const delay = RETRY_DELAYS_MS[failures - 1];
    if (delay === undefined) {
      log("warn", `detached: helper failed repeatedly (${reason}); giving up`);
      return;
    }
    log("warn", `detached: helper failed (${reason}); retry in ${delay}ms`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      launch().catch((error) => log("warn", `detached: retry failed: ${error?.message ?? error}`));
    }, delay);
    retryTimer.unref?.();
  }

  /** Forward a lifecycle event to whoever asked for them. @param {string} event */
  function notify(event) {
    if (typeof options.onEvent !== "function") return;
    try {
      options.onEvent(event);
    } catch {
      /* a listener that throws must not corrupt the control channel */
    }
  }

  /** @param {any} message */
  function broadcast(message) {
    const line = `${JSON.stringify(message)}\n`;
    for (const socket of sockets) {
      try {
        socket.write(line);
      } catch {
        socket.destroy();
      }
    }
  }

  return {
    /** Bring the window forward, starting it if needed. @param {{ lang?: string }} [request] the caller's UI language,
     * one of src/lang.js LANGS @returns {Promise<{ pid: number | null, port: number }>} */
    async open(request = {}) {
      // An explicit open always wins over a previous close: the flag only suppresses the *automatic* restart.
      closedByUser = false;
      const next = normalizeLang(request.lang) || "zh";
      const switched = next !== lang;
      const wasRunning = Boolean(child && child.exitCode === null);
      lang = next;
      const result = await launch();
      broadcast({ type: "focus" });
      // A window already on screen keeps drawing the old language: its dictionary was fixed when the page loaded,
      // so the helper has to reload it; a window just spawned already read the new value.
      if (switched && wasRunning) broadcast({ type: "lang", lang });
      return result;
    },
    /** Ask the window to come forward; never spawns. */
    async focus() {
      if (!child) return { focused: false };
      broadcast({ type: "focus" });
      return { focused: true };
    },
    /** Close the window. @returns {Promise<boolean>} whether nothing is left running: `false` means a helper ignored
     * the close message and SIGTERM and still holds the executable's file handles */
    async close() {
      // Nothing was running, so nothing is in the way.
      if (!child) return true;
      closedByUser = true;
      const helper = child;
      broadcast({ type: "close" });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (helper.exitCode === null) {
        try {
          helper.kill("SIGTERM");
        } catch {
          /* already gone */
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (helper.exitCode === null) {
        // Last resort: a helper that ignored SIGTERM keeps the runtime locked while `remove` reports success.
        try {
          helper.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (child === helper) child = null;
      return helper.exitCode !== null;
    },
    /** Tear everything down (plugin unload). */
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      broadcast({ type: "close" });
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      server?.close();
      server = null;
      if (child && child.exitCode === null) {
        try {
          child.kill("SIGTERM");
        } catch {
          /* already gone */
        }
      }
      child = null;
    },
    get running() {
      return Boolean(child && child.exitCode === null);
    },
    get pid() {
      return child?.pid ?? null;
    },
  };
}
