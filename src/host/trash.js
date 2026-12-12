/**
 * dsh-session-navigator — trash execution.
 *
 * The rules live in `src/domain/trash.js`; this module only moves bytes and
 * keeps the index in step. The operation is the same one a file manager does:
 *
 *   delete  → rename <sessions>/<project>/<session>/  →  <dataDir>/trash/<trashId>/
 *   restore → rename back
 *   purge   → rm -rf the payload directory
 *
 * A cross-volume move cannot be a rename, so it degrades to copy-then-delete.
 * Nothing else about the flow changes.
 *
 * Crash safety: the index entry is written *before* the payload moves, marked
 * `pending`. A crash in between therefore leaves a pending entry with no
 * payload — reconcilable, not a lost session. `reconcileTrash` finishes the
 * bookkeeping on the next start: a pending entry whose payload exists is
 * promoted to ready, and one whose payload never left is dropped.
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


/**
 * Move a directory. Same volume is one rename; across volumes it is a copy
 * followed by a delete, which is the only thing the filesystem allows.
 *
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
    // Only a cross-volume move needs the copy fallback. Retrying an EPERM/EACCES
    // as a copy would either fail the same way or merge into an existing
    // directory — and `force: true` would silently overwrite a payload that is
    // already there, which is data loss disguised as a move.
    if (code !== "EXDEV") throw err;
  }
  await cp(from, to, { recursive: true, force: false, errorOnExist: true });
  try {
    const [source, target] = await Promise.all([fileList(from), fileList(to)]);
    const missing = source.filter((name) => !target.includes(name));
    if (missing.length > 0) throw codedError("move-incomplete", `${to} is missing ${missing.length} file(s)`);
  } catch (error) {
    // The copy is short, so the source is still the only good copy: keep it and
    // drop the partial destination rather than deleting the session.
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await rm(from, { recursive: true, force: true });
}

/**
 * Remove a directory the host re-created at the old path.
 *
 * `detach()` asks the host to stop, but a second window still holding the tab
 * can re-open the session in the same tick and let its write-behind write the log
 * back. The bytes are already in the bin, so anything that lands there is a ghost
 * that would resurface under 未分组 — drop it rather than leave the delete half
 * done. A missing directory (the normal case) costs one failed `access`.
 *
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
 * Whether a rename failed because something still holds the file open.
 *
 * Windows reports an open handle as EBUSY, EPERM or EACCES; POSIX as EBUSY. Only
 * those are worth a detach-and-retry — a missing directory (ENOENT) is a
 * different problem, and retrying it would just hide the real error.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isBusyError(err) {
  const code = /** @type {any} */ (err)?.code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

/**
 * Backoff for a rename that lost a race with a handle closing.
 *
 * A cancelled agent finishes its last append asynchronously, and on Windows that
 * short-lived handle answers the directory rename with EBUSY. One immediate retry
 * (the old behaviour) was the same coin flip; the session is already stopped by
 * the time we get here, so waiting a moment is enough.
 */
const BUSY_RETRY_DELAYS_MS = [60, 150, 350, 700];

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * The payload directory for a trash entry, or `null` when the recorded id is not
 * a payload name at all.
 *
 * The index is plain JSON on disk, so a hand-edited `trashId` can be anything.
 * Listing and startup reconciliation must survive that: a malformed id means the
 * payload is not there (which is true — it can never have been created), not a
 * reason to fail the whole call.
 *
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
 * Keep DSH's projection cache row for one session inside the payload, then drop
 * the live one.
 *
 * The row is a fold shortcut the host hydrates from when a client asks about an
 * id: trashing the payload without dropping it leaves the host able to answer
 * for a session whose directory is in the bin — a row that resolves to nothing
 * (无效) — and a blank session created again under the same id starts from a
 * projection whose payload does not exist. That is why it has to go.
 *
 * It is also the only place the *name* the user gave a session lives between
 * restarts: the host folds it from the event log and folds it again only when it
 * opens the session. Dropping it on delete therefore loses the title, and the
 * restore brings back a session the panel can only call by its cwd or id — the
 * bug this fixes. So the row travels with the payload instead.
 *
 * Copy first, then drop the original: a crash in between leaves a stale copy,
 * never a lost row. The copy sits inside the payload directory so a bin entry
 * stays one self-contained directory — emptying, moving or hand-deleting it
 * takes the row with it, and DSH's scanner only looks for the log file name, so
 * the extra file is invisible to it. Best effort throughout: a row that cannot
 * be read costs one replay and a title until the session is opened, never a
 * session.
 *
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
 * Put the stashed row back, or drop it when the host already rebuilt one.
 *
 * Called right after the payload leaves the bin, because the copy travelled
 * with it: moving it onto the cache path is also what keeps the session
 * directory clean. A row the host folded while the session sat in the bin is
 * newer than the copy and wins; an entry trashed by a version that kept no copy
 * has none, and its title comes back the next time the session is opened.
 *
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
      // The cache lives under the DSH home like the sessions tree, so a rename is
      // the normal path; EXDEV means an install that spread them across volumes.
      if (/** @type {any} */ (err)?.code !== "EXDEV") throw err;
      await cp(copy, target, { force: true });
      await rm(copy, { force: true });
    }
  } catch {
    /* a title that returns on the next open, never a failed restore */
  }
}

/**
 * Everything the trash routes need to know about the current sessions: the
 * merged view for titles and workspace membership, and the headers for the
 * physical location of each log.
 *
 * @param {any} api
 */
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
  // An empty list is allowed here: the cascade step rewrites the caller's ids
  // (a session that vanished between the click and the request resolves to
  // nothing), and the route has already refused a request that named no session
  // at all. Answering 400 for "nothing survived" made a stale row look like a
  // malformed request.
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
      // 未分组" row users report. Only a session that will not stop is refused.
      const live = await stopSession(api.ctx, id);
      if (live.stillRunning) {
        throw codedError("session-active", `${id} is running; stop it before deleting`);
      }
      // Everything the host has buffered goes to disk now. A flush after the move
      // would write into the directory that just left, which is the other way a
      // deleted session reappears under 未分组.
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

      // DSH's sidebar renders from the workspace registry, not from the sessions
      // tree, so an id that stays accounted keeps its row after the bytes are
      // gone — and keeps the tab of a session the user has open pointing at a
      // directory that no longer exists. Detaching belongs to the delete, which is
      // why a registry that refuses it undoes the move: a session that is half
      // gone (bytes in the bin, still listed, unrestorable from DSH's side) is
      // worse than one that was never touched.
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

      // The bytes are in the bin and DSH no longer accounts for the session in
      // any workspace; now tell the clients and the persistence layer to let go.
      // Idempotent: the lock-retry path above may already have detached it.
      if (await detachSession(api.ctx, id)) detachedLive = true;
      // A cold session (never opened in this run, which is exactly the row the
      // sidebar renders from the persisted list) leaves its clients showing a
      // session that no longer exists — the "无效" tab users report. Emit the
      // same event DSH would have emitted had there been an instance to dispose.
      if (!detachedLive) announceSessionRemoved(api.ctx, id);
      await sweepGhostDir(from);
      // Now that the payload is in the bin for good, the title travels with it:
      // see stashProjcacheRecord. Every rollback window above is closed, so a row
      // dropped here is one the restore can still bring back.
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
 * The project directory a payload should be restored into.
 *
 * The recorded origin is preferred and recreated when missing. When the whole
 * project directory is gone, a directory that still holds a session of the same
 * workspace is used, so the restored session lands next to its neighbours. The
 * last resort is any live project directory, which is what makes 未分组 a safe
 * landing place: the session's workspace membership lives in DSH's registry, so
 * an id that no longer belongs to a workspace shows up there automatically.
 *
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

  // Nothing at all is left: the sessions root may not even exist yet. Recreate
  // the recorded project directory rather than inventing an encoding for it.
  await mkdir(original, { recursive: true });
  return original;
}

/**
 * Move sessions back out of the trash.
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ restored: string[], skipped: string[] }>}
 */
export async function restoreSessions(api, ids) {
  const wanted = requireIds(ids);
  const { headers, sessions } = await currentState(api);
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};

  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const errors = [];

  for (const id of wanted) {
    // One entry that cannot be restored (a payload that vanished mid-flight, a
    // path that is occupied) must not cancel the rest of the batch: the others
    // were asked for in the same click and each one that succeeds is a session
    // the user got back.
    try {
      const entry = entries[id];
      if (!entry) {
        skipped.push(id);
        continue;
      }
      const from = trashTargetDir(api.paths, entry.trashId);
      if (!(await exists(from))) {
        // The payload is gone but the entry survived: drop the stale record so the
        // bin stops offering a restore that cannot work.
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
      // The row the delete stashed travelled inside that directory; put it back
      // before anything that can fail, so a session that comes back keeps the
      // name the panel had for it.
      await restoreProjcacheRecord(api, id, target);

      // A restore is the inverse of the delete down to the registry: without the
      // attach the session comes back to the panel (which reads the disk) but not
      // to DSH's own sidebar, which reads the registry.
      const registry = registryOrNull(api.ctx);
      if (registry) {
        try {
          await attachTo(registry, entry.workspaceId, id);
        } catch {
          /* The payload is back and readable. A registry that refuses the attach
             — the header cwd does not resolve to the workspace path any more, or
             that workspace is gone — must not turn a working restore into a
             half-done one; the session is still in the panel either way. */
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
 * Drop one entry, but only if it is still the entry the caller read.
 *
 * Every write in this file guards on `trashId`: another request may have
 * restored or purged the id in between, and a blind delete would then throw
 * away whatever now lives under that key.
 *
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
 * are dropped here, in the same call, so 永久删除 leaves nothing behind.
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ purged: string[], skipped: string[], errors: { sessionId: string, code: string, message: string }[] }>}
 */
export async function purgeSessions(api, ids) {
  const wanted = requireIds(ids);
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};

  /** @type {string[]} */
  const purged = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const errors = [];

  for (const id of wanted) {
    try {
      const entry = entries[id];
      if (!entry) {
        skipped.push(id);
        continue;
      }
      // A malformed id has no payload on disk, so there is nothing to remove —
      // the record itself is still dropped below.
      const payload = payloadOf(api.paths, entry.trashId);
      if (payload) await rm(payload, { recursive: true, force: true });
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
  // virtual placement, the shortcuts that pointed at it, and the cached
  // transcript in the 会话内容 index. A shortcut is the visible half — a row in
  // 收藏 that opens nothing — and without this the annotations page would keep
  // listing a session whose log was deleted. A failure here is reported rather
  // than thrown: the bytes are already gone, and the sweep in 清理缓存 collects
  // anything a locked document would not let go of.
  /** @type {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[], content: number }} */
  let records = { annotations: [], summaries: [], placements: [], shortcuts: [], content: 0 };
  let recordsError = "";
  if (purged.length > 0) {
    try {
      records = await forgetSessionRecords(api, purged);
    } catch (error) {
      recordsError = String(/** @type {any} */ (error)?.message ?? error);
    }
  }
  return { purged, skipped, errors, records, recordsError };
}

/**
 * Empty the whole bin.
 *
 * @param {any} api
 * @returns {Promise<{ purged: string[] }>}
 */
export async function emptyTrash(api) {
  const index = await api.documents.trash.read();
  const ids = sortedEntries(index.entries ?? {}).map((entry) => entry.sessionId);
  if (ids.length === 0) return { purged: [] };
  const result = await purgeSessions(api, ids);
  return { purged: result.purged };
}

/**
 * Finish the bookkeeping a crash interrupted.
 *
 * A pending entry whose payload arrived is promoted to ready; a pending entry
 * whose payload never left is dropped. Ready entries are left alone — their
 * payload is the whole point of the bin.
 *
 * @param {any} api
 * @returns {Promise<{ promoted: string[], dropped: string[] }>}
 */
export async function reconcileTrash(api) {
  const index = await api.documents.trash.read();
  const entries = index.entries ?? {};
  /** @type {string[]} */
  const promoted = [];
  /** @type {string[]} */
  const dropped = [];

  for (const entry of Object.values(entries)) {
    if (!entry || entry.pending !== true) continue;
    const payload = payloadOf(api.paths, entry.trashId);
    if (payload && (await exists(payload))) promoted.push(entry.sessionId);
    else dropped.push(entry.sessionId);
  }
  if (promoted.length > 0 || dropped.length > 0) {
    await api.documents.trash.mutate((draft) => {
      for (const id of promoted) {
        const stored = draft.entries?.[id];
        if (stored) delete stored.pending;
      }
      for (const id of dropped) delete draft.entries?.[id];
    });
  }

  // Whatever sits in the bin must not be listed by DSH either. Entries written
  // before the trash knew about the registry — or by a run that died between the
  // move and the detach — are still accounted, and DSH keeps drawing their rows
  // over directories that are not there any more. This is the only place that
  // heals them, and it costs nothing when there is nothing to heal.
  await detachTrashed(api, Object.keys(entries));
  return { promoted, dropped };
}

/**
 * Take every bin entry that DSH still accounts for out of its workspace list.
 *
 * Best effort: a registry that refuses must not stop the plugin from serving,
 * and the next start tries again.
 *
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

