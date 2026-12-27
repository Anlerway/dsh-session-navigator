/**
 * Reading paths for the workspace registry: DSH keeps two — the runtime `ctx.workspaceRegistry` (live entities, sessions
 * the file has not caught up with) and `<dshHome>/storages/workspace.json` (durable, version 2 or 3). The service wins
 * where it exists; the file is the fallback for a lean profile. Read-only: archive/pin writes stay on the service.
 * DSH 0.4 moved the directory off the workspace record into `environments` (`defaultEnvironmentId` names it), so both
 * readers resolve through {@link workspaceDirectory} instead of trusting a bare `path` field.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The durable registry file, relative to the DSH home. */
const WORKSPACE_FILE = join("storages", "workspace.json");

/**
 * The directory a workspace points at. DSH 0.3 stores it on the entity; DSH 0.4 stores only the id of the
 * environment whose first resource is that directory. Missing pieces answer "" rather than throwing: a workspace
 * without a directory is reported by the mover, not here.
 *
 * @param {any} entity workspace record or live entity
 * @param {any} [environments] DSH 0.4 `registry.environments` store (`mainDirectory(id)`)
 * @returns {string}
 */
export function workspaceDirectory(entity, environments) {
  const direct = typeof entity?.path === "string" ? entity.path : "";
  if (direct) return direct;
  const environmentId = typeof entity?.defaultEnvironmentId === "string" ? entity.defaultEnvironmentId : "";
  if (!environmentId || !environments || typeof environments.mainDirectory !== "function") return "";
  try {
    const path = environments.mainDirectory(environmentId);
    return typeof path === "string" ? path : "";
  } catch {
    return "";
  }
}

/** Read `workspace.json`; null when it is missing or unparsable. @param {string} dshHome
 * @returns {Promise<{ workspaceIds: string[], workspaces: Map<string, {id:string,title:string,path:string,createdAt:string|null,updatedAt:string|null,sessionIds:string[]}>, archivedSessionIds: string[], pinnedSessionIds: string[], defaultWorkspaceId: string | null } | null>} */
export async function readWorkspaceFile(dshHome) {
  let text;
  try {
    text = await readFile(join(dshHome, WORKSPACE_FILE), "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const global = parsed?.global ?? {};
  const table = parsed?.tables?.workspaces ?? {};
  const environments = parsed?.tables?.environments ?? {};

  const workspaceIds = Array.isArray(global.workspaceIds) ? global.workspaceIds.map(String) : [];
  /** @type {Map<string, any>} */
  const workspaces = new Map();
  for (const [id, record] of Object.entries(table)) {
    if (!record || typeof record !== "object") continue;
    const environment = record.defaultEnvironmentId ? environments[record.defaultEnvironmentId] : null;
    const environmentPath = Array.isArray(environment?.resources) && typeof environment.resources[0]?.path === "string"
      ? environment.resources[0].path
      : "";
    const path = typeof record.path === "string" && record.path ? record.path : environmentPath;
    workspaces.set(id, {
      id,
      title: typeof record.title === "string" && record.title ? record.title : (path ? baseName(path) : id),
      path,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : null,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : null,
      sessionIds: Array.isArray(record.sessionIds) ? record.sessionIds.map(String) : [],
    });
  }
  // The order is authoritative: table entries the order omits are appended rather than dropped, so a broken order still
  // cannot hide a workspace.
  for (const id of workspaces.keys()) if (!workspaceIds.includes(id)) workspaceIds.push(id);

  return {
    workspaceIds,
    workspaces,
    archivedSessionIds: Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds.map(String) : [],
    pinnedSessionIds: Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds.map(String) : [],
    defaultWorkspaceId: typeof global.defaultWorkspaceId === "string" ? global.defaultWorkspaceId : null,
  };
}

/** Normalize the live registry service to the file reader's shape; null when the service is absent. @param {any} service `ctx.workspaceRegistry`
 * @returns {ReturnType<typeof readWorkspaceFile> extends Promise<infer T> ? T : never | null} */
export function readWorkspaceService(service) {
  if (!service || typeof service.list !== "function") return null;
  let entities;
  try {
    entities = service.list();
  } catch {
    return null;
  }
  if (!Array.isArray(entities)) return null;

  /** @type {Map<string, any>} */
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

  // The registry keeps defaultWorkspaceId in private domain state with no getter (DSH's own sidebar reads that state).
  // Guessing from list position gets it wrong exactly when it matters: once the first workspace is deleted its id stays
  // in that state forever, so the registry has no default instead of pointing elsewhere. null is the honest answer, and
  // reader.js fills it in from the durable file.
  return {
    workspaceIds,
    workspaces,
    archivedSessionIds,
    pinnedSessionIds,
    defaultWorkspaceId: null,
  };
}

/**
 * @param {string} path
 * @returns {string}
 */
function baseName(path) {
  const trimmed = String(path ?? "").replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}
