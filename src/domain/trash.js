/**
 * Trash rules: deleting moves the session directory whole into `<dataDir>/trash/<trashId>/` and restoring
 * moves it back — no copy, no rewrite, so DSH and this plugin need no coordination. The index snapshots
 * title/cwd/workspace/size and the origin; restore lands original → workspace → ungrouped.
 */

import { basename, dirname, join, resolve } from "node:path";
import { codedError } from "../store/sidecar.js";

/** Prefix of a trash payload directory name. */
const TRASH_ID_PREFIX = "t-";

// Read back from trash/index.v1.json, which is plain JSON on disk: a hand edit must not be
// able to point a recursive delete at `..\..\..\Documents`, so the id is validated, not trusted.
const TRASH_ID_PATTERN = /^t-[a-z0-9]+-[a-z0-9]+$/;

/**
 * Where a payload directory lives inside the data directory; throws `trash-not-found` for a
 * malformed id or one that resolves outside `paths.trashDir`.
 *
 * @param {{ trashDir: string }} paths
 * @param {string} trashId
 * @returns {string}
 */
export function trashTargetDir(paths, trashId) {
  const id = String(trashId ?? "");
  if (!TRASH_ID_PATTERN.test(id)) {
    throw codedError("trash-not-found", `malformed trash id: ${id}`);
  }
  const base = resolve(paths.trashDir);
  const target = resolve(base, id);
  if (dirname(target) !== base) {
    throw codedError("trash-not-found", `trash payload ${id} resolves outside ${base}`);
  }
  return target;
}

/**
 * @param {() => string} [random] injectable for tests
 * @returns {string} a fresh payload directory name
 */
export function newTrashId(random) {
  const suffix = typeof random === "function" ? random() : Math.random().toString(36).slice(2, 8);
  return `${TRASH_ID_PREFIX}${Date.now().toString(36)}-${suffix}`;
}


/**
 * Build the index entry for one session.
 *
 * @param {object} session merged session view (or a partial one from a header)
 * @param {{ trashId: string, deletedAt?: number }} options
 * @returns {object}
 */
export function trashEntryOf(session, options) {
  const id = String(session?.id ?? "");
  if (!id) throw codedError("bad-request", "cannot trash a session without an id");
  const logPath = typeof session?.logPath === "string" ? session.logPath : null;
  if (!logPath) throw codedError("session-not-found", `${id} has no session log`);
  return {
    sessionId: id,
    trashId: options.trashId,
    // Snapshot, not a mirror: the payload is no longer readable, so these describe
    // the session as it was when it went to the bin.
    title: session.displayTitle ?? session.title ?? basename(dirname(logPath)) ?? id,
    cwd: typeof session.cwd === "string" ? session.cwd : null,
    workspaceId: session.workspaceId ?? null,
    workspaceTitle: session.workspaceTitle ?? null,
    sizeBytes: Number.isFinite(session.sizeBytes) ? session.sizeBytes : null,
    createdAt: Number.isFinite(session.createdAt) ? session.createdAt : null,
    // Provenance: what restore needs to put the payload back, plus the delegation chain the bin
    // index is now the only record of — without it, restoring a parent never reaches the child.
    originalLogPath: logPath,
    parentSession: typeof session?.parentSession === "string" ? session.parentSession : null,
    deletedAt: Number.isFinite(options.deletedAt) ? options.deletedAt : Date.now(),
  };
}

/**
 * @param {object} entry
 * @returns {string} the session directory the payload was taken from
 */
export function originalDirOf(entry) {
  const logPath = String(entry?.originalLogPath ?? "");
  if (!logPath) throw codedError("trash-not-found", "trash entry has no recorded origin");
  return dirname(logPath);
}

/**
 * @param {object} entry
 * @returns {string} the project directory a payload came from (`<sessions>/<project>/`)
 */
export function originalProjectDirOf(entry) {
  return dirname(originalDirOf(entry));
}

/**
 * Where restore should drop the payload: the project directory plus the session
 * directory name it had before.
 *
 * @param {object} entry
 * @param {string} projectDir
 * @returns {string}
 */
export function restoreTargetOf(entry, projectDir) {
  return join(projectDir, basename(originalDirOf(entry)));
}

/**
 * A session-shaped object for the trash scope: the list and detail pane read it, so the
 * fields they need are filled from the entry; everything DSH owns is false/null because
 * the payload is gone.
 *
 * @param {object} entry
 * @returns {object}
 */
export function trashedSessionOf(entry) {
  const id = String(entry?.sessionId ?? "");
  const title = typeof entry?.title === "string" && entry.title ? entry.title : id;
  const deletedAt = Number.isFinite(entry?.deletedAt) ? entry.deletedAt : null;
  return {
    id,
    workspaceId: entry?.workspaceId ?? null,
    workspaceTitle: entry?.workspaceTitle ?? null,
    title: entry?.title ?? null,
    displayTitle: title,
    createdAt: entry?.createdAt ?? null,
    lastPromptAt: null,
    activityAt: deletedAt,
    cwd: entry?.cwd ?? null,
    agentPreset: null,
    isSeeded: false,
    delegationDepth: 0,
    parentSession: null,
    origin: null,
    isSubagent: false,
    blank: null,
    stats: null,
    tokenUsage: null,
    contextPressure: null,
    modelSelection: null,
    archived: false,
    pinned: false,
    running: false,
    hasCache: false,
    formatVersion: null,
    sizeBytes: entry?.sizeBytes ?? null,
    tags: [],
    note: "",
    favorite: false,
    todo: false,
    trashed: true,
    deletedAt,
  };
}

/**
 * Trash entries, newest first.
 *
 * @param {Record<string, object>} entries
 * @returns {object[]}
 */
export function sortedEntries(entries) {
  return Object.values(entries ?? {})
    .filter((entry) => entry && typeof entry === "object")
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}
