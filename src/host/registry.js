/**
 * Workspace membership through the public DSH 0.4 Workspace contract: `list()`,
 * `Workspace.sessionIds`, `attachSession()` and `detachSession()`. The registry
 * serializes its own writes; callers must not reach into entities or a write queue.
 */

import { getService } from "../capabilities.js";

/** The workspace registry, or null when this host does not expose it. */
export function registryOrNull(ctx) {
  const registry = getService(ctx, "workspaceRegistry");
  return registry && typeof registry.list === "function" ? registry : null;
}

/** @param {any} registry @param {string} workspaceId @returns {any} */
function entityOf(registry, workspaceId) {
  const list = registry.list();
  return Array.isArray(list) ? list.find((entity) => entity?.id === workspaceId) ?? null : null;
}

/** Workspace ids that publicly account for a session. */
export function holdersOf(registry, sessionId) {
  const list = registry.list();
  if (!Array.isArray(list)) return [];
  return list.filter((entity) => Array.isArray(entity?.sessionIds) && entity.sessionIds.includes(sessionId)).map((entity) => entity.id);
}

/** Drop a session from every workspace that currently accounts for it. */
export async function detachEverywhere(registry, sessionId) {
  const visible = new Set(holdersOf(registry, sessionId));
  const detached = [];
  const entities = registry.list();
  if (!Array.isArray(entities)) return detached;
  // detachSession is idempotent for ids the workspace does not own. Calling it on
  // every public snapshot also clears durable accounting the filtered sessionIds
  // view does not expose (for example a session whose log is already in the bin).
  for (const entity of entities) {
    if (typeof entity?.detachSession !== "function") continue;
    await entity.detachSession(sessionId);
    if (visible.has(entity.id)) detached.push(entity.id);
  }
  return detached;
}

/** Add a session to a workspace through its public membership method. */
export async function attachTo(registry, workspaceId, sessionId) {
  if (!workspaceId) return false;
  const entity = entityOf(registry, workspaceId);
  if (typeof entity?.attachSession !== "function") return false;
  await entity.attachSession(sessionId);
  return true;
}
