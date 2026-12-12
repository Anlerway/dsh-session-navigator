/**
 * Reading paths for the workspace registry: DSH keeps two — the runtime `ctx.workspaceRegistry` (live entities, sessions
 * the file has not caught up with) and `<dshHome>/storages/workspace.json` (durable, version 2). The service wins where
 * it exists; the file is the fallback for a lean profile. Read-only: archive/pin writes stay on the service.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The durable registry file, relative to the DSH home. */
const WORKSPACE_FILE = join("storages", "workspace.json");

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

  const workspaceIds = Array.isArray(global.workspaceIds) ? global.workspaceIds.map(String) : [];
  /** @type {Map<string, any>} */
  const workspaces = new Map();
  for (const [id, record] of Object.entries(table)) {
    if (!record || typeof record !== "object") continue;
    workspaces.set(id, {
      id,
      title: typeof record.title === "string" && record.title ? record.title : (typeof record.path === "string" ? baseName(record.path) : id),
      path: typeof record.path === "string" ? record.path : "",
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
  for (const entity of entities) {
    const id = typeof entity?.id === "string" ? entity.id : null;
    if (!id) continue;
    workspaceIds.push(id);
    workspaces.set(id, {
      id,
      title: typeof entity.title === "string" && entity.title ? entity.title : baseName(entity.path ?? id),
      path: typeof entity.path === "string" ? entity.path : "",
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
