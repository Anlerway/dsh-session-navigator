/**
 * Tests for the trash.
 *
 *   node --test test/trash.test.mjs
 *
 * Deleting a session is a real directory move, so the properties worth testing
 * are filesystem properties: the payload really left DSH's sessions tree, it
 * really came back to the right project directory, and an interrupted move
 * leaves something reconcilable rather than a lost conversation.
 *
 * The fake api is deliberately thin — a home, a data directory and a stubbed
 * reader — because everything interesting happens in the filesystem.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";

import {
  emptyTrash,
  purgeSessions,
  reconcileTrash,
  restoreSessions,
  trashSessions,
} from "../src/host/trash.js";
import { ensureDataDir, dataPaths } from "../src/paths.js";
import { trashTargetDir } from "../src/domain/trash.js";
import { openDocuments } from "../src/store/documents.js";
import { createShortcut } from "../src/domain/shortcuts.js";
import { FIXED_NODES } from "../src/constants.js";

/** A deterministic id source, so a test can name the row it is looking for. */
function idFactory(seed) {
  let n = 0;
  return () => `${seed}${++n}`;
}

const LOG = "session.v4.jsonl.zstd";

/**
 * Write a session log whose first frame is a valid header.
 *
 * @param {string} home
 * @param {string} project
 * @param {string} sessionId
 * @param {{ cwd?: string, workspaceId?: string }} [extra]
 * @returns {Promise<string>} the session directory
 */
async function writeSession(home, project, sessionId, extra = {}) {
  const dir = join(home, "sessions", project, sessionId);
  await mkdir(dir, { recursive: true });
  const header = {
    type: "session",
    version: 4,
    id: sessionId,
    createdAt: 1_700_000_000_000,
    cwd: extra.cwd ?? "C:\\work",
  };
  await writeFile(join(dir, LOG), zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n")));
  return dir;
}

/**
 * @param {{ home: string, dataDir: string, sessions?: object[], registry?: any }} input
 */
function fakeApi({ home, dataDir, sessions = [], registry = null }) {
  ensureDataDir(dataDir);
  const paths = dataPaths(dataDir);
  return {
    dshHome: () => home,
    paths,
    // A host with no registry (the default here) is the shape every other test
    // in this file was written against; the registry tests pass one in.
    ctx: registry ? { workspaceRegistry: registry } : undefined,
    documents: openDocuments(paths),
    invalidated: 0,
    reader: {
      async snapshot() {
        return { view: { sessions } };
      },
      invalidate() {
        this.invalidated += 1;
      },
    },
  };
}

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "se-trash-"));
  return {
    root,
    home: join(root, "home"),
    dataDir: join(root, "data"),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("trashing moves the session directory into the bin", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1", workspaceTitle: "proj" }],
    });
    const dir = await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.equal(existsSync(dir), false, "payload must leave the sessions tree");

    const index = await api.documents.trash.read();
    const entry = index.entries.s1;
    assert.equal(entry.title, "first", "the title is snapshotted");
    assert.equal(entry.workspaceId, "w1");
    assert.equal(entry.originalLogPath, join(dir, LOG));
    assert.equal(entry.pending, undefined, "a finished move is not pending");
    assert.equal(existsSync(join(box.dataDir, "trash", entry.trashId, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("trashing drops DSH's projection-cache row for that session only", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [
        { id: "s1", title: "first", workspaceId: "w1", workspaceTitle: "proj" },
        { id: "s2", title: "second", workspaceId: "w1", workspaceTitle: "proj" },
      ],
    });
    // DSH keeps one folded-projection row per stored session. A row left behind
    // outlives the session it describes and is what makes a re-created id look
    // like a broken session until the next restart.
    const cacheDir = join(box.home, "storages", "session_projcache", "sessions");
    await mkdir(cacheDir, { recursive: true });
    for (const id of ["s1", "s2"]) {
      await writeFile(join(cacheDir, `${id}.json`), JSON.stringify({ version: 7, record: { rows: {} } }));
    }
    await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.equal(existsSync(join(cacheDir, "s1.json")), false, "the deleted session's row goes with it");
    assert.equal(existsSync(join(cacheDir, "s2.json")), true, "a sibling keeps its row");
  } finally {
    await box.cleanup();
  }
});

/** The file name the delete stashes a projection row under inside the payload. */
const ROW_COPY = "session.navigator.projcache.json";

/**
 * Write the row DSH folds for a session — the only place its *title* lives
 * between restarts (the row panel renders a session name from).
 *
 * @param {string} home
 * @param {string} id
 * @param {string} title
 */
async function writeProjcacheRow(home, id, title) {
  const dir = join(home, "storages", "session_projcache", "sessions");
  await mkdir(dir, { recursive: true });
  const row = { version: 7, record: { rows: { title: { val: title, at: 1_700_000_000_000 } } } };
  await writeFile(join(dir, id + ".json"), JSON.stringify(row));
  return row;
}

test("trashing keeps the session projection row beside the payload", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const row = await writeProjcacheRow(box.home, "s1", "first");
    const cacheDir = join(box.home, "storages", "session_projcache", "sessions");
    await writeSession(box.home, "proj", "s1");

    await trashSessions(api, ["s1"]);
    const entry = (await api.documents.trash.read()).entries.s1;
    const payload = trashTargetDir(api.paths, entry.trashId);
    // The live row must go — a row outliving its session is the 无效 ghost — but
    // it is also the session name, so the copy has to be in the bin with it.
    assert.equal(existsSync(join(cacheDir, "s1.json")), false);
    assert.equal(await readFile(join(payload, ROW_COPY), "utf8"), JSON.stringify(row));
  } finally {
    await box.cleanup();
  }
});

test("restoring puts the session name back, not just its bytes", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const row = await writeProjcacheRow(box.home, "s1", "first");
    const dir = await writeSession(box.home, "proj", "s1");

    await trashSessions(api, ["s1"]);
    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, ["s1"]);

    const cacheDir = join(box.home, "storages", "session_projcache", "sessions");
    const restored = JSON.parse(await readFile(join(cacheDir, "s1.json"), "utf8"));
    assert.deepEqual(restored, row, "the folded title the panel showed comes back");
    assert.deepEqual(await readdir(dir), [LOG], "the copy does not stay in the session directory");
  } finally {
    await box.cleanup();
  }
});

test("a row DSH folded while the session sat in the bin wins over the copy", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    await writeProjcacheRow(box.home, "s1", "first");
    const dir = await writeSession(box.home, "proj", "s1");

    await trashSessions(api, ["s1"]);
    // A host that folds the session again for any reason writes a fresher row
    // than the copy we kept; that one is the truth about the session.
    const fresh = await writeProjcacheRow(box.home, "s1", "rebuilt");

    await restoreSessions(api, ["s1"]);
    const cacheDir = join(box.home, "storages", "session_projcache", "sessions");
    assert.deepEqual(JSON.parse(await readFile(join(cacheDir, "s1.json"), "utf8")), fresh);
    assert.deepEqual(await readdir(dir), [LOG]);
  } finally {
    await box.cleanup();
  }
});

test("an entry trashed without a kept row still restores", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const dir = await writeSession(box.home, "proj", "s1");

    // An entry from a version that moved the payload but kept no row: the
    // restore must not care, and the name returns when DSH opens the session.
    await trashSessions(api, ["s1"]);
    const entry = (await api.documents.trash.read()).entries.s1;
    await rm(join(trashTargetDir(api.paths, entry.trashId), ROW_COPY), { force: true });

    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, ["s1"]);
    assert.equal(existsSync(join(dir, LOG)), true);
    assert.deepEqual(await readdir(dir), [LOG]);
    assert.equal(
      existsSync(join(box.home, "storages", "session_projcache", "sessions", "s1.json")),
      false,
    );
  } finally {
    await box.cleanup();
  }
});

test("trashing skips unknown ids instead of failing the batch", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir });
    await writeSession(box.home, "proj", "s1");
    const result = await trashSessions(api, ["s1", "nope"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.deepEqual(result.skipped, ["nope"]);
  } finally {
    await box.cleanup();
  }
});

/**
 * The host's grip on a live session, faked down to the four calls the delete
 * makes: cancel, dispose, the agent-registry delete, flush and detach. A real
 * session that is left attached either blocks the directory move or re-creates
 * its log at the old path, and the second shape is the row the user then finds
 * under 未分组.
 *
 * @param {{ stubborn?: boolean, calls?: string[] }} [options]
 */
function liveHost({ stubborn = false, calls = [] } = {}) {
  const agent = {
    id: "s1",
    status: "running",
    async cancel(reason) {
      calls.push("cancel:" + JSON.stringify(reason));
      if (!stubborn) agent.status = "idle";
      else throw new Error("wedged in a tool call");
    },
    async whenIdle() {
      calls.push("whenIdle");
      if (stubborn) throw new Error("never became idle");
    },
  };
  // A trap: the teardown must not dispose the fiber. Disposing the agent loop's
  // Cordis scope is what makes the *next* createSession fail with
  // `cannot create effect on inactive context`, so any call here is a bug.
  if (!stubborn) {
    agent.scope = { async dispose() { calls.push("dispose"); } };
  }
  const handle = { id: "s1", access: "write", close() { calls.push("close-writer"); } };
  return {
    agents: {
      get: (id) => (id === "s1" ? agent : null),
      store: { delete: (id) => calls.push("agents.delete:" + id) },
    },
    sessionPersistence: {
      tracker: { writers: new Map([["s1", handle]]), openHandles: new Set([handle]) },
      coordinator: { retirements: new Map(), states: new Map() },
    },
    sessions: {
      get: (id) => ({ id }),
      async flush(session) {
        calls.push("flush:" + (session?.id ?? "?"));
      },
      store: {
        get: (id) => ({
          detach() {
            calls.push("detach:" + id);
          },
        }),
      },
    },
  };
}

test("a session the host still holds is stopped and then trashed", async () => {
  const box = await sandbox();
  try {
    const calls = [];
    const host = liveHost({ calls });
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "live", running: true }],
    });
    api.ctx = {
      get: (name) => host[name],
      emit: (...args) => calls.push(`emit:${args.join(":")}`),
    };
    const dir = await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"], "the live session goes once it is stopped");
    assert.deepEqual(result.errors, []);
    assert.equal(existsSync(dir), false, "its payload left the sessions tree");
    assert.deepEqual(calls, [
      'cancel:{"kind":"disposed"}',
      "whenIdle",
      "agents.delete:s1",
      "flush:s1",
      "close-writer",
      "detach:s1",
    ], "stop, drop the registry row, flush, close the writer, detach — before the move");
    assert.equal(calls.includes("dispose"), false, "the loop fiber is never disposed");
    // A live session emits `session/disposed` when it is detached, and DSH relays
    // that to the clients itself. Emitting again would be a duplicate "removed".
    assert.equal(calls.some((call) => call.startsWith("emit:")), false, "no manual announce for a live session");
  } finally {
    await box.cleanup();
  }
});

test("a session whose agent will not stop is refused without cancelling the batch", async () => {
  const box = await sandbox();
  try {
    const host = liveHost({ stubborn: true });
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [
        { id: "s1", title: "live", running: true },
        { id: "s2", title: "idle" },
      ],
    });
    api.ctx = { get: (name) => host[name] };
    const live = await writeSession(box.home, "proj", "s1");
    const idle = await writeSession(box.home, "proj", "s2");

    const result = await trashSessions(api, ["s1", "s2"]);
    assert.deepEqual(result.trashed, ["s2"], "the idle session still goes");
    assert.deepEqual(result.skipped, ["s1"]);
    assert.deepEqual(
      result.errors.map((error) => [error.sessionId, error.code]),
      [["s1", "session-active"]],
      "the refusal is reported per id instead of throwing away the batch",
    );
    assert.equal(existsSync(live), true, "the running session keeps its log");
    assert.equal(existsSync(idle), false);
    const index = await api.documents.trash.read();
    assert.deepEqual(Object.keys(index.entries), ["s2"], "a refusal leaves no entry behind");
  } finally {
    await box.cleanup();
  }
});

/**
 * A session DSH has never opened in this run: no agent, no session instance,
 * only the persisted log. Deleting it moves bytes and nothing else — which is
 * exactly why the clients have to be told. DSH relays `api-session/removed` from
 * `session/disposed`, and a cold session has no instance to dispose, so the
 * sidebar keeps the row until the next full reload and opening it resolves to
 * nothing (the "无效" tab users report).
 */
test("deleting a session the host never opened announces the removal", async () => {
  const box = await sandbox();
  try {
    const calls = [];
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "cold" }],
    });
    api.ctx = {
      get: () => undefined,
      emit: (...args) => calls.push(`emit:${args.join(":")}`),
    };
    const dir = await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.deepEqual(result.errors, []);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(
      calls,
      ["emit:api-session/removed:s1"],
      "the only host-facing effect is the removal event DSH cannot emit itself",
    );
  } finally {
    await box.cleanup();
  }
});

test("a log the host writes back at the old path after the detach is swept", async () => {
  const box = await sandbox();
  try {
    const calls = [];
    const host = liveHost({ calls });
    const dir = await writeSession(box.home, "proj", "s1");
    host.sessions.store.get = (id) => ({
      detach() {
        calls.push("detach:" + id);
        // A second window still holds the tab: the write-behind lands after the
        // move, at the path that just left. Left alone, this is the row that
        // shows up under 未分组 after a delete.
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, LOG), "{}\n");
      },
    });
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "live", running: true }],
    });
    api.ctx = { get: (name) => host[name] };

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.deepEqual(result.errors, []);
    assert.equal(calls.includes("detach:s1"), true);
    assert.equal(existsSync(dir), false, "the ghost directory must not survive the delete");
    const entry = (await api.documents.trash.read()).entries.s1;
    assert.equal(existsSync(join(box.dataDir, "trash", entry.trashId, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("a stale running flag with no live agent does not block the delete", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "was running", running: true }],
    });
    // The reader keeps the last flag it saw; the agent registry is what says
    // whether anything is still holding the session open.
    api.ctx = { get: (name) => (name === "agents" ? { get: () => null } : undefined) };
    const dir = await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    assert.equal(existsSync(dir), false);
  } finally {
    await box.cleanup();
  }
});

test("two windows trashing the same session leave one entry and one payload", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "once" }],
    });
    const dir = await writeSession(box.home, "proj", "s1");

    const [first, second] = await Promise.all([trashSessions(api, ["s1"]), trashSessions(api, ["s1"])]);
    const winners = [first, second].filter((result) => result.trashed.length === 1);
    assert.equal(winners.length, 1, "exactly one of the two moves the payload");
    const loser = [first, second].find((result) => result.trashed.length === 0);
    assert.deepEqual(loser.skipped, ["s1"], "the loser reports the id as skipped, not as an error");

    const index = await api.documents.trash.read();
    const entry = index.entries.s1;
    assert.ok(entry, "the entry the winner wrote survives the loser's compensation");
    assert.equal(existsSync(join(box.dataDir, "trash", entry.trashId, LOG)), true, "the payload is reachable");
    assert.equal(existsSync(dir), false);
  } finally {
    await box.cleanup();
  }
});

test("restore puts the session back where it came from", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const dir = await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);

    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, ["s1"]);
    assert.equal(existsSync(join(dir, LOG)), true);
    const index = await api.documents.trash.read();
    assert.deepEqual(Object.keys(index.entries), []);
  } finally {
    await box.cleanup();
  }
});

test("restore falls back to a project directory of the same workspace", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const original = await writeSession(box.home, "gone", "s1");
    await trashSessions(api, ["s1"]);

    // The recorded project directory disappears while the session sits in the
    // bin, but another workspace project still exists.
    await rm(dirname(original), { recursive: true, force: true });
    const survivor = await writeSession(box.home, "alive", "s2");

    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, ["s1"]);
    const landed = join(dirname(survivor), "s1", LOG);
    assert.equal(existsSync(landed), true);
  } finally {
    await box.cleanup();
  }
});

test("restore recreates the recorded directory when nothing is left", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    const original = await writeSession(box.home, "gone", "s1");
    await trashSessions(api, ["s1"]);
    await rm(join(box.home, "sessions"), { recursive: true, force: true });

    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, ["s1"]);
    assert.equal(existsSync(join(original, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("restore refuses to overwrite a directory that reappeared", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    const dir = await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    await mkdir(dir, { recursive: true });

    // Refused per entry, not by throwing the whole batch: the payload stays in
    // the bin and the caller is told why.
    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.equal(result.errors[0].code, "target-exists");
    const index = await api.documents.trash.read();
    assert.equal(index.entries.s1.pending, undefined, "the entry survives a refusal");
  } finally {
    await box.cleanup();
  }
});

test("restore drops a stale entry whose payload is gone", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const index = await api.documents.trash.read();
    await rm(join(box.dataDir, "trash", index.entries.s1.trashId), { recursive: true, force: true });

    const result = await restoreSessions(api, ["s1"]);
    assert.deepEqual(result.restored, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.deepEqual(Object.keys((await api.documents.trash.read()).entries), []);
  } finally {
    await box.cleanup();
  }
});

test("purge deletes the payload and the entry", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const index = await api.documents.trash.read();
    const payload = join(box.dataDir, "trash", index.entries.s1.trashId);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, ["s1"]);
    assert.equal(existsSync(payload), false);
    assert.deepEqual(Object.keys((await api.documents.trash.read()).entries), []);
  } finally {
    await box.cleanup();
  }
});

/**
 * The one way a shortcut may disappear: its target does.
 *
 * A reference is not the user's to delete — the row is a second sighting of
 * something that lives elsewhere — so removing the payload has to take every
 * pointing row with it. Trashing is *not* that moment: a binned session can
 * still come back, and a reference that vanishes on 删除 but returns on 还原
 * would be worse than one that never moved.
 */
test("purging a session prunes the references that pointed at it", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }, { id: "s2" }] });
    await writeSession(box.home, "proj", "s1");
    await writeSession(box.home, "proj", "s2");
    await api.documents.tree.mutate((draft) => {
      createShortcut(draft, { kind: "session", targetId: "s1", parent: FIXED_NODES.favorites }, idFactory("a"));
      createShortcut(draft, { kind: "session", targetId: "s2", parent: FIXED_NODES.todos }, idFactory("b"));
    });

    await trashSessions(api, ["s1"]);
    assert.equal(
      Object.keys((await api.documents.tree.read()).shortcuts ?? {}).length,
      2,
      "trashing keeps both references: the session is recoverable",
    );

    await purgeSessions(api, ["s1"]);
    const kept = Object.values((await api.documents.tree.read()).shortcuts ?? {});
    assert.equal(kept.length, 1, "only the reference to the purged session is gone");
    assert.equal(kept[0].targetId, "s2", "the surviving reference still points at s2");
  } finally {
    await box.cleanup();
  }
});

test("emptyTrash purges every entry", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1" }, { id: "s2" }],
    });
    await writeSession(box.home, "proj", "s1");
    await writeSession(box.home, "proj", "s2");
    await trashSessions(api, ["s1", "s2"]);

    const result = await emptyTrash(api);
    assert.equal(result.purged.length, 2);
    assert.deepEqual(Object.keys((await api.documents.trash.read()).entries), []);
    assert.deepEqual(await readdir(join(box.dataDir, "trash")), ["index.v1.json"]);
  } finally {
    await box.cleanup();
  }
});

test("reconcile promotes a pending entry whose payload arrived", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const index = await api.documents.trash.read();
    const trashId = index.entries.s1.trashId;
    await api.documents.trash.mutate((draft) => {
      draft.entries.s1.pending = true;
    });

    const result = await reconcileTrash(api);
    assert.deepEqual(result.promoted, ["s1"]);
    assert.deepEqual(result.dropped, []);
    assert.equal((await api.documents.trash.read()).entries.s1.pending, undefined);
    assert.equal(existsSync(join(box.dataDir, "trash", trashId, LOG)), true);
  } finally {
    await box.cleanup();
  }
});

test("reconcile drops a pending entry whose payload never moved", async () => {
  const box = await sandbox();
  try {
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, sessions: [{ id: "s1" }] });
    const dir = await writeSession(box.home, "proj", "s1");
    await api.documents.trash.mutate((draft) => {
      draft.entries.s1 = {
        sessionId: "s1",
        trashId: "t-crashed-1",
        title: "first",
        originalLogPath: join(dir, LOG),
        deletedAt: 1,
        pending: true,
      };
    });

    const result = await reconcileTrash(api);
    assert.deepEqual(result.dropped, ["s1"]);
    assert.deepEqual(Object.keys((await api.documents.trash.read()).entries), []);
  } finally {
    await box.cleanup();
  }
});

test("a payload directory name cannot escape the trash directory", () => {
  const paths = { trashDir: join(tmpdir(), "se-trash-root", "trash") };
  // The id is read back from plain JSON on disk, so a hand edit must not be able
  // to aim `rm -rf` at anything but a payload directly under `trash/`.
  for (const bad of ["../../Documents", "..", "t-abc/../../x", "", "t-ABC-1", "t-abc-1/../../.."]) {
    assert.throws(() => trashTargetDir(paths, bad), (error) => error.code === "trash-not-found", bad);
  }
  assert.equal(trashTargetDir(paths, "t-lz9x1a-abc123"), join(paths.trashDir, "t-lz9x1a-abc123"));
});


/**
 * A stand-in for DSH's workspace registry.
 *
 * The real service keeps one `sessionIds` array per workspace and serialises
 * every write through `enqueueOperation`; a session belongs to a workspace
 * exactly when its id is in that array, and nowhere else. `state.refuse` models
 * a registry that answers with an error instead of writing — a read-only host, or
 * a workspace whose own record is locked by another window.
 *
 * @param {{ id: string, path?: string, sessionIds?: string[] }[]} workspaces
 * @param {{ refuse?: boolean }} [options]
 */
function fakeRegistry(workspaces, { refuse = false } = {}) {
  const state = { refuse };
  const entities = workspaces.map((workspace) => ({
    id: workspace.id,
    path: workspace.path ?? "C:/work",
    record: { sessionIds: [...(workspace.sessionIds ?? [])] },
    async detachSession(sessionId) {
      if (state.refuse) throw new Error("the registry refused the write");
      this.record.sessionIds = this.record.sessionIds.filter((id) => id !== sessionId);
    },
    async attachSession(sessionId) {
      if (state.refuse) throw new Error("the registry refused the write");
      if (!this.record.sessionIds.includes(sessionId)) this.record.sessionIds.push(sessionId);
    },
  }));
  return {
    state,
    entities,
    writes: 0,
    list: () => entities,
    async enqueueOperation(operation) {
      this.writes += 1;
      return operation();
    },
  };
}

test("trashing also drops the session from DSH's workspace list", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([{ id: "w1", sessionIds: ["s1", "s2"] }]);
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      registry,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, ["s1"]);
    // This is the bug the registry call exists for: the panel reads the disk, so
    // it forgot the row the moment the directory moved, while DSH kept drawing
    // it from `sessionIds` — and kept a tab alive for a session that was gone.
    assert.deepEqual(registry.entities[0].record.sessionIds, ["s2"]);
    assert.equal(registry.writes, 1, "the write goes through the registry's own chain");
  } finally {
    await box.cleanup();
  }
});

test("a registry that refuses the detach undoes the whole delete", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([{ id: "w1", sessionIds: ["s1"] }], { refuse: true });
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      registry,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    const dir = await writeSession(box.home, "proj", "s1");

    const result = await trashSessions(api, ["s1"]);
    assert.deepEqual(result.trashed, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.equal(result.errors[0].code, "registry-detach-failed");
    assert.equal(existsSync(dir), true, "the payload is back where it started");
    const index = await api.documents.trash.read();
    assert.deepEqual(Object.keys(index.entries ?? {}), [], "no entry survives a rolled-back delete");
  } finally {
    await box.cleanup();
  }
});

test("restoring puts the session back into its workspace", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([{ id: "w1", sessionIds: ["s1"] }]);
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      registry,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    assert.deepEqual(registry.entities[0].record.sessionIds, []);

    const restored = await restoreSessions(api, ["s1"]);
    assert.deepEqual(restored.restored, ["s1"]);
    assert.deepEqual(registry.entities[0].record.sessionIds, ["s1"]);
  } finally {
    await box.cleanup();
  }
});

test("a registry that refuses the attach does not turn a restore into a failure", async () => {
  const box = await sandbox();
  try {
    const registry = fakeRegistry([{ id: "w1", sessionIds: ["s1"] }]);
    const api = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      registry,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    registry.state.refuse = true;

    const restored = await restoreSessions(api, ["s1"]);
    assert.deepEqual(restored.restored, ["s1"], "the bytes are back, which is what a restore promises");
    assert.deepEqual(restored.errors, []);
    assert.deepEqual(registry.entities[0].record.sessionIds, [], "and the panel still lists it from disk");
  } finally {
    await box.cleanup();
  }
});

test("a start clears the workspace list of entries the bin already holds", async () => {
  const box = await sandbox();
  try {
    // A delete made before the trash knew about the registry: the payload moved,
    // the id stayed accounted, so DSH kept drawing a row over an empty path.
    const before = fakeApi({
      home: box.home,
      dataDir: box.dataDir,
      sessions: [{ id: "s1", title: "first", workspaceId: "w1" }],
    });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(before, ["s1"]);

    const registry = fakeRegistry([{ id: "w1", sessionIds: ["s1"] }]);
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, sessions: [] });
    await reconcileTrash(api);

    assert.deepEqual(registry.entities[0].record.sessionIds, [], "the next start heals what an older build left");
    assert.equal(registry.writes, 1, "and writes nothing when there is nothing to heal");
  } finally {
    await box.cleanup();
  }
});
