/**
 * Answers a previous run already paid for: session headers (heads.js) and projection facts (projcache.js), reused only
 * while size and timestamps match. Derived, so deleting it costs one full scan. The `.v1` in its name is a slot.
 * @module src/sources/manifest
 */

import { readFile } from "node:fs/promises";

import { writeAtomic } from "../store/sidecar.js";

/** Schema version of the payload below. Bump it whenever a stored header (heads.js `normalizeHeader`) or fact
 * (projcache.js `factsOf`) changes shape, or the old shape leaks into the domain layer as silently missing fields. */
const MANIFEST_VERSION = 1;

/**
 * @typedef {object} LogEntry
 * @property {number} size bytes of the log this header was decoded from
 * @property {number} mtimeMs
 * @property {number} ctimeMs
 * @property {object} header the decoded header, exactly as normalizeHeader built it
 * @property {boolean | null} [turnStart] absent when the log could not be read
 */

/**
 * @typedef {object} FactEntry
 * @property {number} size bytes of the projection cache file
 * @property {number} mtimeMs
 * @property {number} version the PROJCACHE_VERSION those facts were read under
 * @property {object} facts
 */

/**
 * Does this entry still describe the file it described? `ctimeMs` is optional and only log entries carry it: cache files
 * are keyed by size+mtime alone, matching the pair projcache.js keeps in memory, so both caches agree on "what changed".
 *
 * @param {{ size: number, mtimeMs: number, ctimeMs?: number }} entry
 * @param {{ size: number, mtimeMs: number, ctimeMs?: number }} info
 * @returns {boolean}
 */
export function sameVersion(entry, info) {
  if (entry.size !== info.size) return false;
  if (entry.mtimeMs !== info.mtimeMs) return false;
  if (entry.ctimeMs === undefined || info.ctimeMs === undefined) return true;
  return entry.ctimeMs === info.ctimeMs;
}

/**
 * @param {any} value
 * @returns {value is number}
 */
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validate one stored header entry; a bad one is dropped. The user can edit or truncate the file and it feeds the
 * domain layer directly, so every field is checked here once.
 * @param {any} entry
 * @param {string} logPath the key it was stored under
 * @returns {LogEntry | null} */
function logEntryOf(entry, logPath) {
  if (!entry || typeof entry !== "object") return null;
  if (!finiteNumber(entry.size) || !finiteNumber(entry.mtimeMs) || !finiteNumber(entry.ctimeMs)) return null;
  const header = entry.header;
  if (!header || typeof header !== "object") return null;
  if (typeof header.id !== "string" || header.id === "") return null;
  if (entry.turnStart !== undefined && entry.turnStart !== null && typeof entry.turnStart !== "boolean") return null;
  const clean = {
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    ctimeMs: entry.ctimeMs,
    // The path is the key and the source of truth for the header: a hand-edited copy cannot point the row at another log.
    header: { ...header, logPath },
  };
  if (entry.turnStart !== undefined) clean.turnStart = entry.turnStart;
  return clean;
}

/**
 * @param {any} entry
 * @returns {FactEntry | null}
 */
function factEntryOf(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (!finiteNumber(entry.size) || !finiteNumber(entry.mtimeMs)) return null;
  if (!Number.isInteger(entry.version)) return null;
  if (!entry.facts || typeof entry.facts !== "object") return null;
  return { size: entry.size, mtimeMs: entry.mtimeMs, version: entry.version, facts: entry.facts };
}

/**
 * Read the manifest, treating any damage as "nothing learned yet". Missing file, replaced mid-read, broken JSON, wrong
 * version, one bad entry: only the surviving entries come back, and the caller falls back to the plain read path that
 * existed before this module.
 *
 * @param {string} filePath absolute path of the manifest
 * @returns {Promise<{ logs: Map<string, LogEntry>, facts: Map<string, FactEntry> }>}
 */
export async function readManifest(filePath) {
  /** @type {Map<string, LogEntry>} */
  const logs = new Map();
  /** @type {Map<string, FactEntry>} */
  const facts = new Map();
  if (typeof filePath !== "string" || filePath === "") return { logs, facts };
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return { logs, facts };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { logs, facts };
  }
  if (parsed?.version !== MANIFEST_VERSION) return { logs, facts };
  for (const [logPath, entry] of Object.entries(parsed?.logs ?? {})) {
    const clean = logEntryOf(entry, logPath);
    if (clean !== null) logs.set(logPath, clean);
  }
  for (const [sessionId, entry] of Object.entries(parsed?.facts ?? {})) {
    const clean = factEntryOf(entry);
    if (clean !== null) facts.set(sessionId, clean);
  }
  return { logs, facts };
}

/**
 * Write the manifest atomically, replacing the previous one. The write is a full rebuild: entries this scan did not find
 * are gone, which is what keeps the file in step with the home actually being read. Side effect: writes a file.
 *
 * @param {string} filePath absolute path of the manifest
 * @param {string} tmpDir same-volume scratch directory for the atomic swap
 * @param {Map<string, LogEntry>} logs
 * @param {Map<string, FactEntry>} facts
 * @returns {Promise<void>}
 */
export async function writeManifest(filePath, tmpDir, logs, facts) {
  const payload = {
    version: MANIFEST_VERSION,
    writtenAt: Date.now(),
    logs: Object.fromEntries(logs),
    facts: Object.fromEntries(facts),
  };
  await writeAtomic(filePath, tmpDir, JSON.stringify(payload));
}
