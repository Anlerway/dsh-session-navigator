/** Public-registry and filesystem fixtures for move/copy tests. */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { canonicalRoot } from "./tmp-root.mjs";
export const LOG = "session.v4.jsonl.zstd";
export async function writeSession(home, project, sessionId, extra = {}) {
  const dir = join(home, "sessions", project, sessionId);
  await mkdir(dir, { recursive: true });
  const header = { type: "session", version: 4, id: sessionId, createdAt: 1_700_000_000_000, cwd: extra.cwd ?? "C:\\work\\source" };
  const events = extra.events ?? [{ seq: 0, type: "turn/start", time: 1, data: { turn: 1 } }, { seq: 1, type: "turn/end", time: 2, data: { turn: 1 } }];
  const log = join(dir, LOG);
  await writeFile(log, Buffer.concat([zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n")), zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n"))]));
  return { dir, log };
}
/** Only list(), Workspace.sessionIds, attachSession() and detachSession() are present. */
export function fakeRegistry(workspaces) {
  const entities = workspaces.map((record) => ({
    id: record.id,
    title: record.title,
    defaultEnvironmentId: record.defaultEnvironmentId,
    sessionIds: [...record.sessionIds],
    async attachSession(sessionId) { if (!this.sessionIds.includes(sessionId)) this.sessionIds.unshift(sessionId); },
    async detachSession(sessionId) { this.sessionIds = this.sessionIds.filter((id) => id !== sessionId); },
  }));
  return { list: () => entities, find: (id) => entities.find((entity) => entity.id === id) };
}
/** A registry whose attach enforces DSH's exclusive public ownership rule. */
export function ownershipRegistry(workspaces) {
  const registry = fakeRegistry(workspaces);
  const entities = registry.list();
  for (const entity of entities) {
    const attach = entity.attachSession;
    entity.attachSession = async function (sessionId) {
      for (const other of entities) {
        if (other.id !== this.id && other.sessionIds.includes(sessionId)) {
          throw Object.assign(new Error(`workspace ${other.id} already accounts for ${sessionId}`), { code: "WORKSPACE_SESSION_OWNED" });
        }
      }
      return attach.call(this, sessionId);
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
export function apiWith(home, registry) {
  return {
    ctx: {
      get(name) {
        if (name === "workspaceRegistry") return registry;
        return this[name];
      },
    },
    dshHome: () => home,
    reader: { invalidated: 0, snapshot: async () => ({ sessions: [] }), invalidate() { this.invalidated += 1; } },
  };
}
