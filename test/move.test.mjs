/**
 * Cross-workspace move and copy, tested against real filesystems: the artifact
 * lands in the target's directory under DSH's encoding, its header cwd is
 * rewritten, events stay byte-identical, and a failed swap puts the bytes back.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";

import {
  encodeSegment,
  projectKey,
  readArtifact,
  inheritedCutOf,
  isContiguousLog,
  retargetDeliveryMarkers,
} from "../src/sources/artifact.js";
import { moveSessions, reconcileMoves } from "../src/host/move.js";
import { recordMove, journalPath } from "../src/host/move-journal.js";
import { dataPaths } from "../src/paths.js";
import { canonicalRoot } from "./support/tmp-root.mjs";

const LOG = "session.v4.jsonl.zstd";

/** Write a session log with a real header frame and one event frame.
 * @param {{ cwd?: string, events?: object[], origin?: string, parentSession?: string, delegationDepth?: number }} [extra]
 * @returns {Promise<{ dir: string, log: string }>} */
async function writeSession(home, project, sessionId, extra = {}) {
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
function fakeRegistry(workspaces) {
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
function environmentRegistry(workspaces) {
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
function ownershipRegistry(workspaces) {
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

function fakeApi(home) {
  return {
    ctx: {
      get: (name) => (name === "workspaceRegistry" ? this.registry : undefined),
      sessions: { get: () => undefined },
    },
    dshHome: () => home,
    reader: { invalidated: 0, invalidate() { this.invalidated += 1; } },
  };
}

async function sandbox() {
  const root = await canonicalRoot("se-move-");
  const home = join(root, "home");
  await mkdir(join(home, "sessions"), { recursive: true });
  return { root, home, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** An api whose ctx resolves a specific registry.
 * @param {any} registry */
function apiWith(home, registry) {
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

// ── path encoding ───────────────────────────────────────────────────────────

test("projectKey reproduces DSH's directory names", () => {
  assert.equal(projectKey("C:\\Users\\alice\\Desktop\\session-navigator"), "--C-Users-alice-Desktop-session-navigator--");
  assert.equal(projectKey("C:\\Users\\alice\\.dsh\\dsh_orb"), "--C-Users-alice-.dsh-dsh_orb--");
  // The observed escaped names: spaces become ~0020, parentheses ~0028/~0029.
  assert.equal(
    projectKey("C:\\Users\\alice\\Downloads\\新建文件夹 (2)"),
    "--C-Users-alice-Downloads-~65B0~5EFA~6587~4EF6~5939~0020~00282~0029--",
  );
  assert.equal(projectKey("C:\\Users\\alice\\Downloads\\新建文件夹"), "--C-Users-alice-Downloads-~65B0~5EFA~6587~4EF6~5939--");
});

test("encodeSegment escapes exactly what DSH escapes", () => {
  assert.equal(encodeSegment("session-c312bb10-0f03-4d1c-a6f3-140f7725d4ab"), "session-c312bb10-0f03-4d1c-a6f3-140f7725d4ab");
  assert.equal(encodeSegment("."), "~002E");
  assert.equal(encodeSegment(".."), "~002E~002E");
  assert.equal(encodeSegment("a~b"), "a~007Eb");
  assert.equal(encodeSegment("a:b"), "a~003Ab");
});

// ── artifact I/O ────────────────────────────────────────────────────────────

test("readArtifact decodes every frame and keeps event order", async () => {
  const box = await sandbox();
  try {
    const { log } = await writeSession(box.home, "proj", "s1");
    const artifact = await readArtifact(log);
    assert.equal(artifact.header.id, "s1");
    assert.equal(artifact.events.length, 2);
    assert.deepEqual(artifact.events.map((event) => event.seq), [0, 1]);
  } finally {
    await box.cleanup();
  }
});

test("a log whose tail is still being written exports everything before it", async () => {
  const box = await sandbox();
  try {
    const { log } = await writeSession(box.home, "proj", "s1");
    // A writer halfway through appending an event: the frame is torn, so the
    // file no longer ends with a complete line.
    const torn = zstdCompressSync(Buffer.from(JSON.stringify({ seq: 2, type: "turn/start" })));
    await appendFile(log, torn.subarray(0, 8));

    await assert.rejects(
      () => readArtifact(log),
      (error) => error.code === "session-corrupt",
      "a rewrite must still refuse to guess what the torn frame held",
    );
    const artifact = await readArtifact(log, { tolerateTail: true });
    assert.deepEqual(artifact.events.map((event) => event.seq), [0, 1], "the complete frames are all exported");
  } finally {
    await box.cleanup();
  }
});

test("an export drops the half-written JSON line instead of failing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-artifact-"));
  try {
    const log = join(dir, "session.v4.jsonl");
    const lines = [
      JSON.stringify({ type: "session", version: 4, id: "s1", cwd: "C:/work" }),
      JSON.stringify({ seq: 0, type: "turn/start" }),
      '{"seq":1,"type":"tur',
    ];
    await writeFile(log, lines.join("\n"));

    await assert.rejects(() => readArtifact(log), (error) => error.code === "session-corrupt");
    const artifact = await readArtifact(log, { tolerateTail: true });
    assert.deepEqual(artifact.events.map((event) => event.seq), [0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("inheritedCutOf finds the final inherited marker", () => {  assert.equal(inheritedCutOf([{ seq: 0 }, { seq: 1, type: "session/end-seed", data: { inherited: true } }]), 2);
  assert.equal(inheritedCutOf([{ seq: 0 }, { seq: 1, type: "session/end-seed", data: {} }]), null);
  assert.equal(isContiguousLog([{ seq: 0 }, { seq: 1 }]), true);
  assert.equal(isContiguousLog([{ seq: 0 }, { seq: 2 }]), false);
});

// ── move ────────────────────────────────────────────────────────────────────

test("moving a session rewrites cwd and swaps the registry accounting", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const { dir, log } = await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    assert.deepEqual(result.results[0].fromWorkspaceIds, ["w-source"]);

    assert.equal(existsSync(dir), false, "the source directory must be gone");
    const movedLog = result.results[0].artifactTo;
    const moved = await readArtifact(movedLog);
    assert.equal(moved.header.cwd, targetPath);
    assert.equal(moved.header.id, "s1");
    assert.equal(moved.header.createdAt, 1_700_000_000_000, "header fields other than cwd are preserved");
    assert.equal(moved.events.length, 2, "the events survive the move");

    assert.deepEqual(registry.find("w-source").record.sessionIds, []);
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
    assert.equal(registry.headers.get("s1").cwd, targetPath);
  } finally {
    await box.cleanup();
  }
});

test("the registry index is refreshed through the host's list API", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
// A running host has already indexed this session, so its cache names the old cwd —
// and for a session that is not live the host answers from that cache
// (workspace/src/index.ts:1025-1026) until it restarts.
    registry.headers.set("s1", { id: "s1", cwd: "C:\\work\\source" });
    registry.headers.set("s2", { id: "s2", cwd: "C:\\work\\elsewhere" });
    const api = apiWith(box.home, registry);
    await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });

    assert.equal(result.results[0].moved, true);
// The double's `indexHeader` throws, so a successful move proves the plugin never
// reached for the private per-session call. The replacement list has to carry the
// untouched sessions too, or the refresh would erase them.
    assert.equal(registry.headers.get("s1").cwd, targetPath, "the index follows the payload");
    assert.equal(registry.headers.get("s2").cwd, "C:\\work\\elsewhere", "other sessions keep their entry");
  } finally {
    await box.cleanup();
  }
});

test("a failed registry attach rolls both the bytes and the accounting back", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const target = registry.find("w-target");
    target.attachSession = async () => {
      throw Object.assign(new Error("registry is read-only right now"), { code: "gateway/internal" });
    };
    const api = apiWith(box.home, registry);
    const { dir } = await writeSession(box.home, "proj", "s1");

    await assert.rejects(
      () => moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } }),
      /read-only/,
    );

    assert.equal(existsSync(join(dir, LOG)), true, "the artifact must be back where it started");
    const restored = await readArtifact(join(dir, LOG));
    assert.equal(restored.header.cwd, "C:\\work\\source", "the original header is restored");
    assert.equal(registry.headers.get("s1").cwd, "C:\\work\\source");
    assert.deepEqual(registry.find("w-source").record.sessionIds, ["s1"]);
  } finally {
    await box.cleanup();
  }
});

test("a registry that refuses a second owner gets the old account released first", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = ownershipRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });

    assert.equal(result.results[0].moved, true);
    assert.deepEqual(registry.find("w-source").record.sessionIds, [], "the old owner is released first");
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
    const moved = await readArtifact(result.results[0].artifactTo);
    assert.equal(moved.header.cwd, targetPath);
  } finally {
    await box.cleanup();
  }
});

test("moving into the workspace that already owns the session is a no-op", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
    ]);
    const api = apiWith(box.home, registry);
// The payload has to be where the registry says it is for the no-op to be a no-op:
// a session the registry calls "home" while its log sits in another project
// directory is exactly the state L5 refused to report as success.
    const project = projectKey("C:\\work\\source");
    const { dir } = await writeSession(box.home, project, "s1", { cwd: "C:\\work\\source" });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-source" } });
    assert.equal(result.results[0].moved, false);
    assert.equal(existsSync(join(dir, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("a session the registry calls home but the payload is not in is put where it belongs", async () => {
  const box = await sandbox();
  try {
    const workspacePath = join(box.root, "source");
    await mkdir(workspacePath, { recursive: true });
    const registry = fakeRegistry([{ id: "w-source", title: "source", path: workspacePath, sessionIds: ["s1"] }]);
    const api = apiWith(box.home, registry);
    const { dir } = await writeSession(box.home, "proj", "s1", { cwd: workspacePath });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-source" } });
    assert.equal(result.results[0].moved, true);
    assert.equal(existsSync(join(dir, LOG)), false);
    assert.equal(existsSync(join(box.home, "sessions", projectKey(workspacePath), "s1", LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("a subagent moves on its own", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
// A delegation's log is a session directory like any other, so the row the user
// picked is the row that moves. Its parent keeps pointing at the id, which does not
// change.
    const { dir } = await writeSession(box.home, "proj", "s1", { origin: "subagent", delegationDepth: 1 });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    assert.deepEqual(result.results[0].children, { moved: [], failed: [] });
    assert.equal(existsSync(join(dir, LOG)), false);
    assert.equal(existsSync(join(box.home, "sessions", projectKey(targetPath), "s1", LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("moving a parent takes its delegations along", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const parent = await writeSession(box.home, "proj", "s1");
    const child = await writeSession(box.home, "proj", "s2", { origin: "subagent", parentSession: "s1", delegationDepth: 1 });
    const grandchild = await writeSession(box.home, "proj", "s3", { origin: "subagent", parentSession: "s2", delegationDepth: 2 });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    assert.deepEqual(result.results[0].children, { moved: ["s2", "s3"], failed: [] });
    const targetProject = join(box.home, "sessions", projectKey(targetPath));
    for (const id of ["s1", "s2", "s3"]) {
      assert.equal(existsSync(join(targetProject, id, LOG)), true, `${id} followed the parent`);
    }
    assert.equal(existsSync(parent.dir), false);
    assert.equal(existsSync(child.dir), false, "the delegation does not stay behind in the old workspace");
    assert.equal(existsSync(grandchild.dir), false);
  } finally {
    await box.cleanup();
  }
});

test("a fork is not a delegation and does not follow anything", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
// A fork names a parent but declares no origin and depth 0: it is a copy the user
// asked for, and moving the original must not drag it along.
    await writeSession(box.home, "proj", "s1");
    const fork = await writeSession(box.home, "proj", "s2", { parentSession: "s1" });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.deepEqual(result.results[0].children, { moved: [], failed: [] });
    assert.equal(existsSync(join(fork.dir, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("a generating session is refused instead of being moved under its writer", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    // Open *and* streaming: the agent holds a writer on the log.
    api.ctx.sessions = { get: (id) => (id === "s1" ? { id: "s1" } : undefined) };
    api.ctx.agents = { get: (id) => (id === "s1" ? { id: "s1", status: "running" } : undefined) };
    await writeSession(box.home, "proj", "s1");

    await assert.rejects(
      () => moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } }),
      (error) => error.code === "session-active",
      "a batch where nothing moved surfaces the failure instead of a 200 of refusals",
    );
  } finally {
    await box.cleanup();
  }
});

test("an open but idle session is flushed, closed and moved without being taken off screen", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const calls = [];
    const row = { id: "s1", detach() { calls.push("detach"); } };
// The persistence write handle the agent leaves behind. Closing it is what makes the
// rename legal on Windows; a scope dispose also closes it, but at the price of
// unloading the host's agent-creation scope.
    const handle = { id: "s1", access: "write", close() { calls.push("close-writer"); } };
    const services = {
      sessions: {
        get: (id) => (id === "s1" ? row : undefined),
        store: { get: (id) => (id === "s1" ? row : undefined) },
        async flush(session) { calls.push(`flush:${session?.id ?? "?"}`); },
      },
      agents: {
        get: (id) => (id === "s1" ? agent : undefined),
        store: { delete: (id) => calls.push(`agents.delete:${id}`) },
      },
      sessionPersistence: {
        tracker: { writers: new Map([["s1", handle]]), openHandles: new Set([handle]) },
        coordinator: { retirements: new Map(), states: new Map() },
      },
    };
// An agent record that is open but not generating: no reason to refuse. The move
// still has to close it — a live agent keeps the log writer open, and Windows
// refuses the directory rename until that handle is gone.
    const agent = {
      id: "s1",
      status: "idle",
      cancel(cause) { calls.push(`cancel:${JSON.stringify(cause)}`); },
      whenIdle() { calls.push("whenIdle"); return Promise.resolve(); },
// Never called: disposing the loop fiber unloads the Cordis scope the host creates
// agents on, and the next "new session" then fails with
// `cannot create effect on inactive context`.
      scope: { dispose() { calls.push("dispose"); } },
    };
    api.ctx.get = (name) => (name === "workspaceRegistry" ? registry : services[name]);
    const { dir } = await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true, "an idle open session moves");
    assert.deepEqual(
      calls,
      ["flush:s1", "close-writer"],
      "flush, then close the writer: dropping the agent row would take the row off every client",
    );
    assert.equal(
      services.sessions.get("s1"),
      row,
      "the session the user has on screen is still the live row after the move",
    );
    assert.equal(
      calls.includes("dispose"),
      false,
      "the loop fiber is never disposed: that is what breaks the next createSession",
    );
    assert.equal(existsSync(join(dir, LOG)), false);
    assert.equal(existsSync(join(box.home, "sessions", projectKey(targetPath), "s1", LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("a session DSH still has open moves out of the cwd it was opened from", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    const sourcePath = join(box.root, "source-workspace");
    await mkdir(targetPath, { recursive: true });
    await mkdir(sourcePath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
  // A live session's cwd is deep-frozen (core/session/src/index.ts:566-574), so an
  // attach is compared against the workspace it was opened from; the fix teaches the
  // index the new path instead of closing the session, whose row stays in `rows`.
    const rows = new Map();
    const services = {
      sessions: {
        get: (id) => rows.get(id),
        store: { get: (id) => rows.get(id) },
      },
    };
    rows.set("s1", {
      id: "s1",
      header: { id: "s1", cwd: sourcePath },
      detach() { rows.delete("s1"); },
    });
    const target = registry.find("w-target");
    const plainAttach = target.attachSession.bind(target);
    target.attachSession = async (sessionId) => {
      const open = services.sessions.get(sessionId);
      if (open && open.header.cwd !== target.path) {
        throw new Error(
          `cannot attach session '${sessionId}' to workspace 'w-target': its cwd resolves to '${open.header.cwd}'`,
        );
      }
      await plainAttach(sessionId);
    };
    const api = apiWith(box.home, registry);
    api.ctx.get = (name) => (name === "workspaceRegistry" ? registry : services[name]);
    const { dir } = await writeSession(box.home, "proj", "s1", { cwd: sourcePath });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true, JSON.stringify(result.results[0]));
    assert.equal(existsSync(dir), false, "the log left the source project directory");
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
    const moved = await readArtifact(join(box.home, "sessions", projectKey(targetPath), "s1", LOG));
    assert.equal(moved.header.cwd, targetPath);
    assert.equal(
      registry.host.sessionPaths.get("s1"),
      targetPath,
      "the registry index is taught the new path, so the workspace keeps listing the session",
    );
    assert.notEqual(
      services.sessions.get("s1"),
      undefined,
      "the open session is left open: detaching it would drop the row from every client",
    );
  } finally {
    await box.cleanup();
  }
});

test("a log marked read-only is replaced instead of reported as EPERM", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const { log } = await writeSession(box.home, "proj", "s1");
// A read-only attribute survives a directory rename, and Windows refuses to replace
// such a file — the byte-for-byte shape of the `io-error: EPERM` a user hit on a log
// nobody was holding.
    await chmod(log, 0o444);

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true, JSON.stringify(result.results[0]));
    const movedLog = result.results[0].artifactTo;
    assert.equal((await readArtifact(movedLog)).header.cwd, targetPath);
    // The retry must leave a log the host can still append to.
    await appendFile(movedLog, Buffer.alloc(0));
  } finally {
    await box.cleanup();
  }
});

test("one refused id does not cancel the ids that could move", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    api.ctx.sessions = { get: (id) => (id === "s1" ? { id: "s1" } : undefined) };
    api.ctx.agents = { get: (id) => (id === "s1" ? { id: "s1", status: "running" } : undefined) };
    const live = await writeSession(box.home, "proj", "s1");
    const idle = await writeSession(box.home, "proj", "s2");

    const result = await moveSessions(api, { ids: ["s1", "s2"], target: { workspaceId: "w-target" } });
    assert.equal(result.results.length, 2, "every id gets an entry, in the order it was asked for");
    assert.deepEqual(
      result.results.map((row) => [row.sessionId, row.ok, row.code]),
      [
        ["s1", false, "session-active"],
        ["s2", true, undefined],
      ],
      "the live session is reported, and the idle one still moves",
    );
    assert.equal(existsSync(join(live.dir, LOG)), true, "the refused session keeps its log where it was");
    assert.equal(existsSync(idle.dir), false);
  } finally {
    await box.cleanup();
  }
});

test("a workspace whose directory was deleted is re-created instead of refused", async () => {
  const box = await sandbox();
  try {
    // The registry row is the workspace; the folder named by its path is just
    // where the logs go, and the user is free to delete it from Explorer.
    const targetPath = join(box.root, "deleted-workspace");
    const registry = fakeRegistry([
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const { dir } = await writeSession(box.home, "proj", "s1");
    assert.equal(existsSync(targetPath), false, "the folder really is gone");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true, "a missing folder is not a missing workspace");
    assert.equal(existsSync(targetPath), true, "the folder is re-created for the move");
    assert.equal(existsSync(join(box.home, "sessions", projectKey(targetPath), "s1", LOG)), true);
    assert.equal(existsSync(join(dir, LOG)), false);
  } finally {
    await box.cleanup();
  }
});

test("a workspace recorded under another spelling of its own folder still takes sessions", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(join(box.root, "detour"), { recursive: true });
    await mkdir(targetPath, { recursive: true });
// One folder, two spellings: what a hand-added workspace, a re-created folder or a
// stale record looks like. DSH's attach compares `realpath(header.cwd) ===
// record.path` (entity.ts:152), so the move must land anyway instead of refusing.
    const otherSpelling = join(box.root, "detour", "..", "target-workspace");
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: otherSpelling, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const { dir } = await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    assert.equal(existsSync(dir), false, "the payload left the old project directory");
    const moved = await readArtifact(result.results[0].artifactTo);
    assert.equal(moved.header.cwd, targetPath, "the header carries the realpath spelling every registry stores");
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
    assert.equal(registry.host.sessionPaths.get("s1"), targetPath, "the index and the ledger agree");
  } finally {
    await box.cleanup();
  }
});

test("copying into a workspace whose directory was deleted re-creates it too", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "deleted-workspace");
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    const copy = result.results[0];
    assert.equal(copy.copied, true);
    assert.equal(existsSync(targetPath), true);
    const duplicated = await readArtifact(copy.artifactTo);
    assert.equal(duplicated.header.cwd, targetPath, "the copy is filed under the re-created folder");
  } finally {
    await box.cleanup();
  }
});

test("moving into a DSH 0.4 workspace resolves its environment and follows it", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-env");
    await mkdir(targetPath, { recursive: true });
    const registry = environmentRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const original = [
      { seq: 0, type: "environment/change", time: 1, data: { id: "env-w-source" } },
      { seq: 1, type: "turn/start", time: 2, data: { turn: 1 } },
      { seq: 2, type: "turn/end", time: 3, data: { turn: 1 } },
    ];
    await writeSession(box.home, "proj", "s1", { events: original });

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    const moved = await readArtifact(result.results[0].artifactTo);
    assert.equal(moved.header.cwd, targetPath, "the directory came from the target environment");
    assert.deepEqual(moved.events.slice(0, 3), original, "existing events stay untouched");
    assert.equal(moved.events.at(-1).type, "environment/change");
    assert.equal(moved.events.at(-1).seq, 3);
    assert.deepEqual(moved.events.at(-1).data, { id: "env-w-target" });
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
  } finally {
    await box.cleanup();
  }
});

test("a DSH 0.4 move leaves a log with no recorded environment byte-identical", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-adopt");
    await mkdir(targetPath, { recursive: true });
    const registry = environmentRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    const moved = await readArtifact(result.results[0].artifactTo);
    assert.equal(moved.header.cwd, targetPath);
    assert.equal(moved.events.length, 2, "no environment event is invented; DSH adopts the target default itself");
  } finally {
    await box.cleanup();
  }
});

test("copying into a DSH 0.4 workspace sequences the environment event before the title", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-copy-env");
    await mkdir(targetPath, { recursive: true });
    const registry = environmentRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    await writeSession(box.home, "proj", "s1", {
      events: [
        { seq: 0, type: "environment/change", time: 1, data: { id: "env-w-source" } },
        { seq: 1, type: "turn/start", time: 2, data: { turn: 1 } },
        { seq: 2, type: "turn/end", time: 3, data: { turn: 1 } },
      ],
    });

    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    const duplicated = await readArtifact(result.results[0].artifactTo);
    assert.equal(duplicated.header.cwd, targetPath);
    assert.deepEqual(duplicated.events.slice(-2).map((event) => event.type), ["environment/change", "session/title"]);
    assert.deepEqual(duplicated.events.slice(-2).map((event) => event.seq), [3, 4]);
    assert.deepEqual(duplicated.events.at(-2).data, { id: "env-w-target" });
  } finally {
    await box.cleanup();
  }
});

test("an unknown target workspace is refused before anything moves", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
    ]);
    const api = apiWith(box.home, registry);
    const { dir } = await writeSession(box.home, "proj", "s1");

    await assert.rejects(
      () => moveSessions(api, { ids: ["s1"], target: { workspaceId: "nope" } }),
      (error) => error.code === "workspace-not-found",
    );
    assert.equal(existsSync(join(dir, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

// ── copy ────────────────────────────────────────────────────────────────────

// ── intent journal ──────────────────────────────────────────────────────────

test("the paths a boot hands over carry the data directory the journal lives in", () => {
// The journal is written beside the sidecars, so the paths object has to name the
// directory: without this key every journal write is skipped and reconcile becomes
// a no-op that reports nothing.
  const dir = join(tmpdir(), "se-paths-data");
  assert.equal(dataPaths(dir).dataDir, dir);
});

test("a move interrupted after the payload arrived is finished at the next start", async () => {
  const box = await sandbox();
  try {
    const workspacePath = join(box.root, "target");
    await mkdir(workspacePath, { recursive: true });
    const registry = fakeRegistry([{ id: "w-target", title: "target", path: workspacePath, sessionIds: [] }]);
    const api = apiWith(box.home, registry);
    api.paths = dataPaths(join(box.root, "data"));
    await mkdir(api.paths.dataDir, { recursive: true });

    // The state a crash leaves behind: the payload is at the destination, the
    // registry has not heard about it, and the journal still names the move.
    const project = projectKey(workspacePath);
    const { dir } = await writeSession(box.home, project, "s1", { cwd: workspacePath });
    await recordMove(api.paths, {
      sessionId: "s1",
      from: join(box.home, "sessions", "elsewhere"),
      to: dir,
      logName: LOG,
      workspaceId: "w-target",
      header: { id: "s1", cwd: workspacePath },
      startedAt: Date.now(),
    });

    const result = await reconcileMoves(api);
    assert.deepEqual(result.finished, ["s1"]);
    assert.deepEqual(result.dropped, []);
    assert.deepEqual(registry.entities[0].record.sessionIds, ["s1"]);
    assert.equal(registry.headers.get("s1").cwd, workspacePath);
    assert.equal(existsSync(journalPath(api.paths)), false);
  } finally {
    await box.cleanup();
  }
});

test("finishing an interrupted move releases the old owner before attaching", async () => {
  const box = await sandbox();
  try {
    const workspacePath = join(box.root, "target");
    await mkdir(workspacePath, { recursive: true });
    const registry = ownershipRegistry([
      { id: "w-source", title: "source", path: join(box.root, "source"), sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: workspacePath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    api.paths = dataPaths(join(box.root, "data"));
    await mkdir(api.paths.dataDir, { recursive: true });

    const project = projectKey(workspacePath);
    const { dir } = await writeSession(box.home, project, "s1", { cwd: workspacePath });
    await recordMove(api.paths, {
      sessionId: "s1",
      from: join(box.home, "sessions", "elsewhere"),
      to: dir,
      logName: LOG,
      workspaceId: "w-target",
      header: { id: "s1", cwd: workspacePath },
      startedAt: Date.now(),
    });

    const result = await reconcileMoves(api);

    assert.deepEqual(result.finished, ["s1"]);
    assert.deepEqual(registry.find("w-source").record.sessionIds, [], "the old owner is released first");
    assert.deepEqual(registry.find("w-target").record.sessionIds, ["s1"]);
  } finally {
    await box.cleanup();
  }
});

test("a journal entry whose payload never left is dropped, not repaired", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([{ id: "w-target", title: "target", path: join(box.root, "t"), sessionIds: [] }]);
    const api = apiWith(box.home, registry);
    api.paths = dataPaths(join(box.root, "data"));
    await mkdir(api.paths.dataDir, { recursive: true });
    await recordMove(api.paths, {
      sessionId: "s1",
      from: join(box.home, "sessions", "proj", "s1"),
      to: join(box.home, "sessions", "other", "s1"),
      logName: LOG,
      workspaceId: "w-target",
      header: { id: "s1", cwd: "C:\\work\\source" },
      startedAt: Date.now(),
    });

    const result = await reconcileMoves(api);
    assert.deepEqual(result.finished, []);
    assert.deepEqual(result.dropped, ["s1"]);
    assert.deepEqual(registry.entities[0].record.sessionIds, []);
    assert.equal(existsSync(journalPath(api.paths)), false);
  } finally {
    await box.cleanup();
  }
});

test("copying writes a second session with a fresh id and the same events", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const { log } = await writeSession(box.home, "proj", "s1");

    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    const copy = result.results[0];
    assert.equal(copy.copied, true);
    assert.notEqual(copy.sessionId, "s1");

    const original = await readArtifact(log);
    assert.equal(original.header.id, "s1", "the source session is untouched");
    assert.equal(original.header.cwd, "C:\\work\\source");

    const duplicated = await readArtifact(copy.artifactTo);
    assert.equal(duplicated.header.id, copy.sessionId);
    assert.equal(duplicated.header.cwd, targetPath);
    // The copy is named, so the two rows can be told apart in the list without
    // opening either: the source's history verbatim, then one session/title.
    assert.deepEqual(
      duplicated.events.slice(0, original.events.length),
      original.events,
      "the source's event stream is copied verbatim",
    );
    assert.equal(duplicated.events.length, original.events.length + 1, "plus a single title event");
    const titled = duplicated.events.at(-1);
    assert.equal(titled.type, "session/title");
    assert.equal(titled.seq, original.events.at(-1).seq + 1, "the title continues the sequence");
    // This stub has no snapshot, so there is no source title to build on and the
    // fallback name is used; with a real snapshot it becomes the title plus a copy suffix.
    assert.equal(titled.data.title, "副本", "the copy gets a name of its own");
    assert.deepEqual(registry.find("w-target").record.sessionIds, [copy.sessionId]);
    assert.deepEqual(registry.find("w-source").record.sessionIds, ["s1"]);
  } finally {
    await box.cleanup();
  }
});

  // A copied log carries the source's delivery markers verbatim, and each names the
  // session it was accepted in. DSH v4 treats a current-generation marker naming
  // another session as fatal, so a straight copy produced a session that never opened.
test("a copy's delivery markers are retargeted to the copy", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", path: "C:\\work\\source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", path: targetPath, sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const marker = (sessionId) => ({
      type: "session-log-deepseek/delivery-accepted",
      time: 3,
      data: { sessionId, sessionFormatVersion: 4, throughSeq: 0 },
    });
    const { log } = await writeSession(box.home, "proj", "s1", {
      events: [
        { seq: 0, type: "turn/start", time: 1, data: { turn: 1 } },
        { seq: 1, ...marker("s1") },
      ],
    });

    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    const copy = result.results[0];
    assert.equal(copy.copied, true);

    const duplicated = await readArtifact(copy.artifactTo);
    const copied = duplicated.events.find((event) => event.type === "session-log-deepseek/delivery-accepted");
    assert.equal(copied.data.sessionId, copy.sessionId, "the copy's marker names the copy");
    assert.equal(copied.seq, 1, "the marker keeps its place in the sequence");
    assert.equal(copied.data.sessionFormatVersion, 4, "the rest of the marker is untouched");
    assert.equal(copied.data.throughSeq, 0);

    const original = await readArtifact(log);
    const source = original.events.find((event) => event.type === "session-log-deepseek/delivery-accepted");
    assert.equal(source.data.sessionId, "s1", "the source session still owns its own marker");
  } finally {
    await box.cleanup();
  }
});

test("retargeting leaves inherited markers, unrelated lines and the trailing newline alone", () => {
  const marker = (seq, sessionId) =>
    JSON.stringify({
      type: "session-log-deepseek/delivery-accepted",
      seq,
      time: seq,
      data: { sessionId, sessionFormatVersion: 4, throughSeq: seq - 1 },
    });
  const lines = [
    JSON.stringify({ seq: 0, type: "turn/start", time: 1, data: { turn: 1 } }),
    marker(1, "parent-1"),
    marker(2, "s1"),
    "{not a whole line",
    "",
  ];
  const rewritten = retargetDeliveryMarkers(lines.join("\n"), "copy-1", 2).split("\n");
  assert.equal(rewritten[0], lines[0], "a line without a marker is returned byte for byte");
  assert.equal(JSON.parse(rewritten[1]).data.sessionId, "parent-1", "an inherited marker keeps its own session");
  assert.equal(JSON.parse(rewritten[2]).data.sessionId, "copy-1", "this generation's marker follows the copy");
  assert.equal(JSON.parse(rewritten[2]).data.throughSeq, 1, "only the id changes");
  assert.equal(rewritten[3], lines[3], "a half-written line is left as it is");
  assert.equal(rewritten[4], "", "the trailing newline survives");

  const plain = lines[0] + "\n";
  assert.equal(retargetDeliveryMarkers(plain, "copy-1", 0), plain, "a log with no marker comes back unchanged");
});
