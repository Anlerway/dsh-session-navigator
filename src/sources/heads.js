/**
  * The L2 data source: session headers on disk (`<dshHome>/sessions/<encProject>/<encSessionId>/session.v4.jsonl.zstd`),
  * a row of zstd frames whose first is `{ type:"session", version, id, createdAt, cwd }`. Decoding only that frame proves
  * the session exists and that id/cwd are real (`identity` is only a claim). Discovery walks directories, names opaque.
 */

import { readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { STAGING_MARKER_PREFIX, isStagingDir } from "../fs-staging.js";
import { readFirstRecord } from "../dsh/zstd.js";
import { sameVersion } from "./manifest.js";
// The log name and format version belong to the writer, sources/artifact.js, so a bump is a single edit.
import { SESSION_FORMAT_VERSION, SESSION_LOG_FILE } from "./artifact.js";

export { SESSION_FORMAT_VERSION, SESSION_LOG_FILE };

/**
 * @param {string} dshHome
 * @returns {string} the sessions root
 */
function sessionsDir(dshHome) {
  return join(dshHome, "sessions");
}

/** Shape a decoded header line the way the domain layer wants it; `null` when it is not a header or the version is unknown.
 * @param {any} raw
 * @param {{ logPath?: string, sizeBytes?: number, mtimeMs?: number }} [meta]
 * @returns {object | null} */
function normalizeHeader(raw, meta = {}) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type !== "session") return null;
  if (!Number.isInteger(raw.version) || raw.version < 1) return null;
  return {
    id: String(raw.id ?? ""),
    formatVersion: raw.version,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
    cwd: typeof raw.cwd === "string" ? raw.cwd : null,
    isSeeded: raw.isSeeded === true,
    delegationDepth: Number.isFinite(raw.delegationDepth) ? raw.delegationDepth : 0,
    agentPreset: typeof raw.agentPreset === "string" ? raw.agentPreset : null,
    parentSession: typeof raw.parentSession === "string" ? raw.parentSession : null,
    origin: typeof raw.origin === "string" ? raw.origin : null,
    logPath: meta.logPath ?? null,
    sizeBytes: Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : null,
    // With size this forms the tail-facts cache key (sources/logfacts.js): only a changed log needs a re-read.
    mtimeMs: Number.isFinite(meta.mtimeMs) ? meta.mtimeMs : null,
  };
}

/**
  * Decoded headers, one per log. A header changes only when DSH rewrites the log, which moves size/mtime/ctime; decoding
  * the same bytes again costs 95µs per session, 444ms per refresh of 5000, for an answer already in memory. ctime counts
  * too: a rewrite can land on the same size, or the same mtime on a coarse filesystem, while inode change time moves.
 *
 * @type {Map<string, { key: string, header: object }>}
 */
const headerCache = new Map();

/** How many decoded headers are cached: one entry is a small object. */
const HEADER_CACHE_LIMIT = 20000;

/**
 * @param {{ size: number, mtimeMs: number, ctimeMs: number }} info
 * @returns {string}
 */
function versionKeyOf(info) {
  return `${info.size}\u0000${info.mtimeMs}\u0000${info.ctimeMs}`;
}

/** Remember a header, trimming the map to its cap and moving the newest use to the end. @param {string} logPath
 * @param {string} key
 * @param {object} header */
function rememberHeader(logPath, key, header) {
  headerCache.delete(logPath);
  headerCache.set(logPath, { key, header });
  while (headerCache.size > HEADER_CACHE_LIMIT) {
    const oldest = headerCache.keys().next().value;
    if (oldest === undefined) break;
    headerCache.delete(oldest);
  }
}

/** Drop headers of logs this walk did not find (else a home the user left keeps its headers until the process ends;
  * the walk is the only moment holding the set of existing logs). @param {Set<string>} live */
function sweepHeaderCache(live) {
  for (const logPath of headerCache.keys()) {
    if (!live.has(logPath)) headerCache.delete(logPath);
  }
}

/** Drop every cached header. Tests use it; production does not, since a rewritten log simply misses. */
export function clearHeaderCache() {
  headerCache.clear();
}

/** Read one session header, reusing the last decode while the log is unchanged; the `stat` it was decoded against comes
 * back too, so the manifest needs no second stat.
 * @param {string} logPath
 * @param {import("node:fs").Stats | null} [knownInfo]
 * @returns {Promise<{ header: object, info: import("node:fs").Stats } | null> } */
async function readSessionHeader(logPath, knownInfo) {
  /** @type {import("node:fs").Stats | null} */
  let info = knownInfo ?? null;
  if (info === null) {
    try {
      // The log size is the list's size column, and with mtime it is also the key for a cached decode.
      info = await stat(logPath);
    } catch {
      // A log the walk just saw is now gone: report absence, not a read failure.
      headerCache.delete(logPath);
      return null;
    }
  }
  const key = versionKeyOf(info);
  const cached = headerCache.get(logPath);
  if (cached !== undefined && cached.key === key) {
    rememberHeader(logPath, key, cached.header);
    return { header: cached.header, info };
  }
  try {
    const raw = await readFirstRecord(logPath);
    const header = normalizeHeader(raw, { logPath, sizeBytes: info.size, mtimeMs: info.mtimeMs });
    if (header === null) {
      headerCache.delete(logPath);
      return null;
    }
    rememberHeader(logPath, key, header);
    return { header, info };
  } catch {
    headerCache.delete(logPath);
    return null;
  }
}

/** `session.v<N>.jsonl.zstd`: the format version lives in the file name. */
const LOG_NAME = /^session\.v(\d+)\.jsonl\.zstd$/;

/** How many headers decode at once: each keeps a file open plus a small buffer, so hundreds at once would mean hundreds
  * of fds and tens of MB of buffers, while the plugin shares the process with DSH. */
const HEAD_CONCURRENCY = 8;

/** Run `fn` over `items`, at most `limit` in flight, keeping order.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>} */
async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/** The newest log in a session directory, or `null`. Names carry the format version, so joining the current constant
 * would silently lose sessions another version wrote; listing keeps old logs, and the highest version reads once.
 * @param {string} dir
 * @returns {Promise<string | null>} */
async function newestLog(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  let best = null;
  let bestVersion = -1;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = LOG_NAME.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    if (version > bestVersion) {
      bestVersion = version;
      best = entry.name;
    }
  }
  return best === null ? null : join(dir, best);
}

/**
  * Discover every session log under `<dshHome>/sessions`. The two-level layout (`<project>/<session>/<file>`) is walked
  * defensively: stray files and extra nesting are skipped, never thrown, so a data-directory quirk cannot take the app
  * down. The innermost level is the expensive one (it only learns the format version in the name); `known`, the
  * manifest's log table, answers from recorded stats, so only new, renamed, or vanished records are listed. Sorted by
  * path, so a duplicate id always resolves the same way.
 *
 * @param {string} dshHome
 * @param {{ known?: Map<string, { size: number, mtimeMs: number, ctimeMs?: number }> }} [options]
 * @returns {Promise<Array<{ logPath: string, projectDir: string, info: import("node:fs").Stats | null }>>}
 */
export async function discoverLogs(dshHome, options = {}) {
  const root = sessionsDir(dshHome);
  /** @type {Array<{ logPath: string, projectDir: string, info: import("node:fs").Stats | null }>} */
  const found = [];
  /** @type {Array<{ dir: string, projectDir: string, knownPath: string | null }>} */
  const sessionDirs = [];

  // Session directory → the log last found in it: a log path is `<dir>/<name>`, so the directory is the join key.
  /** @type {Map<string, string>} */
  const knownByDir = new Map();
  for (const logPath of options.known?.keys() ?? []) knownByDir.set(dirname(logPath), logPath);

  let projects;
  try {
    projects = await readdir(root, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = join(root, project.name);
    let sessions;
    try {
      sessions = await readdir(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const staged = new Set();
    for (const session of sessions) {
      if (!session.isDirectory()) {
        if (session.isFile() && session.name.startsWith(STAGING_MARKER_PREFIX)) {
          staged.add(resolve(projectDir, session.name.slice(STAGING_MARKER_PREFIX.length)));
        }
        continue;
      }
      const dir = join(projectDir, session.name);
      // A purge stages a copy for DSH.deleteSession; it is not a session the plugin should list.
      if (staged.has(resolve(dir)) || isStagingDir(dir)) continue;
      sessionDirs.push({ dir, projectDir: project.name, knownPath: knownByDir.get(dir) ?? null });
    }
  }

  await mapLimit(sessionDirs, HEAD_CONCURRENCY, async (entry) => {
    /** @type {import("node:fs").Stats | null} */
    let info = null;
    let logPath = null;
    if (entry.knownPath !== null) {
      try {
        info = await stat(entry.knownPath);
        logPath = entry.knownPath;
      } catch {
        // Written by a newer version, renamed, or gone: ask the directory. An upgraded session just reads once more.
        info = null;
      }
    }
    if (logPath === null) logPath = await newestLog(entry.dir);
    if (logPath !== null) found.push({ logPath, projectDir: entry.projectDir, info });
  });

  found.sort((a, b) => (a.logPath < b.logPath ? -1 : a.logPath > b.logPath ? 1 : 0));
  return found;
}

/**
  * Read every session header under the sessions root and report the file versions behind them. `known` is the manifest's
  * log table: a recorded path whose size/mtime/ctime still match is not opened — with 5000 sessions that is the
  * difference between ~440ms of first-frame decoding and nothing; the rest decode as usual.
 *
 * @param {string} dshHome
 * @param {{ known?: Map<string, { size: number, mtimeMs: number, ctimeMs?: number, header: object }> }} [options]
 * @returns {Promise<{ headers: Map<string, object>, logs: Map<string, { size: number, mtimeMs: number, ctimeMs: number, header: object }> }>}
 */
export async function scanHeaders(dshHome, options = {}) {
  const known = options.known ?? null;
  const logs = await discoverLogs(dshHome, { known });
  const results = await mapLimit(logs, HEAD_CONCURRENCY, async (found) => {
    const prior = known?.get(found.logPath);
    // The manifest has an answer for this file version: no open, no decode.
    if (prior && found.info && sameVersion(prior, found.info)) {
      // Keep the in-process cache in step: log facts key off it, so reopening the log would waste the manifest.
      rememberHeader(found.logPath, versionKeyOf(found.info), prior.header);
      return { logPath: found.logPath, header: prior.header, info: found.info };
    }
    const read = await readSessionHeader(found.logPath, found.info);
    return read === null ? null : { logPath: found.logPath, header: read.header, info: read.info };
  });

  /** @type {Map<string, object>} */
  const headers = new Map();
  /** @type {Map<string, { size: number, mtimeMs: number, ctimeMs: number, header: object }>} */
  const entries = new Map();
  for (const result of results) {
    if (!result?.header?.id) continue;
    entries.set(result.logPath, {
      size: result.info.size,
      mtimeMs: result.info.mtimeMs,
      ctimeMs: result.info.ctimeMs,
      header: result.header,
    });
    // discoverLogs sorts by path and a Map keeps the first write, so two copies of one id get the same header every scan,
    // regardless of which parallel read finishes first.
    if (!headers.has(result.header.id)) headers.set(result.header.id, result.header);
  }
  // This walk just listed every log under home, so a cached path it did not see belongs to a home no longer read.
  sweepHeaderCache(new Set(logs.map((entry) => entry.logPath)));
  return { headers, logs: entries };
}

/**
  * Read every session header under the sessions root.
 *
 * @param {string} dshHome
 * @param {{ known?: Map<string, any> }} [options] see `scanHeaders`
 * @returns {Promise<Map<string, object>>} sessionId → header
 */
export async function readAllHeaders(dshHome, options = {}) {
  return (await scanHeaders(dshHome, options)).headers;
}
