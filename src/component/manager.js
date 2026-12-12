/** dsh-session-navigator - the state machine of the browser component. One per plugin instance: it owns the component directory, the single-flight lock and the persisted state, and the HTTP routes and the settings page are thin shells on top of it. The lock matters: `install`, `cancel` and `remove` change the same directory, and two concurrent clicks would interleave a delete with an extraction; every change goes through `run()`, which reports `component-busy` instead of queueing. */

import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { codedError } from "../store/sidecar.js";
import { isInside } from "../paths.js";
import {
  ELECTRON_VERSION,
  MIRRORS,
  PINNED_SHA256,
  RUNTIME_SIZE_APPROX,
  assetName,
  binaryPath,
  componentPaths,
  runtimePaths,
} from "./layout.js";
import { downloadAsset, partSize } from "./downloader.js";
import {
  directorySize,
  extractZip,
  exists,
  freeBytes,
  installHelperApp,
  manifestOf,
  publishRuntime,
  removeTree,
  verifyZip,
  writeHelperApp,
} from "./install.js";
import { borrowedPaths, inspectBorrowed, scanBorrowedRuntimes } from "./borrow.js";
import { createProgressWriter, emptyState, readState, writeState } from "./state.js";

/** An hour is far longer than a 110MB download over any sane link. */
const INSTALL_TIMEOUT_MS = 60 * 60 * 1000;

/** The short stamp used in runtime directory names (with a random suffix). Lowercase hex, which satisfies the `^runtime-[a-z0-9-]+$` check in state.js.
 * @returns {string} */
function newRuntimeStamp() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * @param {string} dataDir
 * @param {{ ctx?: any }} [options]
 */
export function createComponentManager(dataDir, options = {}) {
  const paths = componentPaths(dataDir);
  const ctx = options.ctx ?? null;
  // Injection point for tests: a local mirror serving one small sample zip. Production always uses the pinned release, and nothing reachable from the settings page gets here.
  const mirrorOverride = Array.isArray(options.mirrors) && options.mirrors.length > 0 ? options.mirrors : null;
  const pinnedOverride = options.pinned && typeof options.pinned === "object" ? options.pinned : null;
  /** @type {Promise<any> | null} */
  let busy = null;
  let controller = null;
  /** @type {any} */
  let state = emptyState();
  /** @type {Set<(state: object) => void>} */
  const listeners = new Set();

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener({ ...state });
      } catch {
        /** A broken subscriber must not be able to stall the state machine */
      }
    }
  };

  const persist = (next) => {
    state = { ...next };
    emit();
    return writeState(paths.state, dataDir, state).catch(() => state);
  };

  const progress = createProgressWriter({
    intervalMs: 1000,
    write: (next) => persist(next),
  });

  /** Run one change under the lock.
   * @param {() => Promise<any>} task */
  async function run(task) {
    if (busy) throw codedError("component-busy", "the Electron component is already being changed");
    busy = (async () => task())();
    try {
      return await busy;
    } finally {
      busy = null;
    }
  }

  /** The runtime directory the current state points at. A record without `runtimeName` predates versioned runtimes and is treated as the old `runtime/`, so an old install keeps working after an upgrade.
   * @param {any} snapshot
   * @returns {ReturnType<typeof componentPaths>} */
  function pathsFor(snapshot) {
    if (typeof snapshot?.runtimeName === "string" && snapshot.runtimeName) {
      return runtimePaths(dataDir, snapshot.runtimeName);
    }
    return paths;
  }

  /** Reconcile the stored state against the facts on disk: a `ready` record whose marker or executable is gone drops back to `absent`, an intact one stays `ready`, and readiness is decided only here. A leftover runtime directory that no state points at is **not** adopted - it is the remains of a failed or superseded install, and adopting it would turn an unverified tree into a live runtime. */
  async function reconcile() {
    const raw = await readState(paths.state);
    // A borrowed runtime has none of our files to look at: ready means the Electron of the other plugin is still there, and there is no marker to check because this plugin does not write into that tree.
    if (typeof raw.borrowed === "string" && raw.borrowed) {
      const probe = await inspectBorrowed(raw.borrowed).catch(() => null);
      if (probe) {
        state = {
          ...raw,
          phase: "ready",
          electronVersion: probe.electronVersion,
          receivedBytes: 0,
          totalBytes: 0,
          error: null,
          runtimeName: null,
        };
        return state;
      }
      // The main plugin was upgraded, moved, or deleted its own runtime. Forgetting the path is the honest answer: the component is simply not installed, and the settings page offers download and rescan together. `source` is cleared along with it - it says where the bytes came from and there are no bytes now; `remove()` reaches the same shape through `emptyState()`, so a degraded record and a forgotten one are indistinguishable on disk.
      state = {
        ...raw,
        phase: "absent",
        electronVersion: null,
        error: null,
        runtimeName: null,
        borrowed: null,
        source: null,
      };
      await writeState(paths.state, dataDir, state).catch(() => {});
      return state;
    }
    const active = pathsFor(raw);
    const markerOk = await exists(active.marker);
    const binaryOk = await exists(active.binary);
    if (markerOk && binaryOk) {
      if (raw.phase !== "ready") {
        state = {
          ...raw,
          phase: "ready",
          electronVersion: ELECTRON_VERSION,
          receivedBytes: 0,
          totalBytes: 0,
          error: null,
          runtimeName: raw.runtimeName ?? null,
        };
      } else state = raw;
      return state;
    }
    if (raw.phase === "ready") {
      // The record says ready but the bytes are gone: the same shape as the downgrade above, and `source` goes too - the tree reuse describes no longer exists.
      state = { ...raw, phase: "absent", electronVersion: null, error: null, runtimeName: null, source: null };
      await writeState(paths.state, dataDir, state).catch(() => {});
      return state;
    }
    state = raw;
    return state;
  }

  /** Delete runtime directories no state points at. Deliberately best effort: a directory Windows still holds is skipped and retried on the next call - that is how versioned runtimes work, and the install path stays usable while an old one cannot be deleted.
   * @param {string | null} keep */
  async function sweepRuntimes(keep) {
    let entries;
    try {
      entries = await readdir(paths.root, { withFileTypes: true });
    } catch {
      return [];
    }
    /** @type {string[]} */
    const blocked = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!/^runtime(-[a-z0-9-]+)?$/.test(entry.name)) continue;
      if (entry.name === keep) continue;
      const result = await removeTree(join(paths.root, entry.name), { attempts: 2, delayMs: 120 }).catch(() => ({
        removed: false,
        leftover: [join(paths.root, entry.name)],
      }));
      if (!result.removed) blocked.push(...result.leftover);
    }
    return blocked;
  }

  /** Every runtime directory that exists on disk right now.
   * @returns {Promise<string[]>} */
  async function findRuntimes() {
    try {
      const entries = await readdir(paths.root, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() && /^runtime(-[a-z0-9-]+)?$/.test(entry.name))
        .map((entry) => join(paths.root, entry.name));
    } catch {
      return [];
    }
  }

  /** The cleanup list. Deletion can still be blocked (antivirus, the search indexer, a helper that has not exited), so those paths are recorded here and swept on the next start, when the handles died with the process that held them. A runtime installed by this build hides nothing, so in practice this only holds a transient lock or a runtime an older version left behind.
   * @returns {Promise<string[]>} */
  async function readPending() {
    try {
      const parsed = JSON.parse(await readFile(paths.pending, "utf8"));
      if (!Array.isArray(parsed?.paths)) return [];
      // Only paths this plugin could have recorded are accepted: the list is a plain JSON file on disk and `sweepPending` deletes recursively, so anything outside `component/` is dropped here instead of being deleted at startup.
      return parsed.paths.filter(
        (value) => typeof value === "string" && isInside(value, paths.root),
      );
    } catch {
      return [];
    }
  }

  /**
   * @param {string[]} list
   */
  async function writePending(list) {
    await mkdir(paths.root, { recursive: true });
    if (list.length === 0) {
      await rm(paths.pending, { force: true }).catch(() => {});
      return;
    }
    const temp = `${paths.pending}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify({ paths: list }, null, 2)}\n`, "utf8");
    await rm(paths.pending, { force: true }).catch(() => {});
    await rename(temp, paths.pending);
  }

  /** Delete what the last uninstall could not delete, then forget it. Runs on every start, before anything looks at the component; a path that still cannot be deleted stays on the list for the next start and nothing here throws - a leftover directory must not stop the plugin from serving.
   * @returns {Promise<{ removed: string[], remaining: string[] }>} */
  async function sweepPending() {
    const pending = await readPending();
    if (pending.length === 0) return { removed: [], remaining: [] };
    /** @type {string[]} */
    const remaining = [];
    /** @type {string[]} */
    const removed = [];
    for (const target of pending) {
      const result = await removeTree(target, { attempts: 3, delayMs: 200 }).catch(() => ({
        removed: false,
        leftover: [target],
      }));
      // Everything but the old Electron bundle is gone, so the directory counts as handled: retrying forever for that one file would keep the list alive until the install finishes, and it is 111KB of nothing.
      if (result.removed) removed.push(target);
      else if (result.leftover.every(isKnownUnremovable)) removed.push(target);
      else remaining.push(target);
    }
    await writePending(remaining).catch(() => {});
    return { removed, remaining };
  }

  /** Whether this path is the fallback app of the official Electron zip: this build strips it at install time, so whatever survives was left by an older version, and failing to delete it counts as done.
   * @param {string} path
   * @returns {boolean} */
  function isKnownUnremovable(path) {
    return /[\\/]resources[\\/]default_app\.asar$/i.test(String(path));
  }

  /** A runtime directory complete enough to adopt without downloading. Uninstalling and installing again should not cost 150MB: when the delete fails the bytes are still on disk, and they are exactly the runtime this build pins. The marker proves the tree was published completely, the executable proves it is usable.
   * @returns {Promise<string | null>} the runtime directory name */
  async function adoptableRuntime() {
    for (const dir of await findRuntimes()) {
      const name = dir.slice(paths.root.length + 1);
      const candidate = runtimePaths(dataDir, name);
      if ((await exists(candidate.marker)) && (await exists(candidate.binary))) return name;
    }
    return null;
  }

  return {
    paths,
    /** Path of the Electron executable of the installed runtime, if any. `paths.binary` is the unstamped default (`component/runtime/electron.exe`), while real installs publish into a stamped directory (`component/runtime-<stamp>/`); handing the default to the launcher spawns a path that does not exist, which only looks like the window never opening. */
    get binary() {
      if (typeof state.borrowed === "string" && state.borrowed) return borrowedPaths(state.borrowed).binary;
      return pathsFor(state).binary;
    },
    /** The app directory handed to Electron as a path argument. Only a borrowed runtime needs it: an own runtime has its app in `resources/app` where Electron finds it, and a borrowed tree belongs to another plugin and must not be written into.
     * @returns {string | null} */
    get appDir() {
      return typeof state.borrowed === "string" && state.borrowed ? paths.helperApp : null;
    },
    get dataDir() {
      return dataDir;
    },
    /** The last known state, without touching disk. */
    get snapshot() {
      return { ...state };
    },
    /** Subscribe to state changes (the SSE route and the poller of the settings page). */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The payload every component route returns.
     * @returns {Promise<object>} */
    async status() {
      const current = await reconcile();
      const active = pathsFor(current);
      // Never measure a borrowed tree: walking someone else 400MB runtime on every status poll is real I/O, and the number is theirs, so the settings page shows the path instead of the size.
      const sizeBytes = current.phase === "ready" && !current.borrowed
        ? await directorySize(active.runtime).catch(() => 0)
        : 0;
      const partial = current.phase === "downloading" || current.phase === "error" ? await partSize(paths.part) : 0;
      const pending = await readPending();
      return {
        ...current,
        // A download interrupted by a restart reports the bytes it already has, so the retry button says resume instead of download again.
        receivedBytes: current.phase === "downloading" || current.phase === "error" ? partial : current.receivedBytes,
        sizeBytes,
        approxDownloadBytes: RUNTIME_SIZE_APPROX.downloadBytes,
        approxDiskBytes: RUNTIME_SIZE_APPROX.diskBytes,
        canRemove: current.phase === "ready",
        // Leftovers the last uninstall could not delete. The next start sweeps them; the UI mentions them only so the disk usage adds up.
        pendingCleanup: pending.length,
      };
    },

    /** Find an Electron runtime another plugin has already installed. Read-only: list directories, read version files, never open `.asar`, never write; it does not take the single-flight lock either.
     * @param {{ home?: string }} [input] the DSH home to scan; omit to skip
     * @returns {Promise<{ home: string | null, candidates: object[], current: object }>} */
    async scan(input = {}) {
      const home = typeof input.home === "string" && input.home.trim() !== "" ? input.home : null;
      const candidates = home ? await scanBorrowedRuntimes({ home, skip: [dataDir] }) : [];
      return { home, candidates, current: await this.status() };
    },

    /** Install the runtime. `{ borrowed }` points the component at a runtime another plugin installed instead of downloading; anything else goes down the download path.
     * @param {{ source?: "mirror" | "github", borrowed?: string }} [input]
     * @returns {Promise<object>} the final status */
    async install(input = {}) {
      return run(async () => {
        // A borrow has to be decided before the already-ready short circuit: switching to the runtime of another plugin is exactly what one does after one own tree breaks, so a ready but broken install must not block it.
        if (typeof input.borrowed === "string" && input.borrowed.trim() !== "") {
          const target = resolve(input.borrowed.trim());
          if (isInside(target, dataDir)) {
            throw codedError(
              "component-borrow-invalid",
              "a borrowed runtime must live outside this plugin's data directory",
            );
          }
          const probe = await inspectBorrowed(target);
          if (!probe) {
            throw codedError("component-borrow-invalid", `${target} is not an Electron runtime this plugin can start`);
          }
          // The app is still ours, so the borrowed tree is never written; the launcher passes this directory on the command line instead.
          await writeHelperApp(paths.helperApp);
          await progress.flush({
            ...emptyState(),
            phase: "ready",
            electronVersion: probe.electronVersion,
            source: "borrowed",
            borrowed: target,
          });
          return this.status();
        }
        await reconcile();
        if (state.phase === "ready") return this.status();

        const source = input.source === "github" ? "github" : "mirror";
        const asset = assetName();
        const digest = pinnedOverride?.[asset] ?? PINNED_SHA256[asset];
        if (!digest) {
          throw codedError("component-download-failed", `no pinned checksum for ${asset}`);
        }

        // Try to adopt a runtime already on disk before downloading: the uninstall that could not delete anything left a complete, verified tree, and making someone download 150MB again for bytes that are already there does not add up.
        const adoptable = await adoptableRuntime();
        if (adoptable) {
          // A runtime installed by an older version carries the `default_app.asar` of Electron and no app directory. Writing ours in makes the adopted tree open a window exactly like a fresh install, and the bundled app becomes a weight this build never opens.
          await installHelperApp(runtimePaths(dataDir, adoptable).runtime);
          await progress.flush({
            ...state,
            phase: "ready",
            electronVersion: ELECTRON_VERSION,
            receivedBytes: 0,
            totalBytes: 0,
            source: "reuse",
            error: null,
            runtimeName: adoptable,
          });
          await sweepRuntimes(adoptable).catch(() => {});
          return this.status();
        }

        await mkdir(paths.downloadDir, { recursive: true });
        const free = await freeBytes(dataDir);
        const needed = RUNTIME_SIZE_APPROX.downloadBytes * 2.2 + 500 * 1024 * 1024;
        if (free !== null && free < needed) {
          throw codedError("component-disk-full", `not enough free space: need about ${Math.round(needed / 1024 / 1024)} MB`);
        }

        // MIRRORS entries are {id,label,prefix} and the asset name has to be appended here; a test may pass a plain string, so both shapes are accepted.
        const mirrors = mirrorOverride ?? MIRRORS;
        const ordered = source === "github" ? [...mirrors].reverse() : [...mirrors];
        const urls = ordered.map((mirror) => {
          const prefix = typeof mirror === "string" ? mirror : mirror.prefix;
          return (prefix.endsWith("/") ? prefix : `${prefix}/`) + asset;
        });
        controller = new AbortController();
        const timeout = setTimeout(() => controller?.abort(), INSTALL_TIMEOUT_MS);

        try {
          await progress.flush({
            ...state,
            phase: "downloading",
            electronVersion: ELECTRON_VERSION,
            source,
            error: null,
          });

          const result = await downloadAsset({
            urls,
            part: paths.part,
            partMeta: paths.partMeta,
            signal: controller.signal,
            onProgress: ({ receivedBytes, totalBytes }) => {
              progress.push({
                ...state,
                phase: "downloading",
                receivedBytes,
                totalBytes,
                source,
              });
            },
          });

          await progress.flush({
            ...state,
            phase: "verifying",
            receivedBytes: result.receivedBytes,
            totalBytes: result.totalBytes,
            source,
          });

          await verifyZip(paths.part, digest);

          await progress.flush({ ...state, phase: "extracting" });
          // The staging left by an interrupted install may still have the bundle locked: empty it instead of trusting that it is gone.
          await removeTree(paths.staging).catch(() => {});
          await extractZip(paths.part, paths.staging, undefined, { signal: controller.signal });
          if (!(await exists(binaryPathOf(paths.staging)))) {
            throw codedError("component-extract-failed", "the archive did not contain the Electron binary");
          }
          // The app Electron runs lives inside the runtime, so it is written before the publishing rename: the runtime on disk is always complete.
          await installHelperApp(paths.staging);

          // Publish into a new runtime directory and then point the state at it. Overwriting a fixed path means renaming onto a directory Windows may have open (EPERM), and a failure leaves half an install behind; a new name always succeeds.
          const stamp = newRuntimeStamp();
          const published = runtimePaths(dataDir, `runtime-${stamp}`);
          await publishRuntime(paths.staging, published.runtime, published.marker);
          await writeFile(
            paths.manifest,
            `${JSON.stringify(manifestOf({ source: result.url, digest, sizeBytes: result.receivedBytes }), null, 2)}\n`,
            "utf8",
          );
          await rm(paths.part, { force: true });
          await rm(paths.partMeta, { force: true });

          // Once the new one is live, sweep the old runtimes. Those still held by antivirus or by a helper that has not exited go to the cleanup list and are retried on the next start instead of failing the install.
          const blocked = await sweepRuntimes(published.runtimeName);
          if (blocked && blocked.length > 0) {
            await writePending([...(await readPending()), ...blocked]).catch(() => {});
          }

          await progress.flush({
            ...state,
            phase: "ready",
            electronVersion: ELECTRON_VERSION,
            receivedBytes: 0,
            totalBytes: 0,
            source,
            error: null,
            runtimeName: published.runtimeName,
          });
          return this.status();
        } catch (error) {
          const code = /** @type {any} */ (error)?.code;
          if (code === "component-cancelled") {
            await progress.flush({ ...state, phase: "absent", error: null });
            return this.status();
          }
          await progress.flush({
            ...state,
            phase: "error",
            error: String(error?.message ?? error),
          });
          throw error;
        } finally {
          clearTimeout(timeout);
          controller = null;
        }
      });
    },

    /** Cancel the install in progress. The `.part` file stays for the resume.
     * @returns {Promise<object>} */
    async cancel() {
      controller?.abort();
      // The installer observes the abort itself and writes `absent`; waiting here only makes the HTTP response reflect the settled state.
      if (busy) await busy.catch(() => {});
      return this.status();
    },

    /** Uninstall the component. Refused while the detached window is still open.
     * @param {{ closeHelper?: () => Promise<boolean> }} [input]
     * @returns {Promise<object>} */
    async remove(input = {}) {
      return run(async () => {
        await reconcile();
        if (typeof input.closeHelper === "function") {
          const closed = await input.closeHelper();
          if (!closed) throw codedError("component-in-use", "close the detached window before removing the component");
        }
        // A borrowed runtime is not ours to delete: forgetting the path is the whole uninstall. The main plugin keeps its files, and whatever is already on the disk of this plugin (a partial download, a failed runtime) is left for a later install to adopt.
        if (state.borrowed) {
          await rm(paths.helperApp, { recursive: true, force: true }).catch(() => {});
          await persist(emptyState());
          return { ...(await this.status()), leftover: false };
        }

        // On Windows give the OS a moment to release the handle on the executable: deleting a running binary is EBUSY.
        await new Promise((resolve) => setTimeout(resolve, 150));

        // Delete the marker first. Anything alive after that is provably not a usable runtime: the next `status()` reports `absent`, the detached window button greys out and a reinstall is allowed. Otherwise one locked file could pin the component at ready while its directory was already half gone.
        const active = pathsFor(state);
        await rm(active.marker, { force: true }).catch(() => {});

        // A directory someone else has open may not be deletable inside the DSH process: antivirus or the indexer can hold one file for a while. The uninstall still counts as done (the marker is gone and the state is absent) and the bytes wait for the next start. What survives goes on the cleanup list for the process of the next start, with no script for the user, no manual step and no second 150MB download - `install()` adopts a complete runtime from disk.
        const result = await removeTree(paths.root, { attempts: 2, delayMs: 150 }).catch(() => ({
          removed: false,
          leftover: [],
        }));
        // Only genuinely unexpected leftovers go on the cleanup list. A locked Electron bundle is expected: the directory gets hollowed out and the shell that remains is deleted by the next start.
        const blocked = result.leftover.filter((path) => !isKnownUnremovable(path));
        if (!result.removed) {
          const runtimes = await findRuntimes();
          const stubborn = runtimes.filter((dir) => blocked.some((path) => path.startsWith(dir)));
          if (stubborn.length > 0) {
            await writePending([...(await readPending()), ...stubborn]).catch(() => {});
          }
        }

        // The Chromium profile directory of the helper lives outside `component/` (`detached/chromium/`) and is tens of MB of cache belonging to this runtime; deleting the runtime deletes it too, or the cache of a runtime that no longer exists stays on disk forever.
        await rm(join(dataDir, "detached", "chromium"), { recursive: true, force: true }).catch(() => {});

        state = emptyState();
        await writeState(paths.state, dataDir, state).catch(() => {});
        emit();
        return { ...(await this.status()), leftover: !result.removed };
      });
    },

    /** Startup maintenance: delete what the last uninstall could not. Runs once when the plugin loads; leftover runtimes are retried here, because on Windows a restart is how a handle gets released. It never throws: a component directory that cannot be cleaned must not stop the plugin from serving sessions.
     * @returns {Promise<{ removed: string[], remaining: string[] }>} */
    async sweep() {
      try {
        return await sweepPending();
      } catch {
        return { removed: [], remaining: [] };
      }
    },

    /** Re-read from disk (after the data directory was migrated). */
    async refresh() {
      await reconcile();
      emit();
      return this.status();
    },

    /** Whether the detached window can be opened right now. */
    async isReady() {
      const current = await reconcile();
      return current.phase === "ready";
    },
  };

  /** Path of the executable inside any runtime directory.
   * @param {string} dir
   * @returns {string} */
  function binaryPathOf(dir) {
    return binaryPath(dir);
  }
}

/** @type {Map<string, ReturnType<typeof createComponentManager>>} */
const managers = new Map();

/** One manager per data directory, so the host routes and the detached window launcher see the same state instead of two instances fighting over one directory.
 * @param {string} dataDir
 * @param {{ ctx?: any }} [options] */
export function componentManagerFor(dataDir, options = {}) {
  let manager = managers.get(dataDir);
  if (!manager) {
    manager = createComponentManager(dataDir, options);
    managers.set(dataDir, manager);
  }
  return manager;
}
