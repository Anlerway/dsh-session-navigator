/**
 * Trash execution: the rules live in `src/domain/trash.js`, this module moves bytes and keeps the index in step
 * (delete renames into `<dataDir>/trash/<trashId>/`, restore renames back, purge deletes, cross-volume copies then deletes),
 * writing the `pending` entry *before* the payload moves so a crash leaves something `reconcileTrash` can finish.
 */

import { cp, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { exists, fileList } from "../fs.js";
import { dshHomeOf } from "./fsutil.js";
import { readAllHeaders } from "../sources/heads.js";
import {
  newTrashId,
  originalDirOf,
  originalProjectDirOf,
  restoreTargetOf,
  sortedEntries,
  trashEntryOf,
  trashTargetDir,
} from "../domain/trash.js";
import { projcacheDir } from "../sources/projcache.js";
import { codedError } from "../store/sidecar.js";
import { forgetSessionRecords } from "./session-records.js";
import {
  announceSessionRemoved,
  detachSession,
  flushSession,
  releaseWriters,
  stopSession,
} from "./live-session.js";
import { attachTo, detachEverywhere, registryOrNull } from "./registry.js";
import { deleteWithOfficial, reconcileOfficialDeletion } from "./official-delete.js";

/** @type {WeakMap<object, Promise<void>>} */
const locksByApi = new WeakMap();

/**
 * Serialize every host operation that touches the trash under the same api. A single queue per api is deliberate:
 * a root purge may absorb a child that is not in its request, and a child entry may be created while a purge
 * waits, so per-id locks could not protect every overlap. Entries are re-read inside the queue: a caller that
 * waited only ever acts on what is still there.
 * @template T
 * @param {any} api @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withSessionLocks(api, run) {
  const previous = locksByApi.get(api) ?? Promise.resolve();
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  const tail = previous.then(() => gate);
  locksByApi.set(api, tail);
  tail.then(() => { if (locksByApi.get(api) === tail) locksByApi.delete(api); });
  await previous;
  try {
    return await run();
  } finally {
    release();
  }
}

/** @returns {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} */
function emptyRecords() {
  return { annotations: [], summaries: [], placements: [], shortcuts: [] };
}


/**
 * Move a directory: one rename on the same volume, copy + delete across volumes.
 * @param {string} from
 * @param {string} to
 */
async function moveDir(from, to) {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
    return;
  } catch (err) {
    const code = /** @type {any} */ (err)?.code;
    // Only a cross-volume move needs the copy fallback: an EPERM/EACCES retried as a copy
    // either fails the same way or silently overwrites a payload already there.
    if (code !== "EXDEV") throw err;
  }
  await cp(from, to, { recursive: true, force: false, errorOnExist: true });
  try {
    const [source, target] = await Promise.all([fileList(from), fileList(to)]);
    const missing = source.filter((name) => !target.includes(name));
    if (missing.length > 0) throw codedError("move-incomplete", `${to} is missing ${missing.length} file(s)`);
  } catch (error) {
    // The copy is short, so the source is the only good copy: keep it, drop the partial destination.
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await rm(from, { recursive: true, force: true });
}

/**
 * Remove a directory the host re-created at the old path: a second window holding the tab can re-open the session in the same tick and its write-behind writes the log back, and that ghost would resurface under the ungrouped node.
 * @param {string} dir
 * @returns {Promise<boolean>} whether a ghost directory was removed
 */
async function sweepGhostDir(dir) {
  const there = await exists(dir).catch(() => false);
  if (!there) return false;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  return true;
}

/**
 * Whether a rename failed because something holds the file open: Windows says EBUSY/EPERM/EACCES, POSIX EBUSY. Retrying anything else (ENOENT) would hide the real error.
 * @param {unknown} err
 * @returns {boolean}
 */
function isBusyError(err) {
  const code = /** @type {any} */ (err)?.code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

/** Backoff for a rename that lost a race with a handle closing: a cancelled agent's last append answers EBUSY asynchronously, and one immediate retry is a coin flip. */
const BUSY_RETRY_DELAYS_MS = [60, 150, 350, 700];

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * The payload directory for a trash entry, or `null` when the recorded id is no payload name: the index is hand-editable JSON, and a malformed id means "not there", not a failed call.
 * @param {{ trashDir: string }} paths
 * @param {unknown} trashId
 * @returns {string | null}
 */
function payloadOf(paths, trashId) {
  try {
    return trashTargetDir(paths, String(trashId ?? ""));
  } catch {
    return null;
  }
}

/** The file name a trashed session's projection-cache row travels under. */
const PROJCACHE_COPY = "session.navigator.projcache.json";

/**
 * Keep the projection cache row for one session inside the payload, then drop the live one: the row is the only place the user's title lives between restarts, so it travels with the payload (copied first, so a crash leaves a stale copy, never a lost row).
 * @param {any} api
 * @param {string} id
 * @param {string} payloadDir
 * @returns {Promise<void>}
 */
async function stashProjcacheRecord(api, id, payloadDir) {
  const source = join(projcacheDir(dshHomeOf(api)), `${id}.json`);
  try {
    await cp(source, join(payloadDir, PROJCACHE_COPY), { force: true });
  } catch {
    /* a session DSH never folded has no row to keep */
  }
  try {
    await rm(source, { force: true });
  } catch {
    /* a stale row is a replay, not a failure */
  }
}

/**
 * Put the stashed row back, or drop it when the host already rebuilt one: a row folded while the session sat in the bin is newer and wins. An entry from a version that kept no copy has none, and its title returns on the next open.
 * @param {any} api
 * @param {string} id
 * @param {string} sessionDir
 * @returns {Promise<void>}
 */
async function restoreProjcacheRecord(api, id, sessionDir) {
  const copy = join(sessionDir, PROJCACHE_COPY);
  const target = join(projcacheDir(dshHomeOf(api)), `${id}.json`);
  try {
    if (!(await exists(copy))) return;
    if (await exists(target)) {
      await rm(copy, { force: true });
      return;
    }
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(copy, target);
    } catch (err) {
      // The cache lives under the DSH home like the sessions tree, so EXDEV means an install
      // that spread them across volumes.
      if (/** @type {any} */ (err)?.code !== "EXDEV") throw err;
      await cp(copy, target, { force: true });
      await rm(copy, { force: true });
    }
  } catch {
    /* a title that returns on the next open, never a failed restore */
  }
}

/** Everything the trash routes need about the current sessions: the merged view for titles and membership, the headers for the physical location of each log. @param {any} api */
async function currentState(api) {
  const [snapshot, headers] = await Promise.all([
    api.reader.snapshot({ refresh: true }),
    readAllHeaders(dshHomeOf(api)),
  ]);
  /** @type {Map<string, any>} */
  const sessions = new Map();
  for (const session of snapshot.view.sessions) sessions.set(session.id, session);
  return { snapshot, headers, sessions };
}

/**
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<string[]>}
 */
function requireIds(ids) {
  if (!Array.isArray(ids)) {
    throw codedError("bad-request", "ids must be a non-empty array");
  }
  // An empty list is allowed: the cascade step rewrites the caller's ids and a session can vanish
  // between click and request, so 400-ing on "nothing survived" made a stale row look malformed.
  return ids.map((id) => String(id ?? "")).filter((id) => id !== "");
}

/**
 * Move sessions to the trash.
 *
 * Every id is handled on its own: one session that cannot be moved (a running
 * one, a locked directory) must not cancel the rest of the batch, because the
 * caller asked for all of them in one click and each success is a session the
 * user got rid of. The failures come back as `errors` so the client can say
 * which ones stayed.
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ trashed: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[] }>}
 */
export async function trashSessions(api, ids) {
  const wanted = requireIds(ids);
  return withSessionLocks(api, () => trashSessionsLocked(api, wanted));
}

/**
 * The body of {@link trashSessions}, run while every id it names is locked against the other bin operations.
 * @param {any} api
 * @param {string[]} wanted
 */
async function trashSessionsLocked(api, wanted) {
  const { headers, sessions } = await currentState(api);
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};

  /** @type {string[]} */
  const trashed = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const errors = [];

  for (const id of wanted) {
    try {
      if (entries[id]) {
        skipped.push(id);
        continue;
      }
      const header = headers.get(id);
      if (!header?.logPath) {
        skipped.push(id);
        continue;
      }
      const session = sessions.get(id) ?? {};
      // A session the host still has open owns this directory as much as the bin
      // does: its agent is still writing, and its registry row is still what DSH
      // renders. Stop it before moving anything — a live writer either blocks the
      // rename (Windows keeps an open handle) or re-creates its log at the path
      // that just moved, and that leftover is the "deleted, yet listed under
      // ungrouped" row users report. Only a session that will not stop is refused.
      const live = await stopSession(api.ctx, id);
      if (live.stillRunning) {
        throw codedError("session-active", `${id} is running; stop it before deleting`);
      }
      // Everything the host has buffered goes to disk now. A flush after the move
      // would write into the directory that just left, which is the other way a
      // deleted session reappears under the ungrouped node.
      await flushSession(api.ctx, id);
      // Flushing writes the buffered suffix; closing the handle is what lets the
      // directory go. An idle agent that was opened once still holds the log
      // writer, and Windows refuses to rename a directory with an open file in it
      // — the "open it once and it can never be moved" case. Nothing is racing at
      // that point, so retrying alone would never succeed.
      await releaseWriters(api.ctx, id);
      const entry = trashEntryOf(
        { ...session, id, logPath: header.logPath, sizeBytes: session.sizeBytes ?? header.sizeBytes },
        { trashId: newTrashId() },
      );

      // Claim the id inside the document lock. Two windows trashing the same
      // session at once each write a fresh trashId; the loser then moves nothing,
      // and its compensation deletes the winner's entry — leaving a payload on disk
      // that no entry points at, so it can never be restored or emptied. Whoever
      // finds the entry already taken leaves it alone.
      /** @type {any} */
      let claimed = null;
      await api.documents.trash.mutate((draft) => {
        draft.entries ??= {};
        if (draft.entries[id]) return;
        draft.entries[id] = { ...entry, pending: true };
        claimed = entry;
      });
      if (!claimed) {
        skipped.push(id);
        continue;
      }

      const from = originalDirOf(claimed);
      const to = trashTargetDir(api.paths, claimed.trashId);
      // Whether DSH had this session open. A live session emits `session/disposed`
      // when it is detached, and DSH relays that as `api-session/removed`; a cold
      // one has no instance to dispose, so nobody tells the clients it is gone.
      let detachedLive = false;
      try {
        try {
          await moveDir(from, to);
        } catch (err) {
          // A handle that has not closed yet: Windows answers EBUSY/EPERM while a
          // descriptor is still open. Let the host drop the session and give the
          // closing writer a moment, then try the same rename again.
          if (!isBusyError(err)) throw err;
          /** @type {any} */
          let last = err;
          for (const delay of BUSY_RETRY_DELAYS_MS) {
            // A handle can be re-opened between our close and the rename (a
            // resumed agent, a lazily opened read handle turned writer); closing
            // again each round is cheap and is the only thing that helps.
            await releaseWriters(api.ctx, id);
            if (await detachSession(api.ctx, id)) detachedLive = true;
            await sleep(delay);
            try {
              await moveDir(from, to);
              last = null;
              break;
            } catch (again) {
              if (!isBusyError(again)) throw again;
              last = again;
            }
          }
          if (last) throw last;
        }
      } catch (err) {
        await api.documents.trash
          .mutate((draft) => {
            if (draft.entries?.[id]?.trashId === claimed.trashId) delete draft.entries[id];
          })
          .catch(() => {});
        throw err;
      }

      // DSH's sidebar renders from the workspace registry, so an id left accounted keeps its row
      // after the bytes are gone; that is why a registry refusing the detach undoes the move — half
      // gone (in the bin, still listed) is worse than untouched.
      const registry = registryOrNull(api.ctx);
      if (registry) {
        try {
          await detachEverywhere(registry, id);
        } catch (err) {
          const movedBack = await moveDir(to, from).then(
            () => true,
            () => false,
          );
          if (movedBack) {
            await api.documents.trash
              .mutate((draft) => {
                if (draft.entries?.[id]?.trashId === claimed.trashId) delete draft.entries[id];
              })
              .catch(() => {});
          }
          throw codedError(
            movedBack ? "registry-detach-failed" : "trash-rollback-failed",
            movedBack
              ? `${id}: DSH refused to drop the session from its workspace list (${String(/** @type {any} */ (err)?.message ?? err)}); the session was left where it was`
              : `${id}: DSH refused to drop the session from its workspace list and the payload could not be moved back; it is in the bin and can be restored`,
          );
        }
      }

      // The bytes are in the bin and no workspace accounts for it: tell the clients and the
      // persistence layer to let go (idempotent — the lock-retry path may have detached already).
      if (await detachSession(api.ctx, id)) detachedLive = true;
      // A cold session — never opened in this run, which is exactly the sidebar's persisted row —
      // has no instance to dispose, so emit by hand what DSH would have: the invalid-session tab.
      if (!detachedLive) announceSessionRemoved(api.ctx, id);
      await sweepGhostDir(from);
      // The payload is in the bin for good and every rollback window is closed, so the title travels with it (see stashProjcacheRecord) and the restore can still bring the row back.
      await stashProjcacheRecord(api, id, to);

      await api.documents.trash.mutate((draft) => {
        const stored = draft.entries?.[id];
        if (stored && stored.trashId === claimed.trashId) delete stored.pending;
      });
      trashed.push(id);
    } catch (error) {
      errors.push({
        sessionId: id,
        code: String(/** @type {any} */ (error)?.code ?? "io-error"),
        message: String(/** @type {any} */ (error)?.message ?? error),
      });
      skipped.push(id);
    }
  }

  api.reader.invalidate();
  return { trashed, skipped, errors };
}

/**
 * The project directory a payload is restored into: the recorded origin (recreated when missing), else a directory still holding a session of the same workspace, else any live project directory — which makes the ungrouped node a safe landing place, since membership lives in DSH's registry.
 * @param {any} api
 * @param {object} entry
 * @param {Map<string, any>} headers
 * @param {Map<string, any>} sessions
 * @returns {Promise<string>}
 */
async function projectDirFor(api, entry, headers, sessions) {
  const original = originalProjectDirOf(entry);
  if (await exists(original)) return original;

  const workspaceId = entry.workspaceId ?? null;
  if (workspaceId) {
    for (const [id, session] of sessions) {
      if (session.workspaceId !== workspaceId) continue;
      const header = headers.get(id);
      if (!header?.logPath) continue;
      const candidate = dirname(dirname(header.logPath));
      if (await exists(candidate)) return candidate;
    }
  }

  for (const [, header] of headers) {
    if (!header?.logPath) continue;
    const candidate = dirname(dirname(header.logPath));
    if (await exists(candidate)) return candidate;
  }

  // Nothing is left and the sessions root may not exist: recreate the recorded project directory
  // rather than inventing an encoding for it.
  await mkdir(original, { recursive: true });
  return original;
}

/**
 * Move sessions back out of the trash: payload first, then the stashed projection row, then the
 * registry attach — without it the session returns to the panel (which reads the disk) but not to
 * DSH's own sidebar (which reads the registry).
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ restored: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[] }>}
 */
export async function restoreSessions(api, ids) {
  const wanted = requireIds(ids);
  return withSessionLocks(api, () => restoreSessionsLocked(api, wanted));
}

/** @param {any} api @param {string[]} wanted */
async function restoreSessionsLocked(api, wanted) {
  const { headers, sessions } = await currentState(api);
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};
  // An entry with an official-delete journal is mid-transaction or waiting for a retry. Restoring any member of
  // the batch would put a session back at a path that transaction still owns, so the whole batch is refused
  // before a single directory moves.
  // A pending deletion belongs to a whole delegation chain, not just the requested slice. Route callers expand
  // parents into their children; include ancestors and the rest of that bound family here too so a direct host
  // call cannot restore one side of a family while another side still has an official transaction outstanding.
  const affected = new Set(wanted);
  for (let changed = true; changed;) {
    changed = false;
    for (const [child, entry] of Object.entries(entries)) {
      const parent = typeof entry?.parentSession === "string" && entry.parentSession !== "" ? entry.parentSession : null;
      if (!parent) continue;
      if (!affected.has(child) && affected.has(parent)) { affected.add(child); changed = true; }
      if (!affected.has(parent) && affected.has(child)) { affected.add(parent); changed = true; }
    }
  }
  const blocked = [...affected].filter((id) => entries[id] && entries[id].official !== undefined);
  if (blocked.length > 0) {
    api.reader.invalidate();
    return {
      restored: [],
      skipped: [...wanted],
      errors: blocked.map((id) => ({
        sessionId: id,
        code: "official-delete-pending",
        message: `${id}: an official deletion is still pending for this trash entry; nothing was restored`,
      })),
    };
  }

  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const errors = [];

  for (const id of wanted) {
    // One unrestorable entry (a payload that vanished mid-flight, an occupied path) must not cancel
    // the rest of the batch: each success is a session the user got back.
    try {
      const entry = entries[id];
      if (!entry) {
        skipped.push(id);
        continue;
      }
      const from = trashTargetDir(api.paths, entry.trashId);
      if (!(await exists(from))) {
        // The payload is gone but the entry survived: drop the stale record rather than offer a
        // restore that cannot work.
        await forgetEntry(api, id, entry.trashId);
        skipped.push(id);
        continue;
      }

      const projectDir = await projectDirFor(api, entry, headers, sessions);
      const target = restoreTargetOf(entry, projectDir);
      if (await exists(target)) {
        throw codedError("target-exists", `${target} already exists`);
      }
      await moveDir(from, target);
      // The stashed row travelled inside that directory; put it back before anything that can fail,
      // so the session keeps the name the panel had for it.
      await restoreProjcacheRecord(api, id, target);

      // A restore is the inverse of the delete down to the registry attach.
      const registry = registryOrNull(api.ctx);
      if (registry) {
        try {
          await attachTo(registry, entry.workspaceId, id);
        } catch {
          /* The payload is back and readable; a refused attach (cwd no longer resolves to the
             workspace, or that workspace is gone) must not turn a working restore into a half-done
             one — the session is in the panel either way. */
        }
      }

      await forgetEntry(api, id, entry.trashId);
      restored.push(id);
    } catch (error) {
      errors.push({
        sessionId: id,
        code: String(/** @type {any} */ (error)?.code ?? "io-error"),
        message: String(/** @type {any} */ (error)?.message ?? error),
      });
      skipped.push(id);
    }
  }

  api.reader.invalidate();
  return { restored, skipped, errors };
}

/**
 * Drop one entry, but only if it is still the entry the caller read: every write here guards on `trashId`, since another request may have restored or purged the id in between and a blind delete would throw away whatever now lives under that key.
 * @param {any} api
 * @param {string} id
 * @param {string} trashId
 * @returns {Promise<void>}
 */
async function forgetEntry(api, id, trashId) {
  await api.documents.trash.mutate((draft) => {
    if (draft.entries?.[id]?.trashId === trashId) delete draft.entries[id];
  });
}

/**
 * Delete payloads for good.
 *
 * Like the other batch operations, one payload that cannot be deleted (a file
 * still open in another process) does not stop the rest: the entry that failed
 * keeps its record so the bin still shows it, and `errors` says why.
 *
 * The payload is only half of what a session is. The other half is what this
 * plugin wrote *about* it — see `src/host/session-records.js` — and both halves
 * are dropped here, in the same call, so a purge leaves nothing behind. On a host
 * that can permanently delete JSONL sessions the bytes go through DSH's own
 * `deleteSession`; the trash backup stays until that deletion is confirmed.
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ purged: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[], records: { annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }, recordsError: string, official: string[] }>}
 */
export async function purgeSessions(api, ids) {
  const wanted = [...new Set(requireIds(ids))];
  return withSessionLocks(api, () => purgeSessionsLocked(api, wanted));
}

/**
 * The body of {@link purgeSessions}, run under the locks for its batch. Ids DSH reports as deleted alongside
 * the root (subagents of the same tree) are absorbed: a bound child in this batch whose backup is still there
 * is finalized too, so its later turn cannot stage a copy of a session the host already deleted.
 * @param {any} api
 * @param {string[]} wanted
 */
async function purgeSessionsLocked(api, wanted) {
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};
  const wantedSet = new Set(wanted);
  // A bound child's official deletion belongs to its root: DSH refuses a subagent as the origin of a delete.
  // Process ancestors first (stable for unrelated ids) so the root's cascade absorbs the child.
  /** @param {string} id */
  const depthOf = (id) => {
    let depth = 0;
    const seen = new Set();
    let entry = entries[id];
    while (entry && typeof entry.parentSession === "string" && wantedSet.has(entry.parentSession) && !seen.has(entry.parentSession)) {
      seen.add(entry.parentSession);
      depth += 1;
      entry = entries[entry.parentSession];
    }
    return depth;
  };
  const ordered = wanted
    .map((id, position) => ({ id, position, depth: depthOf(id) }))
    .sort((a, b) => a.depth - b.depth || a.position - b.position)
    .map((item) => item.id);

  /** @type {string[]} */
  const purged = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const errors = [];
  /** @type {string[]} */
  const official = [];
  /** @type {Set<string>} every id whose plugin records must be forgotten */
  const cleanupIds = new Set();
  /** @type {Map<string, "purged" | "failed">} */
  const cascaded = new Map();

  for (const id of ordered) {
    const absorbed = cascaded.get(id);
    if (absorbed === "purged") {
      // Counted when the root's receipt finished this entry, or when its own earlier turn purged it.
      continue;
    }
    if (absorbed === "failed") continue;
    try {
      const entry = entries[id];
      if (!entry) {
        skipped.push(id);
        continue;
      }
      let outcome;
      try {
        outcome = await deleteWithOfficial(api, id, entry);
      } catch (error) {
        // DSH may have deleted the session before the failure (the journal already says confirmed).
        // Its records then belong to nothing, even though the backup could not be finished.
        const latest = (await api.documents.trash.read().catch(() => null))?.entries?.[id];
        const journal = latest?.trashId === entry.trashId ? latest.official : undefined;
        if (journal?.state === "confirmed") {
          cleanupIds.add(id);
          for (const child of Array.isArray(journal.deleted) ? journal.deleted : []) cleanupIds.add(String(child));
        }
        throw error;
      }
      if (outcome === null) {
        // A malformed id has no payload on disk, so there is nothing to remove —
        // the record itself is still dropped below.
        const payload = payloadOf(api.paths, entry.trashId);
        if (payload) await rm(payload, { recursive: true, force: true });
        cleanupIds.add(id);
        await forgetEntry(api, id, entry.trashId);
        // Entries made before the trash knew about the registry can still be
        // accounted; purge is the last chance to drop the id. The bytes are already
        // gone by now, so a refusal here is recorded nowhere but is also harmless.
        const registry = registryOrNull(api.ctx);
        if (registry) {
          try {
            await detachEverywhere(registry, id);
          } catch {
            /* nothing left to protect: the payload is gone */
          }
        }
      } else {
        const deletedIds = outcome.deletedIds;
        official.push(id);
        cleanupIds.add(id);
        for (const child of deletedIds) cleanupIds.add(child);
        await forgetEntry(api, id, entry.trashId);
        // DSH deleted the whole tree and confirmed every id it names. Any trash entry for one of those ids
        // is already gone officially, even when that child was not part of this request: finish it here.
        // A child that still carries its own transaction journal is reconciled first, so a leftover staging
        // directory is removed only under its own marker and a conflicting marker keeps the backup.
        for (const child of deletedIds) {
          if (child === id || cascaded.has(child)) continue;
          const other = entries[child];
          if (!other) continue;
          try {
            if (other.official !== undefined) {
              const settled = await reconcileOfficialDeletion(api, child, other);
              if (settled === "kept") {
                throw codedError(
                  other.official?.state === "confirmed" ? "official-backup-delete-failed" : "official-delete-pending",
                  `${child}: DSH deleted this session with its root, but its remaining trash backup or staging marker could not be finalized; backup kept`,
                );
              }
              if (settled === "cleared") {
                const otherPayload = payloadOf(api.paths, other.trashId);
                if (otherPayload) await rm(otherPayload, { recursive: true, force: true });
                await forgetEntry(api, child, other.trashId);
              }
              // "confirmed" has already removed the backup and its own trash entry.
            } else {
              const otherPayload = payloadOf(api.paths, other.trashId);
              if (otherPayload) await rm(otherPayload, { recursive: true, force: true });
              await forgetEntry(api, child, other.trashId);
            }
            cascaded.set(child, "purged");
            if (!official.includes(child)) official.push(child);
            if (!purged.includes(child)) purged.push(child);
          } catch (error) {
            cascaded.set(child, "failed");
            errors.push({
              sessionId: child,
              code: String(/** @type {any} */ (error)?.code ?? "io-error"),
              message: String(/** @type {any} */ (error)?.message ?? error),
            });
            skipped.push(child);
          }
        }
        const registry = registryOrNull(api.ctx);
        if (registry) {
          for (const gone of deletedIds) {
            try {
              await detachEverywhere(registry, gone);
            } catch {
              /* nothing left to protect: DSH deleted it */
            }
          }
        }
      }
      purged.push(id);
    } catch (error) {
      errors.push({
        sessionId: id,
        code: String(/** @type {any} */ (error)?.code ?? "io-error"),
        message: String(/** @type {any} */ (error)?.message ?? error),
      });
      skipped.push(id);
    }
  }

  api.reader.invalidate();
  // The plugin's own records go with the payload: annotations, AI summaries, a
  // virtual placement and the shortcuts that pointed at it. A shortcut is the visible half — a row in
  // favorites that opens nothing — and without this the annotations page would keep
  // listing a session whose log was deleted. A failure here is reported rather
  // than thrown: the bytes are already gone, and the cache-cleanup sweep collects
  // anything a locked document would not let go of.
  /** @type {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} */
  let records = emptyRecords();
  let recordsError = "";
  if (cleanupIds.size > 0) {
    try {
      records = await forgetSessionRecords(api, [...cleanupIds]);
    } catch (error) {
      recordsError = String(/** @type {any} */ (error)?.message ?? error);
    }
  }
  return { purged, skipped, errors, records, recordsError, official };
}

/**
 * Empty the whole bin. The answer is the purge report in full: one entry the host could not delete must show
 * as a failure, never as an emptied bin.
 *
 * @param {any} api
 * @returns {Promise<{ purged: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[], records: { annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }, recordsError: string, official: string[] }>}
 */
export async function emptyTrash(api) {
  // Take the snapshot inside the same queue as purge/trash. A bin that was empty just before a concurrent
  // trash operation is not an emptied bin; the operation that arrived first is covered by the next one.
  return withSessionLocks(api, async () => {
    const index = await api.documents.trash.read();
    const ids = [...new Set(sortedEntries(index.entries ?? {}).map((entry) => entry.sessionId))];
    if (ids.length === 0) return { purged: [], skipped: [], errors: [], records: emptyRecords(), recordsError: "", official: [] };
    return purgeSessionsLocked(api, ids);
  });
}

/**
 * Permanently delete live sessions in one user action, without parking them in the visible bin first.
 * The move into the trash is still the safety backup for the official adapter: it is performed and immediately
 * purged under the same queue, so success leaves neither payload nor entry. If either step fails, what was
 * already moved stays recoverable in the bin and the report names every session that was not permanently deleted.
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ purged: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[], records: { annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }, recordsError: string, official: string[] }> }
 */
export async function purgeLiveSessions(api, ids) {
  const wanted = [...new Set(requireIds(ids))];
  return withSessionLocks(api, async () => {
    if (wanted.length === 0) return { purged: [], skipped: [], errors: [], records: emptyRecords(), recordsError: "", official: [] };
    const moved = await trashSessionsLocked(api, wanted);
    const report = moved.trashed.length > 0
      ? await purgeSessionsLocked(api, moved.trashed)
      : { purged: [], skipped: [], errors: [], records: emptyRecords(), recordsError: "", official: [] };
    const purged = new Set(report.purged);
    return {
      ...report,
      skipped: [...new Set([...wanted.filter((id) => !purged.has(id)), ...report.skipped])],
      errors: [...moved.errors, ...report.errors],
    };
  });
}

/**
 * Finish the bookkeeping a crash interrupted.
 *
 * A pending entry whose payload arrived is promoted to ready; a pending entry
 * whose payload never left is dropped. Ready entries are left alone — their
 * payload is the whole point of the bin. An entry with an official-delete journal
 * is repaired first: a confirmed deletion is finished, an unconfirmed copy is
 * removed, and anything that cannot be verified is left exactly as it was.
 *
 * @param {any} api
 * @returns {Promise<{ promoted: string[], dropped: string[], official: { cleared: number, confirmed: number, kept: number }, records: { annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }, recordsError: string }>}
 */
export async function reconcileTrash(api) {
  const initial = await api.documents.trash.read();
  const ids = Object.keys(initial.entries ?? {});
  if (ids.length === 0) return { promoted: [], dropped: [], official: { cleared: 0, confirmed: 0, kept: 0 }, records: emptyRecords(), recordsError: "" };
  return withSessionLocks(api, () => reconcileTrashLocked(api, ids));
}

/** @param {any} api @param {string[]} ids */
async function reconcileTrashLocked(api, ids) {
  // Only the ids that were present when this run started are repaired; a new entry written meanwhile is
  // somebody else's live transaction and is left alone.
  const index = await api.documents.trash.read();
  const all = index.entries ?? {};
  /** @type {Record<string, any>} */
  const entries = {};
  for (const id of ids) if (all[id]) entries[id] = all[id];
  /** @type {string[]} */
  const promoted = [];
  /** @type {string[]} */
  const dropped = [];
  /** @type {string[]} */
  const detachIds = [];
  const official = { cleared: 0, confirmed: 0, kept: 0 };
  /** @type {Set<string>} */
  const cleanupIds = new Set();

  for (const id of ids) {
    const entry = entries[id];
    if (!entry) continue;
    if (entry.official !== undefined) {
      const outcome = await reconcileOfficialDeletion(api, id, entry);
      if (outcome === "confirmed") {
        official.confirmed += 1;
        cleanupIds.add(id);
        const deleted = Array.isArray(entry.official?.deleted) ? entry.official.deleted.map(String) : [];
        for (const child of deleted) cleanupIds.add(child);
        detachIds.push(id, ...deleted);
      } else if (outcome === "cleared") {
        official.cleared += 1;
        detachIds.push(id);
      } else {
        official.kept += 1;
      }
      continue;
    }
    if (entry.pending !== true) {
      detachIds.push(id);
      continue;
    }
    const payload = payloadOf(api.paths, entry.trashId);
    if (payload && (await exists(payload))) {
      promoted.push(id);
      detachIds.push(id);
    } else {
      dropped.push(id);
      detachIds.push(id);
    }
  }
  if (promoted.length > 0 || dropped.length > 0) {
    await api.documents.trash.mutate((draft) => {
      for (const id of promoted) {
        const stored = draft.entries?.[id];
        if (stored && stored.pending === true && stored.official === undefined) delete stored.pending;
      }
      for (const id of dropped) {
        const stored = draft.entries?.[id];
        if (stored && stored.pending === true && stored.official === undefined) delete draft.entries[id];
      }
    });
  }

  // Whatever sits in the bin must not be listed by DSH either: entries written before the trash knew
  // about the registry — or by a run that died between the move and the detach — are still accounted,
  // and DSH keeps drawing their rows over directories that are gone. This is the only place that heals them.
  // Entries with an unverifiable official journal are deliberately left attached: their session may still exist.
  await detachTrashed(api, detachIds);
  /** @type {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} */
  let records = emptyRecords();
  let recordsError = "";
  if (cleanupIds.size > 0) {
    try {
      records = await forgetSessionRecords(api, [...cleanupIds]);
    } catch (error) {
      recordsError = String(/** @type {any} */ (error)?.message ?? error);
    }
  }
  return { promoted, dropped, official, records, recordsError };
}

/**
 * Take every bin entry that DSH still accounts for out of its workspace list; best effort, since a refusing registry must not stop the plugin from serving and the next start tries again.
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<void>}
 */
async function detachTrashed(api, ids) {
  const registry = registryOrNull(api.ctx);
  if (!registry) return;
  for (const id of ids) {
    try {
      await detachEverywhere(registry, id);
    } catch {
      /* another start will try again */
    }
  }
}
