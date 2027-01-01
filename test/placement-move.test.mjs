/**
 * POST /sessions/placement: `move: true` transfers public workspace membership when a
 * session is dropped outside its home. Membership changes do not relocate logs; a drop
 * within the same workspace and a drop on Ungrouped remain virtual placements.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";

import { projectKey, readArtifact } from "../src/sources/artifact.js";
import { ROUTES } from "../src/index.js";
import { canonicalRoot } from "./support/tmp-root.mjs";

const LOG = "session.v4.jsonl.zstd";
const placement = ROUTES["POST /sessions/placement"];

/** Write a session log with a real header frame and one event frame. */
async function writeSession(home, project, sessionId, extra = {}) {
  const dir = join(home, "sessions", project, sessionId);
  await mkdir(dir, { recursive: true });
  const header = {
    type: "session",
    version: 4,
    id: sessionId,
    createdAt: 1_700_000_000_000,
    cwd: extra.cwd ?? "C:\\work\\source",
  };
  const events = [
    { seq: 0, type: "turn/start", time: 1, data: { turn: 1 } },
    { seq: 1, type: "turn/end", time: 2, data: { turn: 1 } },
  ];
  const headerFrame = zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n"));
  const bodyFrame = zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n"));
  const log = join(dir, LOG);
  await writeFile(log, Buffer.concat([headerFrame, bodyFrame]));
  return { dir, log };
}

/** The two shapes the route asks the tree about: a folder inside a workspace, and the fixed containers around it. */
function fixtureTree({ folderParent }) {
  return {
    nodes: {
      "f-root": { id: "f-root", kind: "root", fixed: true, parent: null, name: "根目录" },
      "f-ungrouped": { id: "f-ungrouped", kind: "ungrouped", fixed: true, parent: "f-root", name: "未分组" },
      "w-ws-source": { id: "w-ws-source", kind: "workspace", fixed: false, workspaceId: "ws-source", parent: "f-root", name: "source" },
      "w-ws-target": { id: "w-ws-target", kind: "workspace", fixed: false, workspaceId: "ws-target", parent: "f-root", name: "target" },
      "d-group": { id: "d-group", kind: "folder", fixed: false, parent: folderParent, name: "分组" },
    },
    sessionPlacement: {},
  };
}

/** A registry with the methods the move path actually uses. */
function fakeRegistry(workspaces) {
  const entities = workspaces.map((record) => ({
    id: record.id,
    title: record.title,
    sessionIds: [...record.sessionIds],
    async attachSession(sessionId) {
      if (!this.sessionIds.includes(sessionId)) this.sessionIds.unshift(sessionId);
    },
    async detachSession(sessionId) {
      this.sessionIds = this.sessionIds.filter((id) => id !== sessionId);
    },
  }));
  return {
    entities,
    list: () => entities,
    find(id) {
      return entities.find((entity) => entity.id === id);
    },
  };
}

/** An api with exactly what the route touches: the snapshot it validates against, the tree document it writes, and the registry the move needs. */
function fakeApi({ home, registry, tree, sessions, running = [] }) {
  const state = { revision: 7, sessionPlacement: { ...(tree.sessionPlacement ?? {}) } };
  const treeDocument = {
    async mutate(fn, revision) {
      if (typeof revision === "number" && revision !== state.revision) {
        const error = new Error("the document changed while you were editing it");
        error.code = "revision-conflict";
        throw error;
      }
      const draft = { sessionPlacement: { ...state.sessionPlacement } };
      fn(draft);
      state.sessionPlacement = draft.sessionPlacement;
      state.revision += 1;
      return { revision: state.revision, sessionPlacement: state.sessionPlacement };
    },
  };
  return {
    state,
    ctx: {
      get(name) {
        if (name === "workspaceRegistry") return registry;
        return this[name];
      },
      sessions: { get: (id) => (running.includes(id) ? { id } : undefined) },
      // Membership moves are independent of live execution: agents and loaded
      // sessions stay present while the registry moves their ids.
      agents: { get: (id) => (running.includes(id) ? { id, status: "running" } : undefined) },
    },
    dshHome: () => home,
    documents: { tree: treeDocument },
    reader: { async snapshot() { return { sessions, tree }; }, invalidate() {} },
  };
}

/** Two workspaces on disk, one or two logs in the source one. */
async function scene(options = {}) {
  const ids = options.ids ?? ["s1"];
  const running = options.running ?? [];
  const folderParent = options.folderParent ?? "w-ws-target";
  const root = await canonicalRoot("se-placement-");
  const home = join(root, "home");
  await mkdir(join(home, "sessions"), { recursive: true });
  const sourcePath = join(root, "source");
  const targetPath = join(root, "target");
  await mkdir(sourcePath, { recursive: true });
  await mkdir(targetPath, { recursive: true });
  const registry = fakeRegistry([
    { id: "ws-source", title: "source", path: sourcePath, sessionIds: [...ids] },
    { id: "ws-target", title: "target", path: targetPath, sessionIds: [] },
  ]);
  /** @type {Record<string, string>} */
  const logs = {};
  for (const id of ids) {
    logs[id] = (await writeSession(home, projectKey(sourcePath), id, { cwd: sourcePath })).log;
  }
  const sessions = ids.map((id) => ({ id, workspaceId: "ws-source", title: id }));
  const tree = fixtureTree({ folderParent });
  const api = fakeApi({ home, registry, tree, sessions, running });
  return {
    root,
    home,
    sourcePath,
    targetPath,
    registry,
    logs,
    api,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/**
 * @param {string} home
 * @param {string} workspacePath
 * @param {string} sessionId
 */
function logIn(home, workspacePath, sessionId) {
  return join(home, "sessions", projectKey(workspacePath), sessionId, LOG);
}

test("a drop on a folder in another workspace is still refused without `move`", async () => {
  const { api, logs, cleanup, home, targetPath } = await scene();
  try {
    await assert.rejects(
      () => placement(api, { body: { ids: ["s1"], parent: "d-group" }, headers: {} }),
      (error) => error.code === "bad-request" && error.message === "这个文件夹只接受它所在工作区里的会话",
    );
    assert.ok(existsSync(logs.s1), "the payload stays where DSH put it");
    assert.ok(!existsSync(logIn(home, targetPath, "s1")), "nothing was copied into the other workspace");
    assert.equal(api.state.sessionPlacement.s1, undefined, "no placement is written for a refused drop");
    assert.equal(api.state.revision, 7, "a refused drop does not touch the tree document");
  } finally {
    await cleanup();
  }
});

test("`move: true` transfers public membership and then files the session inside the folder", async () => {
  const { api, logs, cleanup, home, targetPath, registry } = await scene();
  try {
    const before = await readArtifact(logs.s1);
    const result = await placement(api, { body: { ids: ["s1"], parent: "d-group", move: true }, headers: {} });
    assert.deepEqual(result.moved, ["s1"]);
    assert.deepEqual(result.failed, []);
    assert.equal(result.parent, "d-group");
    assert.equal(result.sessionPlacement.s1, "d-group");
    assert.deepEqual(registry.find("ws-source").sessionIds, []);
    assert.deepEqual(registry.find("ws-target").sessionIds, ["s1"]);
    assert.ok(existsSync(logs.s1), "a membership move does not relocate the source log");
    assert.ok(!existsSync(logIn(home, targetPath, "s1")), "the plugin writes no log into the target");
    assert.deepEqual(await readArtifact(logs.s1), before, "the payload is untouched");
  } finally {
    await cleanup();
  }
});

test("`move: true` transfers public membership when dropped on another workspace row", async () => {
  const { api, logs, cleanup, home, targetPath, registry } = await scene();
  try {
    const result = await placement(api, { body: { ids: ["s1"], parent: "w-ws-target", move: true }, headers: {} });
    assert.deepEqual(result.moved, ["s1"]);
    assert.deepEqual(result.failed, []);
    assert.equal(result.parent, "w-ws-target");
    assert.equal(result.sessionPlacement.s1, "w-ws-target");
    assert.deepEqual(registry.find("ws-source").sessionIds, []);
    assert.deepEqual(registry.find("ws-target").sessionIds, ["s1"]);
    assert.ok(existsSync(logs.s1), "the source payload remains in place");
    assert.ok(!existsSync(logIn(home, targetPath, "s1")), "no payload is copied or moved to the target");
  } finally {
    await cleanup();
  }
});

test("a drop on another workspace without `move` stays virtual and does not touch the payload", async () => {
  const { api, logs, cleanup, home, targetPath } = await scene();
  try {
    const result = await placement(api, { body: { ids: ["s1"], parent: "w-ws-target" }, headers: {} });
    assert.deepEqual(result.moved, []);
    assert.deepEqual(result.failed, []);
    assert.equal(result.sessionPlacement.s1, "w-ws-target");
    assert.ok(existsSync(logs.s1));
    assert.ok(!existsSync(logIn(home, targetPath, "s1")));
  } finally {
    await cleanup();
  }
});

test("a folder in the session's own workspace stays a virtual placement", async () => {
  const { api, logs, cleanup, home, targetPath } = await scene({ folderParent: "w-ws-source" });
  try {
    const result = await placement(api, { body: { ids: ["s1"], parent: "d-group", move: true }, headers: {} });
    assert.deepEqual(result.moved, [], "no move is needed when the workspace already matches");
    assert.deepEqual(result.failed, []);
    assert.equal(result.sessionPlacement.s1, "d-group");
    assert.ok(existsSync(logs.s1), "the payload is untouched");
    assert.ok(!existsSync(logIn(home, targetPath, "s1")));
    assert.equal(api.state.revision, 8, "the placement itself is a tree write");
  } finally {
    await cleanup();
  }
});

test("an open generating session can change membership without disturbing its live log", async () => {
  const { api, logs, cleanup, home, targetPath, registry } = await scene({ ids: ["s1", "s2"], running: ["s1"] });
  try {
    const result = await placement(api, { body: { ids: ["s1", "s2"], parent: "d-group", move: true }, headers: {} });
    assert.deepEqual(result.moved, ["s1", "s2"]);
    assert.deepEqual(result.failed, []);
    assert.equal(api.ctx.agents.get("s1").status, "running");
    assert.equal(result.sessionPlacement.s1, "d-group");
    assert.equal(result.sessionPlacement.s2, "d-group");
    assert.deepEqual(registry.find("ws-source").sessionIds, []);
    assert.deepEqual(registry.find("ws-target").sessionIds.sort(), ["s1", "s2"]);
    assert.ok(existsSync(logs.s1));
    assert.ok(existsSync(logs.s2));
    assert.ok(!existsSync(logIn(home, targetPath, "s1")));
    assert.ok(!existsSync(logIn(home, targetPath, "s2")));
  } finally {
    await cleanup();
  }
});

test("a target attach failure leaves the requested batch unfiled with its public home restored", async () => {
  const { api, logs, cleanup, registry } = await scene();
  try {
    const target = registry.find("ws-target");
    target.attachSession = async () => { throw Object.assign(new Error("registry refuses attach"), { code: "gateway/internal" }); };
    await assert.rejects(
      () => placement(api, { body: { ids: ["s1"], parent: "d-group", move: true }, headers: {} }),
      (error) => error.code === "gateway/internal",
    );
    assert.equal(api.state.revision, 7);
    assert.equal(api.state.sessionPlacement.s1, undefined);
    assert.deepEqual(registry.find("ws-source").sessionIds, ["s1"]);
    assert.ok(existsSync(logs.s1));
  } finally {
    await cleanup();
  }
});
