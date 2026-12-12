/**
 * L1 source: DSH's own projection cache, one small JSON per session (`rows[key] = { seq, val }` under
 * `<dshHome>/storages/session_projcache/sessions/<id>.json`) — one small parse against 5 MB of log decoding. Not
 * authoritative: corrupt, stale or unknown version all degrade to "no cached facts" rather than failing the listing.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { sameVersion } from "./manifest.js";

/** The projection cache format version this reader understands. */
export const PROJCACHE_VERSION = 7;

/** The absolute projection cache directory under one DSH home.
 * @param {string} dshHome
 * @returns {string} */
export function projcacheDir(dshHome) {
  return join(dshHome, "storages", "session_projcache", "sessions");
}

/** Read one `{ seq, val }` row, accepting both the wrapped and the bare shape.
 * @param {any} rows
 * @param {string} key
 * @returns {any} the row's value, or `undefined` */
function valueOf(rows, key) {
  const row = rows?.[key];
  if (row === undefined || row === null) return undefined;
  return typeof row === "object" && "val" in row ? row.val : row;
}

/** Pull the listing facts this plugin needs out of one cache record.
 * @param {any} record `record` from the cache file
 * @returns {object} */
function factsOf(record) {
  const rows = record?.rows ?? {};
  const identity = record?.identity ?? {};
  const listMeta = valueOf(rows, "sessionListMetadata") ?? {};
  const stats = valueOf(rows, "sessionStats") ?? {};
  const usage = valueOf(rows, "tokenUsage") ?? {};
  const pressure = valueOf(rows, "contextPressure") ?? {};

  const createdAt = Number.isFinite(identity.createdAt) ? identity.createdAt : undefined;
  const lastPromptAt = Number.isFinite(listMeta.lastPromptAt) ? listMeta.lastPromptAt : undefined;

  return {
    title: typeof valueOf(rows, "title") === "string" ? valueOf(rows, "title") : null,
    lastPromptAt: lastPromptAt ?? null,
    createdAt: createdAt ?? null,
    // Sort key: a session without a prompt yet sorts by its creation time.
    activityAt: Math.max(createdAt ?? 0, lastPromptAt ?? 0) || null,
    blank: listMeta.blank === true,
    cwd: typeof identity.cwd === "string" ? identity.cwd : null,
    identity,
    stats: {
      turns: numberOr(stats.turns),
      steps: numberOr(stats.steps),
      llmMs: numberOr(stats.llmMs),
      ttftMs: numberOr(stats.ttftMs),
      toolMs: numberOr(stats.toolMs),
    },
    tokenUsage: {
      uncachedInputTokens: numberOr(usage?.totals?.uncachedInputTokens),
      outputTokens: numberOr(usage?.totals?.outputTokens),
      cacheReadTokens: numberOr(usage?.totals?.cacheReadTokens),
      cacheWriteTokens: numberOr(usage?.totals?.cacheWriteTokens),
    },
    contextPressure: {
      surfaceTokens: numberOr(pressure.surfaceTokens),
      contextWindow: numberOr(pressure.contextWindow),
      pressureTokens: numberOr(pressure.pressureTokens),
    },
    workingDirectory: stringOrNull(valueOf(rows, "workingDirectory")),
    agentPreset: stringOrNull(valueOf(rows, "agentPreset")),
    modelSelection: valueOf(rows, "modelSelection") ?? null,
  };
}

/**
 * @param {any} value
 * @returns {number}
 */
function numberOr(value) {
  return Number.isFinite(value) ? value : 0;
}

/**
 * @param {any} value
 * @returns {string | null}
 */
function stringOrNull(value) {
  return typeof value === "string" ? value : null;
}

/**
 * Read one cache file and project its facts; `null` when it is missing, unreadable, not JSON or an unknown version, and
 * never a throw.
 *
 * @param {string} filePath
 * @returns {Promise<{ sessionId: string, version: number, facts: object } | null>}
 */
export async function readProjcacheFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed?.version !== PROJCACHE_VERSION) return null;
  const record = parsed.record;
  if (!record || typeof record !== "object") return null;
  return {
    sessionId: filePath.replace(/^.*[\\/]/, "").replace(/\.json$/, ""),
    version: parsed.version,
    facts: factsOf(record),
  };
}

/**
 * Parsed cache files by absolute path. One small file per session while `/bootstrap` wants the whole set per request (even
 * for one a single click produces): 140 ms on a 69-session home, nearly all of it re-reading 32 MB of unchanged JSON. Size
 * and mtime move when DSH rewrites a file, so they are the validity key — unchanged reuses, changed re-reads. A session
 * DSH deleted stays gone: no file, no entry.
 *
 * @type {Map<string, { key: string, entry: { sessionId: string, version: number, facts: object } | null }>}
 */
const fileCache = new Map();

/** How many cache files are parsed at once: an unbounded `Promise.all` means 173 open handles and an unasked-for parse
 * spike (hundreds of MB on a big directory), while eight — as in src/sources/heads.js — already saturates the disk. */
const MAP_CONCURRENCY = 8;

/**
 * Run `task` over `items` with at most `limit` in flight, returning results in input order (order keeps the built map
 * identical to a sequential read; otherwise rows shuffle between two identical requests and get blamed on something else).
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<R>} task
 * @returns {Promise<R[]>}
 */
async function mapLimit(items, limit, task) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const at = next;
      // No await between the check and the increment, so two workers cannot take the same index.
      next += 1;
      out[at] = await task(items[at]);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Read every projection cache record in a directory. A missing directory is no error (a new home has no cache yet and the
 * caller falls back to session headers). `known` is the manifest's fact table (sources/manifest.js) keyed by session id:
 * when the file still has the size and mtime last stat'ed, the answer comes from there with nothing opened or parsed.
 * Each record carries the `size`/`mtimeMs` it was read against, so handing back a new manifest needs no second stat. The
 * version check is not a second `sameVersion`: DSH raises PROJCACHE_VERSION when the on-disk shape changes, and
 * old-schema facts are exactly what a manifest must never serve.
 *
 * @param {string} dir
 * @param {{ known?: Map<string, { size: number, mtimeMs: number, version: number, facts: object }> }} [options]
 * @returns {Promise<Map<string, { version: number, facts: object, size: number, mtimeMs: number }>>}
 */
export async function readProjcache(dir, options = {}) {
  /** @type {Map<string, { version: number, facts: object, size: number, mtimeMs: number }>} */
  const out = new Map();
  const known = options.known ?? null;
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return out;
  }
  const files = names.filter((name) => name.endsWith(".json"));
  const read = await mapLimit(files, MAP_CONCURRENCY, async (name) => {
    const filePath = join(dir, name);
    let info;
    try {
      info = await stat(filePath);
    } catch {
      // Deleted between readdir and stat: DSH removed this session.
      fileCache.delete(filePath);
      return null;
    }
    const key = `${info.mtimeMs}:${info.size}`;
    const cached = fileCache.get(filePath);
    let entry;
    if (cached && cached.key === key) {
      entry = cached.entry;
    } else {
      const prior = known?.get(name.slice(0, -".json".length));
      if (prior && prior.version === PROJCACHE_VERSION && sameVersion(prior, info)) {
        // The manifest answered, shaped like a freshly parsed entry so the in-process cache can hold it.
        entry = { sessionId: name.slice(0, -".json".length), version: prior.version, facts: prior.facts };
      } else {
        entry = await readProjcacheFile(filePath);
      }
      fileCache.set(filePath, { key, entry });
    }
    return entry
      ? [entry.sessionId, { version: entry.version, facts: entry.facts, size: info.size, mtimeMs: info.mtimeMs }]
      : null;
  });
  for (const row of read) if (row) out.set(row[0], row[1]);
  // Keep the in-memory map within what is on disk, or facts for sessions DSH deleted survive until the plugin restarts.
  const live = new Set(files.map((name) => join(dir, name)));
  for (const key of [...fileCache.keys()]) {
    if (dirname(key) === dir && !live.has(key)) fileCache.delete(key);
  }
  return out;
}

/** Drop the parsed-file cache. Correctness does not need it (the stat key expires on its own), but tests want a clean
 * start, and a caller that edited a cache file by hand wants the next read to see it without waiting for a new mtime. */
export function clearProjcacheCache() {
  fileCache.clear();
}
