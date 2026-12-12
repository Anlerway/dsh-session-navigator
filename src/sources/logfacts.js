/**
 * A listing needs one fact from a log: has this conversation had a turn yet. DSH caches it only for sessions it listed
 * itself, so a log found by directory scan has no record; liveness is not here (packages/api/session-controller/src/
 * list.ts:120). The answer is in the file head, a concatenation of zstd frames (see dsh/zstd.js).
 */

import { open, readFile, stat } from "node:fs/promises";

import { decompressFrame, scanZstdFrames } from "../dsh/zstd.js";

/** How many bytes of a large log are read to find the first turn. */
const HEAD_BYTES = 64 * 1024;

/** Logs at or below this size are read whole: one read beats two. */
const SMALL_BYTES = 256 * 1024;

/** How many frames of a large log's head are decompressed to find the first turn. */
const HEAD_FRAMES = 3;

/** How many log facts are cached. A listing re-runs on every keystroke, and a 512-entry FIFO is smaller than a real
 * install, so it would evict exactly what the next refresh needs and reopen 5000 logs each time; this size costs a few
 * hundred KB, far less than the traversal it saves. */
const CACHE_LIMIT = 20000;

/** `turn/start` inside a JSONL event line, without parsing the whole line. */
const TURN_START = /"type"\s*:\s*"turn\/start"/;

/** logPath → facts plus the file version they describe. Keyed by path rather than `path|size|mtime`: a rewritten log
 * replaces its own entry instead of leaving a stale one to expire.
 * @type {Map<string, { size: number | null, mtime: number | null, facts: { turnStart: boolean | null } }>} */
const cache = new Map();

/** Drop every cached answer. Tests use it; production does not need it, since the key carries size and mtime and a
 * changed log misses on its own. */
export function clearLogFacts() {
  cache.clear();
}

/**
 * The one fact a log gives a listing; `null` when the log cannot be read.
 *
 * @param {string | null | undefined} logPath
 * @param {number | null} [sizeBytes] size from the header scan
 * @param {number | null} [mtimeMs] mtime from the header scan
 * @returns {Promise<{ turnStart: boolean | null } | null>}
 */
export async function readLogFacts(logPath, sizeBytes, mtimeMs) {
  if (typeof logPath !== "string" || logPath === "") return null;
  const size = Number.isFinite(sizeBytes) ? Number(sizeBytes) : null;
  const mtime = Number.isFinite(mtimeMs) ? Number(mtimeMs) : null;
  const cached = cache.get(logPath);
  // The version comes from the header scan that just stat'ed the log: a log appended between two reads misses here and
  // is re-read by the next snapshot; when the scan had no stat, both fields are null and the entry is reused as is.
  if (cached !== undefined && cached.size === size && cached.mtime === mtime) {
    cache.delete(logPath);
    cache.set(logPath, cached);
    return cached.facts;
  }

  let facts = null;
  try {
    facts = await scanLog(logPath, size);
  } catch {
    // Mid-rewrite, permission trouble, odd frames: a listing must not fail because one row could not be classified.
    facts = null;
  }
  if (facts) remember(logPath, size, mtime, facts);
  return facts;
}

/**
 * @param {string} logPath
 * @param {number | null} size
 * @param {number | null} mtime
 * @param {{ turnStart: boolean | null }} facts
 */
function remember(logPath, size, mtime, facts) {
  cache.delete(logPath);
  cache.set(logPath, { size, mtime, facts });
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Classify one log.
 * @param {string} logPath
 * @param {number | null} sizeBytes
 * @returns {Promise<{ turnStart: boolean | null } | null>}
 */
async function scanLog(logPath, sizeBytes) {
  const size = Number.isFinite(sizeBytes) ? Number(sizeBytes) : (await stat(logPath)).size;
  if (size === 0) return { turnStart: false };

  if (size <= SMALL_BYTES) {
    const buf = await readFile(logPath);
    const scan = scanZstdFrames(buf);
    if (scan.frames.length === 0) return null;
    return { turnStart: TURN_START.test(framesText(buf, scan.frames)) };
  }

  // The first turn sits at the start of the file, so only the head is read; a head without a turn is "unknown", never "blank".
  const head = await readHead(logPath, size);
  return { turnStart: head === null ? null : TURN_START.test(head) ? true : null };
}

/**
 * The decompressed text of the first frames of a log.
 * @param {string} logPath
 * @param {number} size
 * @returns {Promise<string | null>}
 */
async function readHead(logPath, size) {
  const want = Math.min(size, HEAD_BYTES);
  const handle = await open(logPath, "r");
  try {
    const buf = Buffer.allocUnsafe(want);
    const { bytesRead } = await handle.read(buf, 0, want, 0);
    const scan = scanZstdFrames(buf.subarray(0, bytesRead));
    if (scan.frames.length === 0) return null;
    return framesText(buf.subarray(0, bytesRead), scan.frames.slice(0, HEAD_FRAMES));
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * @param {Buffer} buf
 * @param {Array<{ start: number, end: number }>} frames
 * @returns {string}
 */
function framesText(buf, frames) {
  const parts = [];
  for (const frame of frames) parts.push(decompressFrame(buf, frame));
  return Buffer.concat(parts).toString("utf8");
}
