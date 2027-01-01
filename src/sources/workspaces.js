/** Workspace snapshots from the public 0.4 WorkspaceRegistry/EnvironmentStore contract. */

/**
 * Main directory of a workspace, read only through workspace.defaultEnvironmentId
 * and registry.environments.mainDirectory(id). Missing services answer an empty string.
 * @param {any} workspace public Workspace snapshot
 * @param {any} [environments] public EnvironmentStore
 * @returns {string}
 */
export function workspaceDirectory(workspace, environments) {
  const environmentId = typeof workspace?.defaultEnvironmentId === "string" ? workspace.defaultEnvironmentId : "";
  if (!environmentId || typeof environments?.mainDirectory !== "function") return "";
  try {
    const path = environments.mainDirectory(environmentId);
    return typeof path === "string" ? path : "";
  } catch {
    return "";
  }
}

/**
 * Normalize the public registry snapshot to the reader's shape. No storage file
 * is read and no unfiltered registry field is consulted. archivedSessionIds and
 * pinnedSessionIds are public registry getters; defaultWorkspaceId has no public
 * getter, so it is honestly null and the UI marks no default workspace.
 * @param {any} service ctx.workspaceRegistry
 * @returns {{ workspaceIds: string[], workspaces: Map<string, any>, archivedSessionIds: string[], pinnedSessionIds: string[], defaultWorkspaceId: null } | null}
 */
export function readWorkspaceService(service) {
  if (!service || typeof service.list !== "function") return null;
  let entities;
  try { entities = service.list(); } catch { return null; }
  if (!Array.isArray(entities)) return null;
  const workspaces = new Map();
  const workspaceIds = [];
  const environments = service.environments;
  for (const entity of entities) {
    const id = typeof entity?.id === "string" ? entity.id : null;
    if (!id) continue;
    workspaceIds.push(id);
    const path = workspaceDirectory(entity, environments);
    workspaces.set(id, {
      id,
      title: typeof entity.title === "string" && entity.title ? entity.title : (path ? baseName(path) : id),
      path,
      createdAt: typeof entity.createdAt === "string" ? entity.createdAt : null,
      updatedAt: typeof entity.updatedAt === "string" ? entity.updatedAt : null,
      sessionIds: Array.isArray(entity.sessionIds) ? entity.sessionIds.map(String) : [],
    });
  }
  const archivedSessionIds = Array.isArray(service.archivedSessionIds) ? service.archivedSessionIds.map(String) : [];
  const pinnedSessionIds = Array.isArray(service.pinnedSessionIds) ? service.pinnedSessionIds.map(String) : [];
  return { workspaceIds, workspaces, archivedSessionIds, pinnedSessionIds, defaultWorkspaceId: null };
}

/** @param {string} path @returns {string} */
function baseName(path) {
  const trimmed = String(path ?? "").replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}
