/**
 * dsh-session-navigator — annotation rules: the plugin's opinion about a session (tags, a note).
 * Titles, paths and timestamps come from DSH (S8); an entry is deleted the moment it carries no
 * information, and the functions are pure over plain objects, testable without a filesystem.
 */

import { codedError } from "../store/sidecar.js";

/** Longest accepted tag, in characters. */
export const TAG_MAX_LENGTH = 32;

/** Longest accepted note, in characters. */
const NOTE_MAX_LENGTH = 4000;

/** Most tags one session may carry. */
export const TAG_LIMIT = 24;

/** Longest session id accepted as an annotation key. */
const ANNOTATION_ID_MAX_LENGTH = 200;

/** Names that a plain object already has, and that no session is called. */
const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Whether `id` may be used as an annotation key. The document is a plain object keyed by
 * session id, so `PATCH /annotations/__proto__` writes the prototype: the patch vanishes
 * while the route reports success. Hence session-id characters only, minus reserved names.
 *
 * @param {any} id
 * @returns {boolean}
 */
export function isAnnotationId(id) {
  if (typeof id !== "string") return false;
  const value = id.trim();
  if (value === "" || value.length > ANNOTATION_ID_MAX_LENGTH) return false;
  if (RESERVED_IDS.has(value)) return false;
  return /^[A-Za-z0-9._:-]+$/.test(value);
}

/**
 * @param {any} value
 * @returns {string} the trimmed text, or `""`
 */
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalize a tag list: trimmed, de-duplicated case-insensitively, length- and
 * count-bounded. Order is preserved so the user's first tag stays first.
 *
 * @param {any} input
 * @returns {string[]}
 */
export function normalizeTags(input) {
  const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(",") : [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const tag = text(raw).slice(0, TAG_MAX_LENGTH);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= TAG_LIMIT) break;
  }
  return out;
}

/**
 * @param {any} input
 * @returns {string}
 */
function normalizeNote(input) {
  return text(input).slice(0, NOTE_MAX_LENGTH);
}

/**
 * The annotation for one session, normalized; unknown keys are dropped so a stale client
 * cannot smuggle state into the sidecar.
 *
 * @param {any} entry
 * @returns {{ tags: string[], note: string, favorite: boolean, todo: boolean, updatedAt: number | null }}
 */
export function normalizeAnnotation(entry) {
  return {
    tags: normalizeTags(entry?.tags),
    note: normalizeNote(entry?.note),
    favorite: entry?.favorite === true,
    todo: entry?.todo === true,
    updatedAt: typeof entry?.updatedAt === "number" ? entry.updatedAt : null,
  };
}

/**
 * @param {{ tags: string[], note: string, favorite: boolean, todo: boolean }} entry
 * @returns {boolean}
 */
function hasContent(entry) {
  return entry.tags.length > 0 || entry.note !== "" || entry.favorite || entry.todo;
}

/**
 * Apply a partial patch to one session's annotation, in the sidecar document.
 * Mutates `document.sessions` in place and returns the resulting entry, or `null`
 * when the entry was deleted.
 *
 * @param {{ sessions: Record<string, any> }} document
 * @param {string} sessionId
 * @param {object} patch
 * @param {number} now
 * @returns {any | null}
 */
export function patchAnnotation(document, sessionId, patch, now = Date.now()) {
  document.sessions ??= {};
  // Defensive: the route rejects these ids, but the trash flow and tests also call this,
  // and a `__proto__` key here would write the document's prototype instead of an entry.
  if (!isAnnotationId(sessionId)) return null;
  const current = normalizeAnnotation(document.sessions[sessionId]);

  /** @type {any} */
  const next = { ...current };
  if ("tags" in patch) next.tags = normalizeTags(patch.tags);
  if ("note" in patch) next.note = normalizeNote(patch.note);
  // Favorites / todos are shortcuts, not annotations: the tree sidecar is where those two facts live, and a
  // second copy here would be read by nobody.

  if (!hasContent(next)) {
    delete document.sessions[sessionId];
    return null;
  }
  next.updatedAt = now;
  document.sessions[sessionId] = next;
  return next;
}

/**
 * Every tag in use, with the number of sessions carrying it. The client shows this as the
 * tag filter list, so it must be derived, never stored.
 *
 * @param {{ sessions: Record<string, any> }} document
 * @returns {{ tag: string, count: number }[]}
 */
export function tagIndex(document) {
  /** @type {Map<string, { tag: string, count: number }>} */
  const seen = new Map();
  for (const entry of Object.values(document.sessions ?? {})) {
    for (const tag of normalizeTags(entry?.tags)) {
      const key = tag.toLowerCase();
      const row = seen.get(key);
      if (row) row.count += 1;
      else seen.set(key, { tag, count: 1 });
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh"));
}

/** Most tags the shared library may hold. */
const TAG_LIBRARY_LIMIT = 120;

// The library is the user's own vocabulary: tags created once, then picked instead of
// retyped. It lives in the annotations sidecar because it is the plugin's fact, not DSH's (S8).
/**
 * @param {any} input
 * @returns {string[]} in creation order
 */
function normalizeTagLibrary(input) {
  const list = Array.isArray(input) ? input : [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const tag = text(raw).slice(0, TAG_MAX_LENGTH);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= TAG_LIBRARY_LIMIT) break;
  }
  return out;
}

/**
 * Add one tag to the library; a tag that already exists (case-insensitively) is a no-op so
 * the caller cannot grow duplicates.
 *
 * @param {string[]} current
 * @param {any} tag
 * @returns {string[]}
 */
export function addLibraryTag(current, tag) {
  const list = normalizeTagLibrary(current);
  const next = text(tag).slice(0, TAG_MAX_LENGTH);
  if (!next) return list;
  if (list.some((entry) => entry.toLowerCase() === next.toLowerCase())) return list;
  // At the limit, refuse rather than accept-and-truncate: normalizeTagLibrary would drop the
  // new entry and the click would look like it worked.
  if (list.length >= TAG_LIBRARY_LIMIT) {
    throw codedError("tag-library-full", `标签库最多 ${TAG_LIBRARY_LIMIT} 个标签，先删掉不用的再加`);
  }
  return normalizeTagLibrary([...list, next]);
}

/**
 * Remove one tag from the library. Sessions that already carry it keep it: the library is a
 * vocabulary, not a constraint.
 *
 * @param {string[]} current
 * @param {any} tag
 * @returns {string[]}
 */
export function removeLibraryTag(current, tag) {
  const key = text(tag).toLowerCase();
  return normalizeTagLibrary(current).filter((entry) => entry.toLowerCase() !== key);
}

/**
 * The picker's vocabulary: library tags first (creation order), then tags only in use on
 * sessions, so a tag typed before the library existed is still one click away. Each row
 * carries its usage count.
 *
 * @param {{ sessions?: Record<string, any>, tags?: any }} document
 * @returns {{ tag: string, count: number, preset: boolean }[]}
 */
export function tagVocabulary(document) {
  const counts = new Map();
  for (const row of tagIndex(document)) counts.set(row.tag.toLowerCase(), row.count);
  /** @type {{ tag: string, count: number, preset: boolean }[]} */
  const out = [];
  const seen = new Set();
  for (const tag of normalizeTagLibrary(document?.tags)) {
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tag, count: counts.get(key) ?? 0, preset: true });
  }
  for (const row of tagIndex(document)) {
    const key = row.tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tag: row.tag, count: row.count, preset: false });
  }
  return out;
}
