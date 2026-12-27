/**
 * Filesystem and workspace-registry fixtures shared by the move and copy tests.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";

import { canonicalRoot } from "./tmp-root.mjs";

export const LOG = "session.v4.jsonl.zstd";

/** Write a session log with a real header frame and one event frame.
 * @param {{ cwd?: string, events?: object[], origin?: string, parentSession?: string, delegationDepth?: number }} [extra]
 * @returns {Promise<{ dir: string, log: string }>} */
export async function writeSession(home, project, sessionId, extra = {}) {
  const dir = join(home, "sessions", project, sessionId);
  await mkdir(dir, { recursive: true });
  const header = {
    type: "session",
    version: 4,
    id: sessionId,
    createdAt: 1_700_000_000_000,
    cwd: extra.cwd ?? "C:\\work\\source",
    ...(extra.origin ? { origin: extra.origin } : {}),
    ...(extra.parentSession ? { parentSession: extra.parentSession } : {}),
    ...(typeof extra.delegationDepth === "number" ? { delegationDepth: extra.delegationDepth } : {}),
  };
  const events = extra.events ?? [
    { seq: 0, type: "turn/start", time: 1, data: { turn: 1 } },
    { seq: 1, type: "turn/end", time: 2, data: { turn: 1 } },
  ];
  const headerFrame = zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n"));
  const bodyFrame = zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n"));
  const log = join(dir, LOG);
  await writeFile(log, Buffer.concat([headerFrame, bodyFrame]));
  return { dir, log };
}

/** A registry with the two methods the move path actually uses.
 * @param {Array<{ id: string, title: string, path: string, sessionIds: string[] }>} workspaces */
export function fakeRegistry(workspaces) {
  const entities = workspaces.map((record) => ({
    id: record.id,
    title: record.title,
    path: record.path,
    record,
    async attachSession(sessionId) {
      if (!record.sessionIds.includes(sessionId)) record.sessionIds.unshift(sessionId);
    },
    async detachSession(sessionId) {
      record.sessionIds = record.sessionIds.filter((id) => id !== sessionId);
    },
    // `attachSession` ends in this call (entity.ts:160-162), so a move that
    // bypasses the validation step still writes through the official path.
    async mutate(change) {
      const next = change(record);
      if (next !== record) Object.assign(record, next);
      return next;
    },
  }));
  return {
    entities,
    headers: new Map(),
    invalidSessionPaths: new Set(),
    missingSessionPaths: new Set(),
    host: {
      sessionPaths: new Map(),
      rememberSessionPath(id, path) { this.sessionPaths.set(id, path); },
    },
    failAttach: false,
    list: () => entities,
    // `indexHeader(header, cwd)` is private in the host and needs a resolved cwd
    // (`cwd.status`); the plugin has no business calling it. Reaching for it fails
    // the move here instead of only on a machine whose host is that shape.
    async indexHeader() {
      throw new TypeError("indexHeader is private; the list API is the one to call");
    },
    async listStoredHeaders() {
      return [...this.headers.values()];
    },
    async replaceHeaderIndex(headers) {
      this.headers = new Map(headers.map((entry) => [entry.id, entry]));
    },
    async enqueueOperation(operation) {
      return operation();
    },
    find(id) {
      return entities.find((entity) => entity.id === id);
    },
  };
}


/** A DSH 0.4 registry: workspaces have no `path`, the directory lives on `environments`.
 * @param {Array<{ id: string, title: string, path: string, sessionIds: string[] }>} workspaces */
export function environmentRegistry(workspaces) {
  const registry = fakeRegistry(workspaces);
  for (const entity of registry.entities) {
    delete entity.path;
    entity.defaultEnvironmentId = `env-${entity.id}`;
  }
  registry.environments = {
    mainDirectory(id) {
      const workspace = workspaces.find((candidate) => `env-${candidate.id}` === id);
      if (!workspace) throw new Error(`unknown environment ${id}`);
      return workspace.path;
    },
  };
  return registry;
}

/** A DSH 0.4 registry that refuses an attach while another workspace still accounts the session.
 * @param {Array<{ id: string, title: string, path: string, sessionIds: string[] }>} workspaces */
export function ownershipRegistry(workspaces) {
  const registry = fakeRegistry(workspaces);
  for (const entity of registry.entities) {
    const attach = entity.attachSession.bind(entity);
    entity.attachSession = async (sessionId) => {
      for (const other of registry.entities) {
        if (other.id !== entity.id && other.record.sessionIds.includes(sessionId)) {
          throw Object.assign(
            new Error(`cannot attach session '${sessionId}': workspace '${other.id}' already accounts it`),
            { code: "WORKSPACE_SESSION_OWNED" },
          );
        }
      }
      return attach(sessionId);
    };
  }
  return registry;
}

export async function sandbox() {
  const root = await canonicalRoot("se-move-");
  const home = join(root, "home");
  await mkdir(join(home, "sessions"), { recursive: true });
  return { root, home, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** An api whose ctx resolves a specific registry.
 * @param {any} registry */
export function apiWith(home, registry) {
  return {
    ctx: {
      get(name) {
        if (name === "workspaceRegistry") return registry;
        return this[name];
      },
    },
    dshHome: () => home,
    reader: { invalidated: 0, invalidate() { this.invalidated += 1; } },
  };
}
