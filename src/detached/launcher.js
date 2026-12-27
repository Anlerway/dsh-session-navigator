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
/** A normal close notice travels over the control socket; let that loopback message be read before calling an exit a
 * crash and scheduling a respawn. */
const EXIT_NOTICE_GRACE_MS = 100;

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
 * @param {string} [options.apiToken] credential the Host minted for the API route. Passed as `DSH_SE_API_TOKEN` and
 *   stored by the helper as an HttpOnly cookie in its own Chromium profile, where the Host's Connection
 *   authentication provider accepts it; without it the helper's API requests are refused by the default admission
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
  /** Authenticated helper sockets, keyed to the process that owned them when they connected. */
  const sockets = new Map();
  let port = 0;
  let failures = 0;
  let retryTimer = null;
  let stopped = false;
  /** Hidden starts being prepared or waiting to start. The Host must be able to release these before a child exists. */
  let warmLaunches = 0;
  /** Explicit opens waiting for a launch turn. One arriving during a hidden startup promotes that very process. */
  let openQueued = 0;
  /** A child spawned hidden was opened before its control socket connected; send one focus after authentication. */
  let promoteOnHello = false;
  /** Launch preparation is single-file: a prewarm and an immediate Open must never spawn two renderers. */
  let launchTail = Promise.resolve();
  /** Processes whose exit we expect: a user close, `close()`, or releasing a hidden helper. That exit is not a crash.
   * Kept per process so a late exit from the previous helper can never disturb a window a newer Open just started. */
  const expectedExits = new WeakSet();
  /** Hidden helpers already told to release: they are quitting, so an Open must wait for them instead of reusing one. */
  const releasing = new WeakSet();
  /** Helpers sent an explicit focus and not yet observed as visible. A phase notice produced before the focus was read
   * (for example the "warming" sent at authentication) must not make a presented helper look hidden again. */
  const presenting = new WeakSet();
  /** Whether the Host currently wants a warmed window kept after closing (and preloaded before the first open). */
  let keepWarm = false;
  /** The live child is hidden from the user by policy: either a warmup not presented yet, or a retained standby.
   * A normal cold start still waiting for ready-to-show is not hidden here; it is simply not painted yet. */
  let childHidden = false;
  /** The panel has been told this child is open. A hidden prewarm must not make the panel think a window is on screen. */
  let announcedOpen = false;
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
    // The process that owned this connection when it arrived: a late message from a previous helper must not touch
    // the state of a newer one.
    const owner = child;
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
          sockets.set(socket, owner);
          socket.write(`${JSON.stringify({ type: "hello-ok" })}\n`);
          if (owner === child) {
            if (!childHidden) {
              announceOpen();
              // Open can win the race with a hidden warmup's first connection. Repeat the promotion once this socket exists.
              if (promoteOnHello) {
                promoteOnHello = false;
                presenting.add(owner);
                socket.write(`${JSON.stringify({ type: "focus" })}\n`);
              }
            }
            // The helper may have started before retain(false) arrived and before this socket existed, so broadcast alone
            // would lose that state. Focus goes first on purpose: an Open that promotes this hidden warmup wins over the
            // release that follows, and the helper keeps the now-visible window.
            if (!keepWarm && childHidden) {
              expectedExits.add(owner);
              releasing.add(owner);
            }
          }
          socket.write(`${JSON.stringify({ type: "retain", enabled: keepWarm })}\n`);
          continue;
        }
        if (message?.type === "ping") socket.write(`${JSON.stringify({ type: "pong" })}\n`);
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
          if (owner) expectedExits.add(owner);
          if (owner && child === owner) {
            child = null;
            childHidden = false;
            releasing.delete(owner);
            if (announcedOpen) {
              announcedOpen = false;
              notify("closed");
            }
          }
        } else if (message?.type === "phase") {
          // The helper tells us when it rests in standby (hidden by policy again) and when it is presented. A warming/
          // standby notice already in flight when an Open sent focus describes the old state; wait for the "visible"
          // answer to that focus instead of letting it mark a presented helper as safe to release.
          if (owner && owner === child) {
            if (message.phase === "visible") {
              presenting.delete(owner);
              childHidden = false;
            } else if (!presenting.has(owner)) {
              childHidden = message.phase === "warming" || message.phase === "standby";
            }
          }
        } else if (message?.type === "hello-ok") {
          // The helper only writes this once the token matched: the earliest proof that a window is alive and listening.
          if (owner && owner === child && !childHidden) announceOpen();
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

  /** Number of authenticated sockets belonging to the current helper. */
  function connected() {
    let count = 0;
    for (const owner of sockets.values()) if (owner === child) count += 1;
    return count;
  }

  /** Wait for a child process to leave. @param {import("node:child_process").ChildProcess} proc @param {number} timeoutMs
   * @returns {Promise<boolean>} whether it exited within the wait */
  function waitForExit(proc, timeoutMs) {
    if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      /** @param {boolean} exited */
      const finish = (exited) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        proc.removeListener("exit", onExit);
        resolve(exited);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      proc.once("exit", onExit);
    });
  }

  /** Prepare or reuse the helper after every earlier launch request has settled. @param {{ prewarm?: boolean }} [mode] */
  async function launchOnce(mode = {}) {
    const prewarmOnly = mode.prewarm === true;
    if (stopped) return { pid: null, port };
    const runtime = await options.runtime();
    if (stopped) return { pid: null, port };
    if (!runtime?.ready || !runtime.binary) {
      const error = new Error("the Electron component is not installed");
      error.code = "component-not-installed";
      throw error;
    }
    const control = await bind();
    if (stopped) return { pid: null, port: control.port };
    // A hidden helper already told to release is quitting. Reusing it would return success for a process that is about
    // to vanish; wait for it (escalating if it ignores the quit) so the Open starts one fresh visible window instead.
    if (child && child.exitCode === null && releasing.has(child)) {
      const leaving = child;
      let exited = await waitForExit(leaving, 1200);
      if (!exited && leaving.exitCode === null) {
        try {
          leaving.kill("SIGTERM");
        } catch {
          /* already gone */
        }
        exited = await waitForExit(leaving, 400);
      }
      if (!exited && leaving.exitCode === null) {
        try {
          leaving.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        await waitForExit(leaving, 200);
      }
    }
    if (stopped) return { pid: null, port: control.port };
    // Never fall through to reuse a helper that is still marked as leaving just because its exit event is late (for
    // example after SIGKILL): that pid is not a window anyone can show. A fresh helper takes over; the old process's
    // expected exit is ignored by the per-process handler above whenever it is finally delivered.
    const stillLeaving = Boolean(child && releasing.has(child));
    if (child && child.exitCode === null && !stillLeaving) {
      // Single instance: ask the running window to come forward. Mark the presentation before sending focus: until
      // now a warmed child is still hidden by policy, so a retain(false) arriving before this line releases it (and
      // this launch waits for that exit and starts fresh). Once focus is on the wire, a later retain(false) must leave
      // the visible window alone.
      if (!prewarmOnly) {
        if (childHidden) presenting.add(child);
        childHidden = false;
      }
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

    // An explicit Open may have arrived while this prewarm was reading settings or preparing the profile. In that
    // case start the one process visibly. If it was already spawned hidden, Open waits below and promotes it by
    // focus; `promoteOnHello` repeats that focus on authentication if the socket was not ready in time.
    const startHiddenNow = prewarmOnly && openQueued === 0 && keepWarm;
    if (prewarmOnly && !startHiddenNow && openQueued === 0) return { pid: null, port: control.port };
    // Plugin unload may have happened while the runtime, profile or helper app was being prepared. Nothing may spawn
    // after stop(): a hidden warmup would outlive the controller with nobody left to release it.
    if (stopped) return { pid: null, port: control.port };

    const env = {
      ...process.env,
      DSH_SE_HELPER_TOKEN: token,
      DSH_SE_HELPER_PORT: String(control.port),
      DSH_SE_WEB_PORT: String(options.webPort()),
      DSH_SE_API_TOKEN: options.apiToken ?? "",
      DSH_SE_LANG: lang,
      DSH_SE_DATA_DIR: options.dataDir,
      DSH_SE_HELPER_MAIN: options.helperMain,
      DSH_SE_PREWARM: startHiddenNow ? "1" : "0",
      DSH_SE_RETAIN_WARM: keepWarm ? "1" : "0",
    };
    // ★ The DSH desktop app runs with ELECTRON_RUN_AS_NODE=1; inheriting it leaves a plain Node process, no BrowserWindow.
    delete env.ELECTRON_RUN_AS_NODE;
    if (useGpu && process.env.DSH_SE_DISABLE_GPU !== "1") delete env.DSH_SE_DISABLE_GPU;
    else env.DSH_SE_DISABLE_GPU = "1";

    childHidden = startHiddenNow;
    announcedOpen = false;
    promoteOnHello = startHiddenNow;

    // An owned runtime gets no path argument: `electron.exe <script>` would go through the `default_app.asar` this
    // build does not install, while `resources/app` is the app now and Electron prefers it. A borrowed runtime does
    // get one — its `resources` is not ours — and Electron then runs that directory as the app.
    const args = runtime.appDir
      ? [runtime.appDir, `--user-data-dir=${userData}`]
      : [`--user-data-dir=${userData}`];
    // This launch supersedes any crash retry an older helper scheduled while the runtime/profile was being prepared.
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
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
      const settle = () => {
        if (stopped) return;
        // A window the user closed, `close()`, or a hidden helper released by policy is not a crash: respawning it
        // would ignore the instruction that closed it. Per-process, so an earlier helper's late exit cannot cancel a
        // newer Open or be mistaken for its crash.
        if (expectedExits.has(launched)) {
          expectedExits.delete(launched);
          releasing.delete(launched);
          presenting.delete(launched);
          if (child !== null && child !== launched) return;
          failures = 0;
          if (announcedOpen) {
            announcedOpen = false;
            notify("closed");
          }
          if (child === launched) {
            child = null;
            childHidden = false;
          }
          log("info", "detached: helper closed normally");
          return;
        }
        // An older process exiting after a newer helper took over: never touch the new one.
        if (child !== null && child !== launched) return;
        if (child === launched) child = null;
        // An explicit Open already in flight is starting (or reusing) the replacement; its exit must not also schedule a
        // retry that would outlive the new window. The same goes for a hidden warmup the Host already released: its
        // crash after retain(false) is not a reason to spawn anything.
        if (openQueued > 0) {
          log("info", "detached: previous helper exited while an Open was starting");
          return;
        }
        if (childHidden && !keepWarm) {
          childHidden = false;
          log("info", "detached: released hidden helper exited");
          return;
        }
        scheduleRetry(`helper exited (${code ?? signal})`);
      };
      if (expectedExits.has(launched)) settle();
      else {
        // The normal-close notice may still be sitting in the control socket's queue.
        const grace = setTimeout(settle, EXIT_NOTICE_GRACE_MS);
        grace.unref?.();
      }
    });
    return { pid: launched.pid ?? null, port: control.port };
  }

  /**
   * Queue one explicit open or hidden warmup behind any startup already in progress.
   * @param {{ prewarm?: boolean }} [mode]
   * @returns {Promise<{ pid: number | null, port: number }>}
   */
  function launch(mode = {}) {
    const warmup = mode.prewarm === true;
    if (warmup) warmLaunches += 1;
    const run = async () => {
      try {
        return await launchOnce({ prewarm: warmup && openQueued === 0 });
      } finally {
        if (warmup) warmLaunches -= 1;
      }
    };
    const result = launchTail.then(run, run);
    launchTail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** @param {string} reason */
  function scheduleRetry(reason) {
    failures += 1;
    const delay = RETRY_DELAYS_MS[failures - 1];
    if (delay === undefined) {
      childHidden = false;
      log("warn", `detached: helper failed repeatedly (${reason}); giving up`);
      return;
    }
    log("warn", `detached: helper failed (${reason}); retry in ${delay}ms`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (stopped) return;
      launch({ prewarm: childHidden }).catch((error) => log("warn", `detached: retry failed: ${error?.message ?? error}`));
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

  /** The first presentation of a live child: panel bookkeeping follows an actual open, never a hidden warmup. */
  function announceOpen() {
    if (announcedOpen) return;
    announcedOpen = true;
    notify("hello");
  }

  /** @param {any} message */
  function broadcast(message) {
    const line = `${JSON.stringify(message)}\n`;
    for (const [socket, owner] of sockets) {
      if (owner !== child) continue;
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
      // An explicit open always wins over a previous close or a pending crash retry.
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const next = normalizeLang(request.lang) || "zh";
      const switched = next !== lang;
      const wasRunning = Boolean(child && child.exitCode === null);
      const wasHidden = wasRunning && childHidden;
      // childHidden stays true until launchOnce actually puts focus on the wire (or spawns the cold-start helper). A
      // retain(false) in this in-flight window must still recognize the helper as hidden and release it; launchOnce
      // then waits for that exit instead of returning a dying pid as a successful Open.
      lang = next;
      openQueued += 1;
      let result;
      try {
        result = await launch();
      } finally {
        openQueued -= 1;
      }
      if (child && child.exitCode === null) {
        childHidden = false;
        if (wasHidden) presenting.add(child);
      }
      broadcast({ type: "focus" });
      if (wasHidden && connected() > 0) promoteOnHello = false;
      if (wasHidden) announceOpen();
      // A window already on screen keeps drawing the old language: its dictionary was fixed when the page loaded,
      // so the helper has to reload it; a window just spawned already read the new value.
      if (switched && wasRunning) broadcast({ type: "lang", lang });
      return result;
    },
    /** Start a hidden warmup unless a helper or a retry is already in progress; never presents the window. */
    async prewarm() {
      if (stopped) return { pid: null, port };
      keepWarm = true;
      if (child && child.exitCode === null) {
        if (releasing.has(child)) {
          // It was already told to quit while enhancement was off; let it leave and start a fresh hidden warmup.
          return launch({ prewarm: true });
        }
        // A window that was started manually before enhancement became available still needs the retention flag.
        broadcast({ type: "retain", enabled: true });
        return { pid: child.pid ?? null, port };
      }
      if (retryTimer) return { pid: null, port };
      return launch({ prewarm: true });
    },
    /** Remember whether the Host's conditions still allow a warmed window. Turning this off releases a hidden helper. */
    retain(enabled) {
      keepWarm = enabled === true;
      if (!keepWarm && retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (!child || child.exitCode !== null) return;
      if (!keepWarm && childHidden && connected() > 0) {
        // Only a helper that is actually hidden (a warmup or retained standby) is being released. A normal cold start
        // before its first paint and a window already on screen are left alone by policy; a later user close exits
        // because keepWarm is now false. Mark the release before the message so a racing Open waits for this exit.
        expectedExits.add(child);
        releasing.add(child);
      }
      broadcast({ type: "retain", enabled: keepWarm });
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
      // An explicit close also cancels a scheduled crash retry and waits for an in-flight warmup, so no helper is
      // spawned behind the caller while it removes the profile.
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      // Nothing should stay warm after an explicit close: a warmup that has not authenticated yet learns this on
      // hello, and one still preparing sees retention gone and never spawns.
      keepWarm = false;
      await launchTail;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      if (!child) return true;
      const helper = child;
      expectedExits.add(helper);
      releasing.add(helper);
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
      if (child === null) childHidden = false;
      return helper.exitCode !== null || helper.signalCode !== null;
    },
    /** Tear everything down (plugin unload). */
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      childHidden = false;
      broadcast({ type: "close" });
      for (const socket of sockets.keys()) socket.destroy();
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
    /** A retained hidden helper is being prepared, exiting, or waiting for its crash retry. */
    get pendingWarmup() {
      return !stopped && (warmLaunches > 0 || (keepWarm && childHidden && (!child || child.exitCode !== null)));
    },
    get pid() {
      return child?.pid ?? null;
    },
  };
}
