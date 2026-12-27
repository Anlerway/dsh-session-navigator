/**
 * The workspace a move is aiming at: an id, the title beside it, and the realpath
 * spelling of its directory, which DSH compares as a string (`===` the path it
 * stored). `attachThroughIndex` picks up sessions a header spelling cannot match.
 */

import { mkdir, realpath } from "node:fs/promises";

import { codedError } from "../store/sidecar.js";
import { workspaceDirectory } from "../sources/workspaces.js";
import { releaseWriters, stopSession } from "./live-session.js";
import { registryOrNull } from "./registry.js";

/**
 * @param {any} error
 * @returns {string}
 */
function messageOf(error) {
  return String(error?.message ?? error);
}
/**
 * The registry is the authority on which workspaces exist; the directory is only
 * where their payload goes. Re-create it instead of refusing the move, and report
 * a missing workspace only when the directory cannot be made — a hand-deleted
 * folder still has its row, title and other sessions.
 *
 * @param {string} path absolute workspace path
 * @returns {Promise<void>}
 */
export async function ensureWorkspaceDir(path) {
  try {
    await mkdir(path, { recursive: true });
  } catch (error) {
    throw codedError("workspace-not-found", `workspace directory ${path} cannot be created: ${messageOf(error)}`);
  }
}

/**
 * `attachSession` compares strings, not paths: it folds a header's cwd through
 * realpath and requires `===` the record's path, so this spelling is the only one
 * a header can carry and still validate.
 *
 * A record spelling its folder differently — Windows `C:\Users\RUNNER~1\…` via
 * %TEMP% vs. realpath's long form, or other capitalisation after a re-add — is
 * not refused here: `attachThroughIndex` falls back to the entity's ledger write.
 *
 * @param {{ id: string, title: string, path: string }} resolved
 * @returns {Promise<string>} the path to store as the header's cwd
 */
export async function canonicalWorkspacePath(resolved) {
  try {
    return await realpath(resolved.path);
  } catch (error) {
    throw codedError(
      "workspace-not-found",
      `workspace directory ${resolved.path} cannot be opened: ${messageOf(error)}`,
    );
  }
}

/**
 * Attach through the registry, translating DSH's own sentence when it refuses: the
 * long line naming session, workspace and resolved path becomes the detail behind
 * a short one whose code names the next step.
 *
 * @param {any} entity
 * @param {string} sessionId
 * @param {string} workspacePath
 * @returns {Promise<void>}
 */
export async function attachOrExplain(entity, sessionId, workspacePath) {
  try {
    await entity.attachSession(sessionId);
  } catch (error) {
    const text = String(/** @type {any} */ (error)?.message ?? error ?? "").trim();
    const resolvedTo = /its cwd resolves to '([^']*)'/i.exec(text);
    if (resolvedTo) {
      throw codedError(
        "workspace-path-mismatch",
        `session ${sessionId} is filed under ${workspacePath}, but its cwd resolves to ${resolvedTo[1]}`,
      );
    }
    if (/\bcarries no cwd\b/i.test(text)) {
      throw codedError("session-corrupt", `session ${sessionId} has no cwd in its header: ${text}`);
    }
    if (/\bdoes not resolve\b|\bis not a directory\b/i.test(text)) {
      throw codedError(
        "workspace-path-mismatch",
        `session ${sessionId} cannot be validated against ${workspacePath}: ${text}`,
      );
    }
    throw error;
  }
}

/**
 * The workspace registry (native service), or a coded error.
 *
 * @param {any} ctx
 * @returns {any}
 */
export function registryOf(ctx) {
  const registry = registryOrNull(ctx);
  if (!registry) {
    throw codedError("capability-missing", "this DSH build mounts no workspace registry, so sessions cannot be moved");
  }
  return registry;
}


/**
 * Resolve a target workspace entity and the canonical directory its sessions
 * must claim.
 *
 * @param {any} registry
 * @param {any} target
 * @returns {{ id: string, title: string, path: string, environmentId: string }}
 */
export async function resolveTarget(registry, target) {
  const workspaceId = typeof target?.workspaceId === "string" ? target.workspaceId : "";
  if (!workspaceId) throw codedError("bad-request", "a target workspace id is required");
  const entity = registry.list().find((candidate) => candidate?.id === workspaceId);
  if (!entity) throw codedError("workspace-not-found", `workspace ${workspaceId} does not exist`);
  // DSH 0.3 keeps the directory on the entity; 0.4 keeps it in the environment named by defaultEnvironmentId.
  const path = workspaceDirectory(entity, registry.environments);
  if (!path) throw codedError("workspace-not-found", `workspace ${workspaceId} has no directory`);
  const environmentId = typeof entity.defaultEnvironmentId === "string" ? entity.defaultEnvironmentId : "";
  return { id: workspaceId, title: entity.title || workspaceId, path, environmentId };
}

/**
 * Teach the header index the new cwd first: an id left in the missing/invalid sets is filtered out of the sidebar.
 * @param {any} registry
 * @param {string} sessionId
 * @param {string} workspacePath
 * @param {any} header the header the payload now stores
 */
function teachIndex(registry, sessionId, workspacePath, header) {
  if (!registry) return;
  if (header && typeof registry.headers?.set === "function") registry.headers.set(sessionId, header);
  registry.host?.rememberSessionPath?.(sessionId, workspacePath);
  registry.invalidSessionPaths?.delete?.(sessionId);
  registry.missingSessionPaths?.delete?.(sessionId);
}

/**
 * `mutate` is what `attachSession` itself ends in, so this is the official write with validation skipped.
 * @param {any} entity
 * @param {string} sessionId
 * @returns {Promise<boolean>} whether the ledger could be written at all
 */
async function writeLedger(entity, sessionId) {
  if (typeof entity?.mutate !== "function") return false;
  const current = Array.isArray(entity.record?.sessionIds) ? entity.record.sessionIds : [];
  if (current.includes(sessionId)) return true;
  await entity.mutate((record) => (Array.isArray(record?.sessionIds) && record.sessionIds.includes(sessionId)
    ? record
    : { ...record, sessionIds: [sessionId, ...(record?.sessionIds ?? [])] }));
  return true;
}

/**
 * Attach without ever refusing a payload that is already in place. The session
 * stays open: a live header is frozen creation metadata no move can rewrite, and
 * detaching would make every client drop the row, which is worse than the stale
 * header. So the index is taught first, the ordinary attach is tried next, and
 * only its refusal falls through to a direct ledger write — a genuine spelling
 * disagreement still surfaces through `attachOrExplain`.
 *
 * @param {any} ctx host context (logger only; a profile without one is fine)
 * @param {any} entity target workspace entity
 * @param {string} sessionId
 * @param {string} workspacePath
 * @param {any} header the header the payload now stores
 * @returns {Promise<void>}
 */
export async function attachThroughIndex(ctx, entity, sessionId, workspacePath, header) {
  teachIndex(registryOrNull(ctx), sessionId, workspacePath, header);
  try {
    await attachOrExplain(entity, sessionId, workspacePath);
  } catch (error) {
    if (/** @type {any} */ (error)?.code !== "workspace-path-mismatch") throw error;
    if (!(await writeLedger(entity, sessionId))) throw error;
    ctx?.logger?.warn?.(`session-navigator: attach refused for ${sessionId} (${/** @type {any} */ (error)?.message ?? error}); wrote the membership ledger directly`);
  }
}

/**
 * Attach a session to its new workspace after releasing every other owner.
 * DSH 0.4 refuses an attach while another workspace still accounts the session
 * (`WORKSPACE_SESSION_OWNED`), so a move has to detach the old owner first;
 * detaching here rather than after the attach also works on 0.3, where the
 * registry tolerates two accounts for a moment. If the attach still fails, the
 * previous owners are put back so a failed move leaves the accounting untouched.
 *
 * @param {any} registry workspace registry
 * @param {any} targetEntity workspace entity receiving the session
 * @param {string} sessionId
 * @param {() => Promise<void>} attach the attach operation to perform
 * @returns {Promise<void>}
 */
export async function attachReleasingOwners(registry, targetEntity, sessionId, attach) {
  const owners = () => registry.list().filter((entity) => {
    if (entity.id === targetEntity.id) return false;
    const raw = Array.isArray(entity?.record?.sessionIds) ? entity.record.sessionIds : [];
    return raw.includes(sessionId);
  });
  const detached = [];
  try {
    for (const owner of owners()) {
      await owner.detachSession(sessionId);
      detached.push(owner);
    }
    await attach();
  } catch (error) {
    for (const owner of detached) await owner.attachSession(sessionId).catch(() => {});
    throw error;
  }
}

/**
 * A spent retry budget arrives as `session-busy`, a first attempt as raw `EBUSY`/`EPERM`/`EACCES`; both deserve a harder try.
 * @param {any} error
 * @returns {boolean}
 */
function isLockError(error) {
  const code = /** @type {any} */ (error)?.code;
  return code === "session-busy" || code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

/**
 * Relocate the payload, going one step harder if the directory stays locked: when
 * Windows still refuses the rename, something else holds a file in there, and only
 * stopping the session releases it — which costs the user the row, hence the last
 * attempt.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @param {(from: string, to: string) => Promise<void>} relocate
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export async function relocateReleasing(ctx, sessionId, relocate, from, to) {
  try {
    await relocate(from, to);
    return;
  } catch (error) {
    if (!isLockError(error)) throw error;
    const stopped = await stopSession(ctx, sessionId);
    if (stopped.stillRunning) throw error;
    await releaseWriters(ctx, sessionId);
    await relocate(from, to);
  }
}
