/**
 * Workspace-registry accounting. A session lives in two places that do not
 * follow each other: the panel's `<home>/sessions` and DSH's sidebar, which lists
 * `<home>/storages/workspace.json`. Every helper tolerates a host without a registry.
 */

import { getService } from "../capabilities.js";

/**
 * The workspace registry, or null when this host does not expose one.
 *
 * @param {any} ctx
 * @returns {any}
 */
export function registryOrNull(ctx) {
  const registry = getService(ctx, "workspaceRegistry") ?? getService(ctx, "workspaces");
  return registry && typeof registry.list === "function" ? registry : null;
}

/**
 * @param {any} registry
 * @param {string} workspaceId
 * @returns {any} one workspace entity, or null
 */
function entityOf(registry, workspaceId) {
  const list = registry.list();
  if (!Array.isArray(list)) return null;
  return list.find((entity) => entity?.id === workspaceId) ?? null;
}

/** The raw id list one entity holds: `entity.sessionIds` is filtered by `cwd`, so a just-moved id vanishes; `record.sessionIds` is what makes detach possible.
 * @param {any} entity
 * @returns {string[]}
 */
function idsOf(entity) {
  if (Array.isArray(entity?.record?.sessionIds)) return entity.record.sessionIds;
  if (Array.isArray(entity?.sessionIds)) return entity.sessionIds;
  return [];
}

/**
 * Every workspace that currently accounts for one session.
 *
 * @param {any} registry
 * @param {string} sessionId
 * @returns {string[]}
 */
export function holdersOf(registry, sessionId) {
  /** @type {string[]} */
  const ids = [];
  for (const entity of registry.list()) {
    if (idsOf(entity).includes(sessionId)) ids.push(entity.id);
  }
  return ids;
}

/**
 * Run one registry mutation on the registry's own write chain (`enqueueOperation`):
 * bypassing it would let our detach race a rename or attach and lose one of them.
 *
 * @param {any} registry
 * @param {() => Promise<void>} operation
 * @returns {Promise<void>}
 */
export async function enqueue(registry, operation) {
  if (typeof registry.enqueueOperation === "function") return registry.enqueueOperation(operation);
  return operation();
}

/**
 * Drop one session from every workspace that still accounts for it.
 *
 * @param {any} registry
 * @param {string} sessionId
 * @returns {Promise<string[]>} the workspace ids it was detached from
 */
export async function detachEverywhere(registry, sessionId) {
  // Nothing to say means nothing to write: a startup pass over every entry in
  // the bin must not rewrite the registry for the ones that are already clean.
  if (holdersOf(registry, sessionId).length === 0) return [];
  /** @type {string[]} */
  let detached = [];
  await enqueue(registry, async () => {
    // Re-read inside the write chain: a stale list can miss the workspace that
    // now holds the session (detaching twice is a no-op).
    const holders = holdersOf(registry, sessionId);
    for (const workspaceId of holders) {
      const entity = entityOf(registry, workspaceId);
      if (typeof entity?.detachSession !== "function") continue;
      await entity.detachSession(sessionId);
      detached.push(workspaceId);
    }
  });
  return detached;
}

/**
 * Account one session to a workspace again, the way a restore expects.
 * `attachSession` validates the header's `cwd` and throws when that directory is
 * gone: a rejection means "the panel has it, DSH's sidebar does not", not a failed restore.
 *
 * @param {any} registry
 * @param {string} workspaceId
 * @param {string} sessionId
 * @returns {Promise<boolean>} whether the workspace accepted it
 */
export async function attachTo(registry, workspaceId, sessionId) {
  if (!workspaceId) return false;
  const entity = entityOf(registry, workspaceId);
  if (typeof entity?.attachSession !== "function") return false;
  await enqueue(registry, async () => {
    await entity.attachSession(sessionId);
  });
  return true;
}
