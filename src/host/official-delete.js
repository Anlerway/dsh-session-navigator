/**
 * Permanent deletion through DSH's own WorkspaceRegistry. The bin keeps the only complete backup. A purge stages a copy
 * at the payload's recorded origin, calls deleteSession, and removes the backup only after DSH confirms the root is gone.
 * The sidecar journal lets a restart clean a half-finished staging without ever mistaking a new live session for it.
 */

import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { exists, fileList } from "../fs.js";
import { STAGING_MARKER_PREFIX, markStagingDir, unmarkStagingDir } from "../fs-staging.js";
import { trashTargetDir } from "../domain/trash.js";
import { codedError } from "../store/sidecar.js";
import { getService } from "../capabilities.js";
import { dshHomeOf } from "./fsutil.js";
import { registryOrNull } from "./registry.js";

const TOKEN_NAME = /^[a-z0-9-]{8,80}$/i;
const LOG_FILE = /^session\.v\d+\.jsonl(?:\.zstd)?$/;

/** @param {unknown} error @returns {string} */
function messageOf(error) {
  return String(/** @type {any} */ (error)?.message ?? error);
}

/** @param {any} api @param {any} entry @returns {string} */
function stagingTargetOf(api, entry) {
  const root = resolve(dshHomeOf(api), "sessions");
  const target = resolve(dirname(String(entry?.originalLogPath ?? "")));
  const rel = relative(root, target);
  const parts = rel.split(/[\\/]/);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || parts.length !== 2 || parts.some((part) => !part || part === ".")) {
    throw codedError("official-path-unsafe", `${entry?.sessionId ?? "session"}: recorded origin is outside the DSH sessions tree`);
  }
  return target;
}

/** @param {string} target @returns {string} */
function markerOf(target) {
  return join(dirname(target), `${STAGING_MARKER_PREFIX}${basename(target)}`);
}

/** @param {string} marker @returns {Promise<any>} */
async function markerRecord(marker) {
  try {
    return JSON.parse(await readFile(marker, "utf8"));
  } catch {
    return null;
  }
}

/** Whether a recorded origin is a JSONL session directory, the only backend whose delete path this adapter uses. */
async function looksJsonl(payload) {
  try {
    return (await fileList(payload)).some((rel) => LOG_FILE.test(basename(rel)));
  } catch {
    return false;
}
}

/**
 * Remove only a staging directory this transaction owns. A missing marker with a directory still present belongs to
 * someone else and is never removed. Returns whether the staging area is clean.
 * @param {any} api @param {any} entry @param {string} token @returns {Promise<boolean>} */
async function cleanStaging(api, entry, token) {
  const target = stagingTargetOf(api, entry);
  const marker = markerOf(target);
  const record = await markerRecord(marker);
  if (!record) return !(await exists(target)) && !(await exists(marker));
  if (record.token !== token || record.sessionId !== entry.sessionId || record.trashId !== entry.trashId) return false;
  markStagingDir(target);
  try {
    if (await exists(target)) await rm(target, { recursive: true, force: true });
    await rm(marker, { force: true });
    return true;
  } finally {
    unmarkStagingDir(target);
  }
}

/** Copy a complete backup to the official origin under a fresh marker. Never overwrites an existing directory. */
async function stageCopy(api, id, entry, payload, token) {
  const target = stagingTargetOf(api, entry);
  const marker = markerOf(target);
  if (await exists(marker)) throw codedError("official-staging-conflict", `${id}: a staging marker already exists at ${marker}`);
  if (await exists(target)) throw codedError("official-copy-exists", `${id}: DSH's session location is already occupied (${target}); the bin backup was kept`);
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(marker, JSON.stringify({ token, sessionId: id, trashId: entry.trashId, target }), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "EEXIST") throw codedError("official-staging-conflict", `${id}: another deletion claims ${target}`);
    throw error;
  }
  markStagingDir(target);
  let copied = false;
  try {
    await cp(payload, target, { recursive: true, force: false, errorOnExist: true });
    const [source, copy] = await Promise.all([fileList(payload), fileList(target)]);
    if (source.length !== copy.length || source.some((name, index) => name !== copy[index])) {
      throw codedError("official-staging-incomplete", `${id}: the staged copy does not match the trash backup`);
    }
    copied = true;
  } finally {
    if (!copied) {
      await rm(target, { recursive: true, force: true }).catch(() => {});
      await rm(marker, { force: true }).catch(() => {});
    }
    unmarkStagingDir(target);
  }
}

/** @param {any} api @param {string} id @param {string} trashId @param {string} token @param {(official:any)=>void} [change] */
async function editJournal(api, id, trashId, token, change) {
  await api.documents.trash.mutate((draft) => {
    const stored = draft.entries?.[id];
    if (!stored || stored.trashId !== trashId || stored.official?.token !== token) {
      throw codedError("official-delete-busy", `${id}: the trash entry changed while its official deletion was running`);
    }
    if (change) change(stored);
    else delete stored.official;
  });
}

/** @param {any} api @param {string} id @param {any} entry @param {{token:string,state:string}} official */
async function finishConfirmed(api, id, entry, official) {
  const payload = trashTargetDir(api.paths, entry.trashId);
  if (!(await cleanStaging(api, entry, official.token))) {
    throw codedError("official-staging-conflict", `${id}: DSH confirmed deletion but the staging marker belongs to another transaction; backup kept`);
  }
  try {
    await rm(payload, { recursive: true, force: true });
  } catch (error) {
    throw codedError("official-backup-delete-failed", `${id}: DSH deleted the session but its trash backup could not be removed (${messageOf(error)})`);
  }
}

/**
 * What DSH's stored state says about a root whose deletion result is uncertain: `gone` when the root is
 * not stored, the staged origin is empty and any marker left there is this transaction's; `present`
 * when DSH still stores the root (possibly our staged copy); `unknown` otherwise.
 * @param {any} api @param {string} id @param {any} entry @param {string} token
 * @returns {Promise<"gone" | "present" | "unknown">} */
async function probeDeletion(api, id, entry, token) {
  const persistence = getService(api.ctx, "sessionPersistence");
  let stored;
  try {
    stored = await persistence.stat(id);
  } catch {
    return "unknown";
  }
  if (stored) return "present";
  let target;
  try {
    target = stagingTargetOf(api, entry);
  } catch {
    return "unknown";
  }
  try {
    const marker = markerOf(target);
    if (await exists(marker)) {
      const record = await markerRecord(marker);
      if (!record || record.token !== token || record.sessionId !== id || record.trashId !== entry.trashId) return "unknown";
      // A marker alone proves nothing: our staged copy is visible to DSH at this path too. Only its
      // absence, together with DSH's definite miss, proves the official deletion actually landed.
      if (await exists(target)) return "unknown";
      return "gone";
    }
    if (await exists(target)) return "unknown";
  } catch {
    return "unknown";
  }
  return "gone";
}

/** Drop the trash entry only if it still carries this transaction's confirmed receipt. @param {any} api @param {string} id @param {string} trashId @param {string} token */
async function forgetConfirmedEntry(api, id, trashId, token) {
  await api.documents.trash.mutate((draft) => {
    const stored = draft.entries?.[id];
    if (stored?.trashId === trashId && stored.official?.token === token && stored.official?.state === "confirmed") delete draft.entries[id];
  });
}

/**
 * DSH's delete call threw or returned no confirmation for the root. This call always reports a failure and
 * keeps the backup: only an explicit receipt proves deletion. If DSH still stores our staged root, that copy is
 * rolled back and the entry becomes an ordinary bin entry again. A root that disappeared despite the failed
 * call keeps its 'deleting' journal for an explicit retry or startup reconciliation to verify and finish.
 * @param {any} api @param {string} id @param {any} entry @param {string} token @param {string} code @param {string} message
 * @returns {Promise<never>} */
async function settleFailedDeletion(api, id, entry, token, code, message) {
  const state = await probeDeletion(api, id, entry, token);
  if (state === "present") {
    const clean = await cleanStaging(api, entry, token).catch(() => false);
    if (clean) await editJournal(api, id, entry.trashId, token, null).catch(() => {});
    throw codedError(code, message);
  }
  if (state === "gone") {
    throw codedError(code, `${message}; retry or reconcile to verify the unconfirmed result`);
  }
  throw codedError("official-delete-pending", `${id}: DSH's deletion result could not be confirmed (${message}); trash backup, staging and journal kept for retry`);
}

/**
 * Delete one trashed session through DSH, or return null when this host/backend uses the legacy plugin-only purge.
 * Throws after preserving the backup whenever official deletion cannot be confirmed.
 * @param {any} api @param {string} id @param {any} entry
 * @returns {Promise<{ deletedIds: string[] } | null>} */
export async function deleteWithOfficial(api, id, entry) {
  const prior = entry.official;
  if (prior !== undefined) {
    if (!prior || typeof prior !== "object" || !TOKEN_NAME.test(String(prior.token ?? "")) || !["staging", "deleting", "confirmed"].includes(prior.state)) {
      throw codedError("official-delete-journal", `${id}: the trash entry has an invalid official deletion journal; backup kept`);
    }
    if (prior.state === "confirmed") {
      const result = { deletedIds: Array.isArray(prior.deleted) ? prior.deleted : [id] };
      await finishConfirmed(api, id, entry, prior);
      return result;
    }
  }
  const registry = registryOrNull(api.ctx);
  const persistence = getService(api.ctx, "sessionPersistence");
  let supported = Boolean(
    registry && registry.canDeleteSessions === true && typeof registry.deleteSession === "function" &&
    persistence && typeof persistence.stat === "function" && typeof persistence.capabilities === "function" && persistence.capabilities()?.delete === true,
  );
  if (supported) {
    let stored;
    try {
      stored = await persistence.stat(id);
    } catch (error) {
      if (prior) throw codedError("official-delete-failed", `${id}: DSH could not inspect the staged session (${messageOf(error)}); backup kept`);
      throw error;
    }
    if (stored && stored.location?.kind !== "jsonl") supported = false;
    else if (!stored && !prior && !(await looksJsonl(trashTargetDir(api.paths, entry.trashId)))) supported = false;
  }
  if (!supported) {
    if (prior) throw codedError("official-delete-pending", `${id}: official deletion is still pending but this DSH host no longer exposes it; backup kept`);
    return null;
  }
  const payload = trashTargetDir(api.paths, entry.trashId);
  if (!(await exists(payload))) throw codedError("trash-not-found", `${id}: the trash payload is missing`);
  if (prior?.state === "deleting") {
    // The previous process died around the official call. Only the root's absence proves it landed.
    const state = await probeDeletion(api, id, entry, prior.token);
    if (state === "gone") {
      const confirmed = { token: prior.token, state: "confirmed", deleted: [id] };
      try {
        await editJournal(api, id, entry.trashId, prior.token, (stored) => { stored.official = confirmed; });
      } catch (error) {
        throw codedError("official-delete-journal", `${id}: DSH deleted the session but confirmation could not be recorded (${messageOf(error)}); backup kept`);
      }
      await finishConfirmed(api, id, entry, confirmed);
      return { deletedIds: confirmed.deleted };
    }
    if (state === "unknown") {
      throw codedError("official-delete-pending", `${id}: the previous official deletion could not be verified; trash backup, staging and journal kept for retry`);
    }
  }
  if (prior && !(await cleanStaging(api, entry, prior.token))) {
    throw codedError("official-staging-conflict", `${id}: a leftover staging marker could not be verified; backup kept`);
  }
  if (prior) {
    try { await editJournal(api, id, entry.trashId, prior.token, null); }
    catch (error) { throw codedError("official-delete-journal", `${id}: ${messageOf(error)}; backup kept`); }
  }
  if (await persistence.stat(id)) {
    throw codedError("official-copy-exists", `${id}: DSH already has a stored session with this id; its deletion was not requested and the bin backup was kept`);
  }
  const token = randomUUID();
  const fresh = { token, state: "staging" };
  let claimed = false;
  await api.documents.trash.mutate((draft) => {
    const stored = draft.entries?.[id];
    if (!stored || stored.trashId !== entry.trashId || stored.official) return;
    stored.official = fresh;
    claimed = true;
  });
  if (!claimed) throw codedError("official-delete-busy", `${id}: another deletion already claimed this trash entry`);
  try {
    await stageCopy(api, id, entry, payload, token);
  } catch (error) {
    const clean = await cleanStaging(api, entry, token).catch(() => false);
    if (clean) await editJournal(api, id, entry.trashId, token, null).catch(() => {});
    throw error;
  }
  let deleted;
  let failure;
  try {
    await editJournal(api, id, entry.trashId, token, (stored) => { stored.official.state = "deleting"; });
  } catch (error) {
    // DSH was never called: only this transaction's own staging may be rolled back.
    const clean = await cleanStaging(api, entry, token).catch(() => false);
    if (clean) await editJournal(api, id, entry.trashId, token, null).catch(() => {});
    throw codedError("official-delete-journal", `${id}: the official deletion could not be journaled (${messageOf(error)}); trash backup kept`);
  }
  try {
    deleted = await registry.deleteSession(id);
  } catch (error) {
    failure = error;
  }
  if (failure === undefined && Array.isArray(deleted) && deleted.includes(id)) {
    const confirmed = { token, state: "confirmed", deleted: [...new Set(deleted.map(String))] };
    try {
      await editJournal(api, id, entry.trashId, token, (stored) => { stored.official = confirmed; });
    } catch (error) {
      throw codedError("official-delete-journal", `${id}: DSH deleted the session but confirmation could not be recorded (${messageOf(error)}); backup kept`);
    }
    await finishConfirmed(api, id, entry, confirmed);
    return { deletedIds: confirmed.deleted };
  }
  if (failure !== undefined) {
    return await settleFailedDeletion(api, id, entry, token, "official-delete-failed", `${id}: DSH did not delete the session (${messageOf(failure)}); trash backup kept`);
  }
  return await settleFailedDeletion(api, id, entry, token, "official-delete-unconfirmed", `${id}: DSH did not confirm deleting the root session; trash backup kept`);
}

/**
 * Startup repair for a journal left by a dead process. An unconfirmed copy is removed (only with this entry's marker),
 * and the backup becomes an ordinary bin entry again. A confirmed deletion is only finished after its backup is removed.
 * @param {any} api @param {string} id @param {any} entry
 * @returns {Promise<"none" | "cleared" | "confirmed" | "kept">} */
export async function reconcileOfficialDeletion(api, id, entry) {
  const official = entry?.official;
  if (official === undefined) return "none";
  if (!official || typeof official !== "object" || !TOKEN_NAME.test(String(official.token ?? "")) || !["staging", "deleting", "confirmed"].includes(official.state)) return "kept";
  try {
    if (official.state === "confirmed") {
      await finishConfirmed(api, id, entry, official);
      await forgetConfirmedEntry(api, id, entry.trashId, official.token);
      return "confirmed";
    }
    if (official.state === "deleting") {
      const state = await probeDeletion(api, id, entry, official.token);
      if (state === "gone") {
        const confirmed = { token: official.token, state: "confirmed", deleted: [id] };
        await editJournal(api, id, entry.trashId, official.token, (stored) => { stored.official = confirmed; });
        await finishConfirmed(api, id, entry, confirmed);
        await forgetConfirmedEntry(api, id, entry.trashId, official.token);
        return "confirmed";
      }
      if (state === "unknown") return "kept";
    }
    if (!(await cleanStaging(api, entry, official.token))) return "kept";
    await editJournal(api, id, entry.trashId, official.token, null);
    return "cleared";
  } catch {
    return "kept";
  }
}
