/** dsh-session-navigator - component lifecycle state. `state.v1.json` is the only persistent answer to what the component is doing: it survives a restart, an interrupted download resumes from the bytes it already has, and the settings page can say the last download was interrupted instead of pretending nothing happened. Stages go absent -> downloading -> verifying -> extracting -> ready, any step can enter error and remove goes back to absent; only `ready` allows `openMode: detached`, and `error` keeps the message so the retry button can say what failed. */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import { COMPONENT_VERSION } from "./layout.js";

/** Every stage the state machine can be in. */
const PHASES = Object.freeze([
  "absent",
  "downloading",
  "verifying",
  "extracting",
  "ready",
  "error",
]);

/** A new record. `absent` is the normal case: without the component the plugin is fully usable.
 * @returns {object} */
export function emptyState() {
  return {
    version: COMPONENT_VERSION,
    phase: "absent",
    electronVersion: null,
    receivedBytes: 0,
    totalBytes: 0,
    source: null,
    error: null,
    // The `runtime-<stamp>` directory the marker lives in; a reinstall writes a new one instead of overwriting the old, and `ready` points at it.
    runtimeName: null,
    // A runtime this plugin did not install: the absolute path of another plugin Electron (see borrow.js). A borrowed tree has no marker of ours, so this field (not runtimeName) makes it ready; uninstalling only clears the record and never touches that tree.
    borrowed: null,
    updatedAt: 0,
  };
}

/** Converge whatever is on disk into a record with complete types. An unknown stage degrades to `absent` rather than rendering a state the UI does not branch on - the file is ours, but a hand-edited or half-written document must not break the settings page.
 * @param {any} raw
 * @returns {object} */
export function normalizeState(raw) {
  const out = emptyState();
  if (!raw || typeof raw !== "object") return out;
  if (PHASES.includes(raw.phase)) out.phase = raw.phase;
  if (typeof raw.electronVersion === "string") out.electronVersion = raw.electronVersion;
  if (Number.isFinite(raw.receivedBytes) && raw.receivedBytes >= 0) out.receivedBytes = raw.receivedBytes;
  if (Number.isFinite(raw.totalBytes) && raw.totalBytes >= 0) out.totalBytes = raw.totalBytes;
  if (typeof raw.source === "string") out.source = raw.source;
  if (typeof raw.error === "string") out.error = raw.error;
  if (typeof raw.runtimeName === "string" && /^runtime-[a-z0-9-]+$/.test(raw.runtimeName)) {
    out.runtimeName = raw.runtimeName;
  }
  // Absolute paths only: a relative one resolves differently for the next process that reads it, and the launcher is going to execute it.
  if (typeof raw.borrowed === "string" && raw.borrowed.trim() !== "" && isAbsolute(raw.borrowed)) {
    out.borrowed = raw.borrowed;
  }
  if (Number.isFinite(raw.updatedAt)) out.updatedAt = raw.updatedAt;
  return out;
}

/** Read the stored state. A missing or unreadable file is `absent`, not an error: the install has not started, which is exactly what absent means.
 * @param {string} file
 * @returns {Promise<object>} */
export async function readState(file) {
  try {
    return normalizeState(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return emptyState();
  }
}

/** Write the state atomically: write a temporary file in `tmpDir`, then rename it over the target. The temporary file has to live in `tmpDir` and not next to the target, or a process killed between write and rename leaves one behind forever and `cleanTmp` never sees it.
 * @param {string} file
 * @param {string} tmpDir
 * @param {object} state
 * @returns {Promise<object>} the record as written */
export async function writeState(file, tmpDir, state) {
  const next = { ...normalizeState(state), updatedAt: Date.now() };
  await mkdir(tmpDir, { recursive: true });
  // The directory of the state file is not always there: borrow only writes the record and never creates `component/`, and a data directory reset deletes the whole tree while the host is running.
  await mkdir(dirname(file), { recursive: true });
  const temp = join(tmpDir, `${basename(file)}.${process.pid}.${Date.now().toString(36)}.tmp`);
  await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  try {
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return next;
}

/** Throttle the writes of a running download. A 110MB download fires hundreds of progress callbacks a second, and writing the state on each one would be thousands of small writes; throttling guarantees at most one write per `intervalMs`, and the last value always lands through {@link flush}.
 * @param {{ write: (state: object) => Promise<object>, intervalMs?: number }} options */
export function createProgressWriter(options) {
  const intervalMs = options.intervalMs ?? 1000;
  let lastWrite = 0;
  /** @type {object | null} */
  let pending = null;
  let queue = Promise.resolve();

  const run = (state) => {
    queue = queue.then(() => options.write(state)).catch(() => {});
    return queue;
  };

  return {
    /** Write once enough time has passed, otherwise just remember the newest value. */
    push(state) {
      const now = Date.now();
      if (now - lastWrite < intervalMs) {
        pending = state;
        return queue;
      }
      lastWrite = now;
      pending = null;
      return run(state);
    },
    /** Write the pending value right away; a stage change must not be lost. */
    flush(state) {
      pending = null;
      lastWrite = Date.now();
      return run(state);
    },
  };
}
