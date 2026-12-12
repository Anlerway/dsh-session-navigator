/**
 * The session content index and its disk cache. The conversation lives only in the log (63 files, 106 MB compressed,
 * 6.5 s to read here), re-read only when changed; the JSON cache is derived and never an error.
 * @module src/sources/content
 */
import { mkdir, readFile, rm, stat } from "node:fs/promises";

import { readArtifact } from "./artifact.js";
import { turnsOf } from "../domain/export.js";
import { writeAtomic } from "../store/sidecar.js";

// How much wall clock one request may spend building the index before answering: a keystroke waits on this number.
 // 700 ms (one big log) made the first content search after a restart feel hung; 150 ms is one or two frames of the same
 // work, and the client asks again during a cold index — more round trips bought for a shorter wait.
const DEFAULT_BUDGET_MS = 150;

/** The longest needle the route accepts: a paragraph is not a search. */
export const MAX_NEEDLE = 120;

/** Hits per response: the list cannot draw more. */
export const MAX_HITS = 200;

// Bumped whenever the on-disk shape changes; an older file is ignored, not read. v2: v1's turn table lost every
 // assistant message, so it answered "no match" to words the agent really said, and with the signal unchanged the wrong
 // answer never healed.
const CACHE_VERSION = 2;

/** The two voices session search covers: what was asked and what was answered. */
const SEARCHABLE_ROLES = new Set(["user", "assistant"]);

/** How much text one session contributes: DSH compacts long conversations, but restored or tool-heavy ones still hold
  * several MB while a hit shows one line of context. 20000 characters is about an hour of conversation. */
const MAX_TEXT = 20000;

/** Where an over-long conversation is cut. */
const TEXT_HEAD = 12000;

/** How far behind memory an in-progress build may leave the file. */
const FLUSH_AFTER_MS = 3000;

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The in-process session content index, optionally mirrored to a disk file. Options inject the log reader, the turn
 * extractor, the budget, the store and the clock.
 *
 * @param {{
 *   read?: typeof readArtifact,
 *   turns?: typeof turnsOf,
 *   budgetMs?: number,
 *   store?: { path: string, tmpDir: string } | null,
 *   now?: () => number,
 * }} [options]
 */
export function createContentIndex(options = {}) {
  const read = options.read ?? readArtifact;
  const turns = options.turns ?? turnsOf;
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  /** Cache file location; null disables the file entirely (tests, another root). No setting gates it: a store means
   * writing. */
  const store = options.store ?? null;
  const now = options.now ?? (() => Date.now());

  /** @type {Map<string, { sig: string, text: string, lower: string }>} */
  const entries = new Map();
  /** @type {{ id: string, sig: string, logPath: string }[]} */
  let queue = [];
  let total = 0;
  /** The slice being spent; a second caller waits instead of doubling the work. */
  let inFlight = null;
  /** The one and only read of the cache file; never reset, since re-reading would undo a cache deletion. */
  let opening = null;
  /** True while memory holds something the file does not. */
  let dirty = false;
  /** The file's byte size as last seen by this process. */
  let bytes = 0;
  let lastFlushAt = 0;

  const sigOf = (session) =>
    [session.logPath ?? "", session.sizeBytes ?? 0, session.activityAt ?? 0].join("\u0000");

  /** Whether there is a file to write at all. Reads no setting, so it cannot fail. */
  const cacheOn = () => store !== null;

  /** One log as plain text: what the user asked and what the agent answered, with no tools, reasoning, or context DSH
   * injects every turn. Must be awaited: using the promise as a value yields an empty index that looks like "no match". */
  async function textOf(logPath) {
    const artifact = await read(logPath, { tolerateTail: true });
    const parts = [];
    for (const turn of turns(artifact?.events ?? [])) {
      if (!SEARCHABLE_ROLES.has(turn.role)) continue;
      if (turn.text) parts.push(turn.text);
    }
    return clampText(parts.join("\n"));
  }

  /** Long conversations keep head and tail and drop the middle: an ellipsis marks the seam. Restored entries keep the
   * text they were built with, and this cap does not bump the version — a bump would charge everyone a full rebuild. */
  function clampText(text) {
    if (text.length <= MAX_TEXT) return text;
    return text.slice(0, TEXT_HEAD) + "\n…\n" + text.slice(TEXT_HEAD - MAX_TEXT);
  }

  /** Load the cache once, if this build understands it. Restored entries carry their original signal so sync can drop
   * the ones whose log moved on; parsed whole, since 1 MB takes milliseconds. */
  async function readCache() {
    if (!cacheOn()) return { restored: 0 };
    let text;
    try {
      text = await readFile(store.path, "utf8");
    } catch {
      // No cache yet is a normal first run, not a failure.
      return { restored: 0 };
    }
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Half written or hand-edited: ignore it and overwrite later.
      return { restored: 0 };
    }
    if (!parsed || parsed.version !== CACHE_VERSION) return { restored: 0 };
    const sessions = parsed.sessions;
    if (!sessions || typeof sessions !== "object") return { restored: 0 };
    let restored = 0;
    for (const [id, record] of Object.entries(sessions)) {
      if (!record || typeof record.sig !== "string" || typeof record.text !== "string") continue;
      entries.set(id, { sig: record.sig, text: record.text, lower: record.text.toLowerCase() });
      restored += 1;
    }
    bytes = Buffer.byteLength(text, "utf8");
    lastFlushAt = now();
    return { restored };
  }

  /** Ensure the cache is looked at once. Callers await it before sync: otherwise sync on a cold process queues every
   * session for reading, and avoiding that work is why the cache exists. */
  function open() {
    if (!opening) opening = readCache();
    return opening;
  }

  /** Align the index with the sessions that exist now, forgetting both ways: gone ones dropped, changed logs re-queued.
   * Returns the ids still waiting to be read. */
  function sync(sessions) {
    const live = new Map();
    for (const session of sessions ?? []) {
      if (!session?.id || !session.logPath) continue;
      live.set(session.id, session);
    }
    for (const id of [...entries.keys()]) {
      if (live.has(id)) continue;
      entries.delete(id);
      dirty = true;
    }

    queue = [];
    for (const session of live.values()) {
      const sig = sigOf(session);
      const entry = entries.get(session.id);
      if (entry && entry.sig === sig) continue;
      queue.push({ id: session.id, sig, logPath: session.logPath });
    }
    total = live.size;
    return state();
  }

  /** Index status: how many of them are covered. */
  function state() {
    return { indexed: total - queue.length, total, pending: queue.length };
  }

  async function buildOne(job) {
    let text = "";
    try {
      text = await textOf(job.logPath);
    } catch {
      // An unreadable log is not a hit: an empty entry is cached under the same signal so it is not retried forever.
      text = "";
    }
    entries.set(job.id, { sig: job.sig, text, lower: text.toLowerCase() });
    dirty = true;
  }

  /** Write the file when worth it. `force` writes even unchanged, which only cache cleanup wants, since it needs the
   * bytes freed. Failure is reported as a result, not thrown: the in-memory index is still correct. */
  async function flush(force = false) {
    if (!store) return { written: false, bytes };
    if (!dirty && !force) return { written: false, bytes };
    const sessions = {};
    for (const [id, entry] of entries) sessions[id] = { sig: entry.sig, text: entry.text };
    const text = JSON.stringify({ version: CACHE_VERSION, savedAt: now(), sessions });
    try {
      await mkdir(store.tmpDir, { recursive: true });
      await writeAtomic(store.path, store.tmpDir, text);
    } catch (error) {
      return { written: false, bytes, error: String(error?.message ?? error) };
    }
    bytes = Buffer.byteLength(text, "utf8");
    dirty = false;
    lastFlushAt = now();
    return { written: true, bytes };
  }

  /** Spend one bounded indexing budget: stop after the session that crosses it and return a partial index. One pass at
   * a time, since a cold client asks every 700 ms; flush when done or after FLUSH_AFTER_MS so a half-built index
   * survives a restart. setImmediate between sessions lets the host work run: reads are async, decompression is not. */
  async function work(limitMs = budgetMs) {
    if (inFlight) return inFlight;
    inFlight = drain(limitMs);
    try {
      return await inFlight;
    } finally {
      inFlight = null;
      if (dirty && (queue.length === 0 || now() - lastFlushAt >= FLUSH_AFTER_MS)) await flush();
    }
  }

  async function drain(limitMs) {
    const startedAt = now();
    while (queue.length > 0) {
      const job = queue.shift();
      await buildOne(job);
      if (now() - startedAt >= limitMs) break;
      await yieldToLoop();
    }
    return state();
  }

  /** Sessions whose text contains the needle, most hits first.
   * @param {string} needle
   * @returns {{ id: string, count: number, snippet: string }[]} */
  function search(needle) {
    const raw = String(needle ?? "").trim();
    if (!raw) return [];
    const lowered = raw.slice(0, MAX_NEEDLE).toLowerCase();
    const hits = [];
    for (const [id, entry] of entries) {
      if (!entry.lower) continue;
      let at = entry.lower.indexOf(lowered);
      if (at === -1) continue;
      const first = at;
      let count = 0;
      while (at !== -1 && count < 999) {
        count += 1;
        at = entry.lower.indexOf(lowered, at + lowered.length);
      }
      hits.push({ id, count, snippet: snippetOf(entry.text, first) });
    }
    hits.sort((a, b) => b.count - a.count);
    return hits.slice(0, MAX_HITS);
  }

  /** A small slice around a hit, flattened: even a table row is only one line tall. */
  function snippetOf(text, at) {
    const from = Math.max(0, at - 30);
    const to = Math.min(text.length, at + 70);
    const body = text.slice(from, to).replace(/\s+/g, " ").trim();
    return (from > 0 ? "…" : "") + body + (to < text.length ? "…" : "");
  }

  /** Delete the file and report the bytes it held; 0 when it is locked or was never there. */
  async function dropDisk() {
    if (!store) return 0;
    let held = 0;
    try {
      held = (await stat(store.path)).size;
    } catch {
      // Nothing on disk, so nothing to free.
      return 0;
    }
    try {
      await rm(store.path, { force: true });
    } catch {
      // On Windows a scanner usually holds the file; the report must say nothing was freed, because nothing was.
      return 0;
    }
    bytes = 0;
    return held;
  }

  /** Forget the cached text of the given sessions. Purging a session deletes its log and only sync's next pass drops
   * the entry, but until then the deleted conversation still lies in the data directory; this pays at deletion time.
   * @param {string[]} ids
   * @returns {number} how many entries were dropped */
  function forget(ids) {
    let dropped = 0;
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id !== "string") continue;
      if (!entries.delete(id)) continue;
      dropped += 1;
      dirty = true;
    }
    if (dropped > 0) total = Math.max(0, total - dropped);
    return dropped;
  }

  /** Forget everything (memory and file) and keep forgetting: `opening` stays resolved, or the next open() would read
   * the file just deleted and the user's cache deletion would look like it did nothing. */
  async function clear() {
    entries.clear();
    queue = [];
    total = 0;
    dirty = false;
    lastFlushAt = 0;
    if (!opening) opening = Promise.resolve({ restored: 0 });
    const freedBytes = await dropDisk();
    return { freedBytes, sessions: 0 };
  }

  /** Rebuild: drop the cache, then queue every session again. */
  async function rebuild(sessions) {
    await clear();
    return sync(sessions);
  }

  /** What the settings page shows: how big the file is and how many sessions it covers. */
  async function cacheInfo() {
    const enabled = cacheOn();
    let onDisk = 0;
    if (store) {
      try {
        onDisk = (await stat(store.path)).size;
      } catch {
        onDisk = 0;
      }
    }
    return { enabled, bytes: onDisk, exists: onDisk > 0, sessions: entries.size };
  }

  return { sync, work, search, state, open, flush, clear, rebuild, cacheInfo, dropDisk, forget };
}
