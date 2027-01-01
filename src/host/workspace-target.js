/** Workspace membership through the public WorkspaceRegistry/Workspace contract. */

import { codedError } from "../store/sidecar.js";
import { registryOrNull } from "./registry.js";

/** The workspace registry, or a coded error. */
export function registryOf(ctx) {
  const registry = registryOrNull(ctx);
  if (!registry) throw codedError("capability-missing", "this DSH build mounts no workspace registry, so sessions cannot be moved");
  return registry;
}

/** Resolve a target workspace using the public list snapshot. */
export async function resolveTarget(registry, target) {
  const workspaceId = typeof target?.workspaceId === "string" ? target.workspaceId : "";
  if (!workspaceId) throw codedError("bad-request", "a target workspace id is required");
  const entity = registry.list().find((candidate) => candidate?.id === workspaceId);
  if (!entity) throw codedError("workspace-not-found", `workspace ${workspaceId} does not exist`);
  return { id: workspaceId, title: entity.title || workspaceId, entity };
}

/**
 * DSH 0.4 requires exclusive ownership. Detach the session from its other
 * workspaces first, then attach it through the target Workspace. If attach
 * fails, put the previous memberships back before surfacing the error.
 */
export async function attachReleasingOwners(registry, targetEntity, sessionId) {
  const list = () => registry.list().filter((entity) => entity?.id !== targetEntity.id && typeof entity?.detachSession === "function");
  const detached = [];
  const release = async (entities) => {
    for (const owner of entities) {
      await owner.detachSession(sessionId);
      if (!detached.includes(owner)) detached.push(owner);
    }
  };
  try {
    await release(list().filter((entity) => Array.isArray(entity.sessionIds) && entity.sessionIds.includes(sessionId)));
    try {
      await targetEntity.attachSession(sessionId);
    } catch (error) {
      if (error?.code !== "WORKSPACE_SESSION_OWNED") throw error;
      // The public sessionIds view only shows indexed Sessions. A durable owner
      // can still block attach if its log is currently unavailable. detachSession
      // is idempotent, so release every listed workspace and retry once.
      await release(list());
      await targetEntity.attachSession(sessionId);
    }
  } catch (error) {
    for (const owner of detached) await owner.attachSession(sessionId).catch(() => {});
    throw error;
  }
}
