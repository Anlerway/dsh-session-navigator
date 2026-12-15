/**
 * Data-directory inspection and migration: inspect → plan → stop → carry → settle →
 * finish → roll back. The rule that matters: the old directory is never deleted
 * before the new one is recorded, so a crash leaves readable data behind.
 */

import { constants as fsConstants } from "node:fs";
import { access, cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse, resolve } from "node:path";

import { CACHE_DOCUMENTS, LOCATION_FILE, USERDATA_DOCUMENTS, defaultDataDir, samePath } from "../paths.js";
import { codedError } from "../store/sidecar.js";

/** Sidecars carried over first: they are small and describe everything else. */
const SMALL_FILES = ["tree.v1.json", "annotations.v1.json", "settings.v1.json"];

/** Large directory carried over last. */
const TRASH_DIR = "trash";

/** Files whose presence means "this directory is already in use". */
const OCCUPANCY_MARKERS = [join("userdata", "tree.v1.json"), "tree.v1.json", join("trash", "index.v1.json")];

/**
 * Production passes nothing and gets `process.env`; tests hand in a fake home.
 * @param {any} api
 * @returns {NodeJS.ProcessEnv}
 */
function envOf(api) {
  return api?.env ?? process.env;
}


/**
 * A migration to a filesystem root (`/` or `C:\`) would make a later "clear the trash" catastrophic.
 * @param {string} path
 * @returns {boolean}
 */
function isRoot(path) {
  const parsed = parse(resolve(path));
  return parsed.root === resolve(path) || parsed.base === "";
}

/**
 * Writable check on the nearest existing ancestor, since the directory itself may not exist yet.
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function writable(path) {
  let current = resolve(path);
  for (let hop = 0; hop < 64; hop += 1) {
    try {
      await access(current, fsConstants.W_OK);
      return true;
    } catch {
      const parent = parse(current).dir;
      if (!parent || parent === current) return false;
      current = parent;
    }
  }
  return false;
}

/**
 * @param {string} dir
 * @returns {Promise<number>} total bytes, ignoring anything unreadable
 */
async function sizeOf(dir) {
  let total = 0;
  /** @type {string[]} */
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await sizeOf(child);
      continue;
    }
    try {
      total += (await stat(child)).size;
    } catch {
      /* a file that vanished mid-scan contributes nothing */
    }
  }
  return total;
}

/**
 * Inspect a candidate directory without touching it.
 *
 * @param {{ dataDir: string }} api
 * @param {any} target
 * @returns {Promise<any>}
 */
export async function inspectDataDir(api, target) {
  if (typeof target !== "string" || target.trim() === "") {
    throw codedError("bad-request", "target must be a directory path");
  }
  const wanted = target.trim();
  if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(wanted)) {
    throw codedError("bad-request", "target must be an absolute path");
  }
  const resolved = resolve(wanted);
  const current = resolve(api.dataDir);
  const defaultDir = defaultDataDir(envOf(api));
  // The default location is a restore: it may still hold the signpost a move left.
  const isDefault = samePath(resolved, defaultDir);

  if (isRoot(resolved)) {
    throw codedError("bad-request", "a filesystem root cannot be the data directory");
  }
  // The volume has to exist (`Z:/nope` is a typo); a missing directory on a real
  // volume is fine, the carry step makes it.
  if (!existsSync(parse(resolved).root)) {
    throw codedError("bad-request", `${parse(resolved).root} does not exist`);
  }
  if (samePath(resolved, current)) {
    throw codedError("datadir-same", "the target is already the data directory");
  }

  const exists = existsSync(resolved);
  const occupied = OCCUPANCY_MARKERS.some((marker) => existsSync(join(resolved, marker)));
  if (exists && occupied) {
    throw codedError("datadir-not-empty", `${resolved} already holds a session-navigator data directory`);
  }
  // A rollback removes what the copy wrote, so the target must start empty:
  // merging into existing files, or deleting them on failure, would both lose data.
  // The default directory is the one exception, and only for its own `.location`
  // pointer — coming back must not be refused by the file that made the move possible.
  const present = exists ? await readdir(resolved).catch(() => []) : [];
  const blocking = isDefault ? present.filter((name) => name !== LOCATION_FILE) : present;
  if (blocking.length > 0) {
    throw codedError(
      "datadir-not-empty",
      isDefault
        ? `${resolved} holds data from an earlier installation; clear it before restoring`
        : `${resolved} is not empty`,
    );
  }

  const writableNow = await writable(resolved);
  const sameVolume = parse(resolved).root.toLowerCase() === parse(current).root.toLowerCase();

  return {
    target: resolved,
    current,
    defaultDir,
    /** True when the target is the default location: this is a restore. */
    isDefault,
    exists,
    writable: writableNow,
    sameVolume,
    /** `move` is the only mode that deletes the old directory. */
    mode: sameVolume ? "move" : "copy",
    sizeBytes: exists ? await sizeOf(resolved) : 0,
    currentSizeBytes: await sizeOf(current),
  };
}

/**
 * `cp` serves both modes: it recurses, preserves timestamps and fails on a missing source.
 * @param {string} from
 * @param {string} to
 * @param {string[]} copied collects top-level names before copying, so a failure mid-copy can still roll back
 */
async function carry(from, to, copied) {
  await mkdir(to, { recursive: true });
  const names = await readdir(from).catch(() => []);
  copied.push(...names);
  await cp(from, to, { recursive: true, force: true, errorOnExist: false });
}

/**
 * Remove only what `carry` wrote, and the destination only if this migration created it.
 * @param {string} destination
 * @param {string[]} copied
 * @param {boolean} existed
 */
async function rollbackCopy(destination, copied, existed) {
  if (!existed) {
    await rm(destination, { recursive: true, force: true }).catch(() => {});
    return;
  }
  for (const name of copied) {
    await rm(join(destination, name), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * @param {any} api
 * @param {{ target?: any, mode?: any }} body
 * @returns {Promise<any>}
 */
export async function migrateDataDir(api, body) {
  const plan = await inspectDataDir(api, body?.target);
  // The plan decides, not the caller: `move` only on one volume, since removing
  // the source otherwise deletes rather than moves.
  const mode = plan.mode;
  if (!plan.writable) {
    throw codedError("bad-request", `${plan.target} is not writable`);
  }

  const source = resolve(api.dataDir);
  const destination = plan.target;
  const steps = [];
  /** @type {string[]} */
  let copied = [];

  // Step 3: from here on every other write route is refused, so the copy cannot
  // race a sidecar write into a half-updated document.
  api.migration = { target: destination, startedAt: Date.now() };

  try {
    // Chromium keeps its profile under the data directory, so a live helper would
    // share-lock its files against the copy. Closing also cancels a pending warmup.
    if (api.detachedOpen || api.detachedPending === true) {
      if (!(await api.detached.close())) throw codedError("bad-request", "the detached helper did not exit");
    }

    // Step 4: carry, then verify the copy before trusting it.
    await carry(source, destination, copied);
    steps.push("copied");
    const sourceSize = await sizeOf(source);
    const copiedSize = await sizeOf(destination);
    if (copiedSize < sourceSize) {
      throw codedError("bad-request", `copy is incomplete: ${copiedSize} of ${sourceSize} bytes`);
    }
    steps.push("verified");

    // Step 5: the new directory records itself, then the host switches over.
    api.reopen?.(destination);
    steps.push("reopened");

    await api.documents.settings.mutate((draft) => {
      draft.dataDir = { ...(draft.dataDir ?? {}), current: destination };
    });
    steps.push("recorded");

    // A restore lands on a directory still carrying the signpost of the move away;
    // settings is what a start reads first, so the file is now only misleading.
    if (plan.isDefault) {
      await rm(join(destination, LOCATION_FILE), { force: true }).catch(() => {});
      steps.push("signpost-cleared");
    }

    // Step 6: the old directory points at the new one, and `move` then deletes it.
    // Both modes write the pointer: the default directory is where the next start
    // looks, and deleting it outright would erase the only record of the move.
    writeFileSync(
      join(source, LOCATION_FILE),
      JSON.stringify({ movedTo: destination, mode, at: Date.now() }, null, 2),
      "utf8",
    );
    steps.push("pointer");

    if (mode === "move") {
      if (samePath(source, defaultDataDir(envOf(api)))) {
        // Keep the default directory as a signpost so the next start follows it.
        await pruneExcept(source, LOCATION_FILE);
        steps.push("pruned");
      } else {
        await rm(source, { recursive: true, force: true });
        steps.push("removed");
      }
    }

    return { target: destination, mode, steps, revision: (await api.documents.settings.read()).revision };
  } catch (error) {
    // Step 7: the old directory is never touched, so a failed migration costs the
    // copy and nothing else.
    api.reopen?.(source);
    api.documents.settings.invalidate();
    await rollbackCopy(destination, copied, plan.exists);
    throw error;
  } finally {
    api.migration = null;
    void api.startupEnhance?.sync?.();
  }
}

/**
 * @param {string} dir
 * @param {string} keep
 */
async function pruneExcept(dir, keep) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === keep) continue;
    await rm(join(dir, entry.name), { recursive: true, force: true });
  }
}

/**
 * The current location and what the settings document records, for the page.
 *
 * @param {{ dataDir: string, documents: any }} api
 * @returns {Promise<any>}
 */
export async function describeDataDir(api) {
  const document = await api.documents.settings.read();
  const recorded = document?.dataDir?.current ?? null;
  const env = envOf(api);
  const defaultDir = defaultDataDir(env);
  const atDefault = samePath(api.dataDir, defaultDir);
  const fromEnv = typeof env?.DSH_SE_DATA_DIR === "string" && env.DSH_SE_DATA_DIR.trim() !== "";
  const measured = await measureDataDir(api.dataDir);
  return {
    current: api.dataDir,
    recorded,
    defaultDir,
    atDefault,
    /** No chip when already home, and none when an env override pins the path. */
    restorable: !atDefault && !fromEnv,
    fromEnv,
    exists: existsSync(api.dataDir),
    ...measured,
  };
}

/** Ordered storage buckets; the settings page paints them in this order. */
const USAGE_KEYS = ["runtime", "cache", "essential", "trash", "wallpaper", "other"];

const ESSENTIAL_ROOT_FILES = new Set([LOCATION_FILE, "move-journal.v1.json", ...USERDATA_DOCUMENTS]);
const CACHE_ROOT_FILES = new Set(CACHE_DOCUMENTS);

/**
 * Which bucket a path under the data directory belongs to. `null` means the
 * directory mixes buckets, so its children decide.
 * @param {string[]} parts path segments below the data directory
 * @returns {"runtime" | "cache" | "essential" | "trash" | "wallpaper" | "other" | null}
 */
function usageCategory(parts) {
  const [top, second] = parts;
  if (top === "wallpaper") return "wallpaper";
  if (top === "trash") return "trash";
  if (top === "userdata") return "essential";
  if (top === "cache" || top === ".tmp" || top === ".component-staging") return "cache";
  if (top === "component") {
    if (second === undefined) return null;
    if (second === "runtime" || second.startsWith("runtime-")) return "runtime";
    if (second === "download") return "cache";
    return second === "state.v1.json" || second === "manifest.v1.json" || second === "pending-cleanup.v1.json"
      ? "essential"
      : "other";
  }
  if (top === "detached") {
    if (second === undefined) return null;
    if (second === "chromium") return "cache";
    if (second === "helper-app") return "runtime";
    return second === "window.json" ? "essential" : "other";
  }
  if (parts.length > 1) return "other";
  if (ESSENTIAL_ROOT_FILES.has(top)) return "essential";
  if (CACHE_ROOT_FILES.has(top)) return "cache";
  return "other";
}

/**
 * One walk for the total, the per-type breakdown and the top-level contents.
 * @param {string} dir
 * @returns {Promise<{ sizeBytes: number, usage: { key: string, bytes: number }[], contents: { name: string, bytes: number, directory: boolean }[] }>}
 */
async function measureDataDir(dir) {
  const totals = new Map(USAGE_KEYS.map((key) => [key, 0]));
  /** @type {{ name: string, bytes: number, directory: boolean }[]} */
  const contents = [];
  /** @param {string} current @param {string[]} parts @param {ReturnType<typeof usageCategory>} category */
  async function walk(current, parts, category) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return 0;
    }
    let total = 0;
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) {
        const nextParts = category === null ? [...parts, entry.name] : parts;
        total += await walk(child, nextParts, category ?? usageCategory(nextParts));
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const bytes = (await stat(child)).size;
        const key = category ?? usageCategory([...parts, entry.name]) ?? "other";
        totals.set(key, totals.get(key) + bytes);
        total += bytes;
      } catch {
        /* vanished mid-scan */
      }
    }
    return total;
  }

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { sizeBytes: 0, usage: USAGE_KEYS.map((key) => ({ key, bytes: 0 })), contents };
  }
  for (const entry of entries) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      const parts = [entry.name];
      contents.push({ name: entry.name, bytes: await walk(child, parts, usageCategory(parts)), directory: true });
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const bytes = (await stat(child)).size;
      const key = usageCategory([entry.name]) ?? "other";
      totals.set(key, totals.get(key) + bytes);
      contents.push({ name: entry.name, bytes, directory: false });
    } catch {
      /* vanished mid-scan */
    }
  }
  contents.sort((a, b) => a.name.localeCompare(b.name));
  const usage = USAGE_KEYS.map((key) => ({ key, bytes: totals.get(key) }));
  return { sizeBytes: usage.reduce((sum, entry) => sum + entry.bytes, 0), usage, contents };
}

/**
 * Read the `.location` pointer of a directory, if it has one.
 * @param {string} dir
 * @returns {{ movedTo: string, mode?: string } | null}
 */
export function readLocation(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, LOCATION_FILE), "utf8"));
    if (typeof parsed?.movedTo !== "string") return null;
    return { movedTo: parsed.movedTo, mode: parsed.mode };
  } catch {
    return null;
  }
}
