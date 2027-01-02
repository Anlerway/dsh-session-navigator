/**
 * Permanent deletion through DSH's own deleteSession: the bin is the backup, the staged copy is only a claim,
 * and no backup may be removed without a definite confirmation that the root is gone.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";

import { emptyTrash, purgeSessions, reconcileTrash, restoreSessions, trashSessions } from "../src/host/trash.js";
import { ensureDataDir, dataPaths } from "../src/paths.js";
import { openDocuments } from "../src/store/documents.js";
import { STAGING_MARKER_PREFIX } from "../src/fs-staging.js";

const LOG = "session.v4.jsonl.zstd";
const TOKEN = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER_TOKEN = "ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb";

async function writeSession(home, project, id, extra = {}) {
  const dir = join(home, "sessions", project, id);
  await mkdir(dir, { recursive: true });
  const header = { type: "session", version: 4, id, createdAt: 1700000000000, cwd: "C:\\work", ...extra };
  await writeFile(join(dir, LOG), zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n")));
  return dir;
}

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "se-official-"));
  return { root, home: join(root, "home"), dataDir: join(root, "data"), cleanup: () => rm(root, { recursive: true, force: true }) };
}

function fakeApi({ home, dataDir, sessions = [], registry, persistence }) {
  ensureDataDir(dataDir);
  const paths = dataPaths(dataDir);
  const services = { workspaceRegistry: registry, sessionPersistence: persistence };
  const api = {
    dshHome: () => home,
    paths,
    ctx: { get: (name) => services[name] },
    documents: openDocuments(paths),
    invalidated: 0,
  };
  api.reader = { async snapshot() { return { view: { sessions } }; }, invalidate() { api.invalidated += 1; } };
  return api;
}

/** DSH's fresh disk observation, with knobs for an unavailable or stale persistence service. */
function fsPersistence(home, projectOf, state) {
  return {
    capabilities: () => ({ delete: true }),
    async stat(id) {
      if (state.statError) throw new Error("persistence unavailable");
      if (state.stale) return undefined;
      const project = projectOf[id];
      if (!project) return undefined;
      return existsSync(join(home, "sessions", project, id)) ? { location: { kind: "jsonl" } } : undefined;
    },
  };
}

function makeRegistry(onDelete) {
  const registry = {
    calls: [],
    canDeleteSessions: true,
    list: () => [],
    async deleteSession(id) {
      registry.calls.push(id);
      return onDelete ? onDelete(id) : [id];
    },
  };
  return registry;
}

function markerOf(origin) {
  return join(dirname(origin), STAGING_MARKER_PREFIX + basename(origin));
}

function backupOf(box, entry) {
  return join(box.dataDir, "trash", entry.trashId);
}

async function entryOf(api, id) {
  return (await api.documents.trash.read()).entries[id];
}

async function setJournal(api, id, official) {
  await api.documents.trash.mutate((draft) => { draft.entries[id].official = official; });
}

async function plantStaging(box, entry, { target: plantTarget = true, token = TOKEN } = {}) {
  const origin = dirname(entry.originalLogPath);
  const marker = markerOf(origin);
  await mkdir(dirname(origin), { recursive: true });
  if (plantTarget) await cp(backupOf(box, entry), origin, { recursive: true });
  await writeFile(marker, JSON.stringify({ token, sessionId: entry.sessionId, trashId: entry.trashId, target: origin }));
  return { origin, marker };
}

test("a successful purge stages at the origin, calls DSH once, then removes the backup", async () => {
  const box = await sandbox();
  try {
    let seen;
    let backup;
    const registry = makeRegistry(async (id) => {
      const current = await entryOf(api, id);
      seen = {
        backup: existsSync(backup),
        journal: current?.official?.state,
        staged: existsSync(origin),
        marker: existsSync(markerOf(origin)),
      };
      await rm(origin, { recursive: true, force: true });
      return [id];
    });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence, sessions: [{ id: "s1", title: "first", workspaceId: "w1" }] });
    await writeSession(box.home, "proj", "s1");
    const trashed = await trashSessions(api, ["s1"]);
    assert.deepEqual(trashed.trashed, ["s1"]);
    const entry = await entryOf(api, "s1");
    backup = backupOf(box, entry);
    const origin = dirname(entry.originalLogPath);
    const marker = markerOf(origin);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, ["s1"]);
    assert.deepEqual(result.official, ["s1"]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.recordsError, "");
    assert.deepEqual(result.records, { annotations: [], summaries: [], placements: [], shortcuts: [] });
    assert.deepEqual(seen, { backup: true, journal: "deleting", staged: true, marker: true });
    assert.deepEqual(registry.calls, ["s1"]);
    assert.equal(existsSync(backup), false, "backup removed only after confirmation");
    assert.equal(existsSync(origin), false);
    assert.equal(existsSync(marker), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});

test("DSH refusal rolls back only our staged copy, keeps the backup and allows restore", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async () => { throw new Error("registry refused deletion"); });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    const origin = dirname(entry.originalLogPath);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, []);
    assert.deepEqual(result.official, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].code, "official-delete-failed");
    assert.match(result.errors[0].message, /DSH did not delete the session \(registry refused deletion\); trash backup kept/);
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), false, "our staged copy is rolled back");
    assert.equal(existsSync(markerOf(origin)), false);
    const after = await entryOf(api, "s1");
    assert.equal(after.official, undefined, "an ordinary bin entry again");

    assert.deepEqual((await restoreSessions(api, ["s1"])).restored, ["s1"]);
    assert.equal(existsSync(join(origin, LOG)), true);
    assert.equal(existsSync(backup), false);
  } finally {
    await box.cleanup();
  }
});

test("a receipt that does not name the root is not confirmation", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async () => ["some-other-session"]);
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    const origin = dirname(entry.originalLogPath);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.equal(result.errors[0].code, "official-delete-unconfirmed");
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), false);
    assert.equal(existsSync(markerOf(origin)), false);
    assert.equal((await entryOf(api, "s1")).official, undefined);
  } finally {
    await box.cleanup();
  }
});

test("a partial DSH deletion is never reported as success; reconcile verifies the absent root and finishes it", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async (id) => {
      await rm(origin, { recursive: true, force: true });
      throw new Error("connection reset after deletion");
    });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    const origin = dirname(entry.originalLogPath);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, []);
    assert.deepEqual(result.errors.map((e) => e.code), ["official-delete-failed"]);
    assert.match(result.errors[0].message, /retry or reconcile to verify the unconfirmed result/);
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), false);
    assert.equal(existsSync(markerOf(origin)), true, "marker and journal are left for verification");
    const after = await entryOf(api, "s1");
    assert.equal(after.official.state, "deleting");
    assert.match(after.official.token, /^[a-z0-9-]{8,80}$/i);
    assert.equal(after.official.token.length > 8, true);

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.promoted, []);
    assert.deepEqual(reconciled.dropped, []);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 1, kept: 0 });
    assert.equal(reconciled.recordsError, "");
    assert.equal(existsSync(backup), false);
    assert.equal(existsSync(markerOf(origin)), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
    assert.deepEqual(registry.calls, ["s1"], "reconcile confirms from disk, never deletes again");
  } finally {
    await box.cleanup();
  }
});

test("startup reconcile clears an unconfirmed staging copy, keeps the backup and restores later", async () => {
  const box = await sandbox();
  try {
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry: makeRegistry(), persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    await setJournal(api, "s1", { token: TOKEN, state: "staging" });
    const { origin, marker } = await plantStaging(box, entry);
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), true);

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 1, confirmed: 0, kept: 0 });
    assert.equal(reconciled.recordsError, "");
    const after = await entryOf(api, "s1");
    assert.equal(after.official, undefined);
    assert.equal(existsSync(backup), true, "the bin backup is untouched");
    assert.equal(existsSync(origin), false);
    assert.equal(existsSync(marker), false);

    assert.deepEqual((await restoreSessions(api, ["s1"])).restored, ["s1"]);
    assert.equal(existsSync(join(origin, LOG)), true);
    assert.equal(existsSync(backup), false);
  } finally {
    await box.cleanup();
  }
});

test("a root that persistence cannot see is still not confirmed while the staged directory remains", async () => {
  const box = await sandbox();
  try {
    const state = {};
    const persistence = fsPersistence(box.home, { s1: "proj" }, state);
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry: makeRegistry(), persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    await setJournal(api, "s1", { token: TOKEN, state: "deleting" });
    const { origin, marker } = await plantStaging(box, entry);
    state.stale = true;

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 0, kept: 1 });
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), true, "a possibly-live copy is never removed on a guess");
    assert.equal(existsSync(marker), true);
    assert.equal((await entryOf(api, "s1")).official.state, "deleting");
  } finally {
    await box.cleanup();
  }
});

test("a foreign staging marker is left alone with its copy, journal and backup", async () => {
  const box = await sandbox();
  try {
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry: makeRegistry(), persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    await setJournal(api, "s1", { token: TOKEN, state: "staging" });
    const { origin, marker } = await plantStaging(box, entry, { token: OTHER_TOKEN });

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 0, kept: 1 });
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), true);
    assert.equal(existsSync(marker), true);
    assert.equal(JSON.parse(await readFile(marker, "utf8")).token, OTHER_TOKEN);
    assert.equal((await entryOf(api, "s1")).official.token, TOKEN);
  } finally {
    await box.cleanup();
  }
});

test("restore refuses the whole batch while any member has an official journal and a stat error keeps it pending", async () => {
  const box = await sandbox();
  try {
    const state = {};
    const persistence = fsPersistence(box.home, { s1: "proj", s2: "proj" }, state);
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry: makeRegistry(), persistence });
    await writeSession(box.home, "proj", "s1");
    await writeSession(box.home, "proj", "s2");
    assert.deepEqual((await trashSessions(api, ["s1", "s2"])).trashed, ["s1", "s2"]);
    const e1 = await entryOf(api, "s1");
    const e2 = await entryOf(api, "s2");
    await setJournal(api, "s1", { token: TOKEN, state: "deleting" });

    const restored = await restoreSessions(api, ["s2", "s1"]);
    assert.deepEqual(restored.restored, []);
    assert.deepEqual(restored.skipped, ["s2", "s1"]);
    assert.equal(restored.errors.length, 1);
    assert.equal(restored.errors[0].sessionId, "s1");
    assert.equal(restored.errors[0].code, "official-delete-pending");
    for (const entry of [e1, e2]) assert.equal(existsSync(backupOf(box, entry)), true);
    assert.equal(existsSync(dirname(e1.originalLogPath)), false);
    assert.equal(existsSync(dirname(e2.originalLogPath)), false, "the unblocked member is not moved either");

    state.statError = true;
    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 0, kept: 1 });
    assert.equal(existsSync(backupOf(box, e1)), true);
    const after1 = await entryOf(api, "s1");
    assert.equal(after1.official.state, "deleting");
    assert.equal(after1.official.token, TOKEN);
    assert.ok(await entryOf(api, "s2"), "ordinary entries are not dropped by reconcile");
  } finally {
    await box.cleanup();
  }
});

test("purging a root and its bound child orders the root first and absorbs the child receipt", async () => {
  const box = await sandbox();
  try {
    const originRoot = join(box.home, "sessions", "proj", "root");
    const originChild = join(box.home, "sessions", "proj", "child");
    const registry = makeRegistry(async (id) => {
      if (id === "child") throw new Error("subagent cannot be a delete origin");
      await rm(originRoot, { recursive: true, force: true });
      await rm(originChild, { recursive: true, force: true });
      return ["root", "child"];
    });
    const persistence = fsPersistence(box.home, { root: "proj", child: "proj" }, {});
    const sessions = [
      { id: "root", title: "root", workspaceId: "w1" },
      { id: "child", title: "child", workspaceId: "w1", parentSession: "root", origin: "subagent" },
    ];
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence, sessions });
    await writeSession(box.home, "proj", "root");
    await writeSession(box.home, "proj", "child", { parentSession: "root", origin: "subagent" });
    assert.deepEqual((await trashSessions(api, ["root", "child"])).trashed, ["root", "child"]);
    const childEntry = await entryOf(api, "child");
    assert.equal(childEntry.parentSession, "root", "bound relationship travels with the trashed child");
    const rootEntry = await entryOf(api, "root");

    const result = await purgeSessions(api, ["child", "root"]);
    assert.deepEqual(registry.calls, ["root"], "the root absorbs the bound child; DSH is never asked to delete a subagent origin");
    assert.deepEqual(result.errors, []);
    assert.deepEqual([...result.purged].sort(), ["child", "root"]);
    assert.deepEqual([...result.official].sort(), ["child", "root"]);
    assert.equal(result.official.length, result.purged.length);
    assert.equal(existsSync(backupOf(box, rootEntry)), false);
    assert.equal(existsSync(backupOf(box, childEntry)), false);
    assert.equal(existsSync(originRoot), false);
    assert.equal(existsSync(originChild), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});

test("a bound child purged alone fails recoverably, then its root's cascade finalizes both backups", async () => {
  const box = await sandbox();
  try {
    const originRoot = join(box.home, "sessions", "proj", "root");
    const originChild = join(box.home, "sessions", "proj", "child");
    const registry = makeRegistry(async (id) => {
      if (id === "child") throw new Error("subagent cannot be a delete origin");
      await rm(originRoot, { recursive: true, force: true });
      await rm(originChild, { recursive: true, force: true });
      return ["root", "child"];
    });
    const persistence = fsPersistence(box.home, { root: "proj", child: "proj" }, {});
    const sessions = [
      { id: "root", title: "root", workspaceId: "w1" },
      { id: "child", title: "child", workspaceId: "w1", parentSession: "root", origin: "subagent" },
    ];
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence, sessions });
    await writeSession(box.home, "proj", "root", { origin: "user" });
    await writeSession(box.home, "proj", "child", { parentSession: "root", origin: "subagent" });
    await trashSessions(api, ["root", "child"]);
    const childEntry = await entryOf(api, "child");
    const rootEntry = await entryOf(api, "root");

    const refused = await purgeSessions(api, ["child"]);
    assert.deepEqual(registry.calls, ["child"]);
    assert.deepEqual(refused.purged, []);
    assert.deepEqual(refused.skipped, ["child"]);
    assert.equal(refused.errors[0].code, "official-delete-failed");
    assert.equal(existsSync(backupOf(box, childEntry)), true);
    assert.equal(existsSync(originChild), false, "staged child rolled back");
    assert.equal((await entryOf(api, "child")).official, undefined);

    const retried = await purgeSessions(api, ["root"]);
    assert.deepEqual(registry.calls, ["child", "root"]);
    assert.deepEqual(retried.errors, []);
    assert.deepEqual([...retried.purged].sort(), ["child", "root"]);
    assert.deepEqual([...retried.official].sort(), ["child", "root"]);
    assert.equal(existsSync(backupOf(box, childEntry)), false);
    assert.equal(existsSync(backupOf(box, rootEntry)), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});

test("concurrent purges of the same session call DSH once and the waiter sees an empty bin entry", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await rm(origin, { recursive: true, force: true });
      return [id];
    });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const origin = dirname(entry.originalLogPath);
    const backup = backupOf(box, entry);

    const [a, b] = await Promise.all([purgeSessions(api, ["s1"]), purgeSessions(api, ["s1"])]);
    assert.deepEqual(registry.calls, ["s1"]);
    assert.equal([a, b].filter((r) => r.purged.length === 1).length, 1);
    assert.equal([a, b].filter((r) => r.purged.length === 0 && r.skipped.includes("s1")).length, 1);
    assert.deepEqual([...a.errors, ...b.errors], []);
    assert.equal(existsSync(backup), false);
    assert.equal(existsSync(origin), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});

test("an emptied bin returns the full report including a failed entry", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async () => { throw new Error("still busy"); });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);

    const result = await emptyTrash(api);
    assert.deepEqual(result.purged, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.deepEqual(result.official, []);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].code, "official-delete-failed");
    assert.ok(await entryOf(api, "s1"), "the backup remains listed in the bin");
  } finally {
    await box.cleanup();
  }
});

test("a confirmed DSH deletion whose backup cleanup is blocked stays listed and keeps its journal", async () => {
  const box = await sandbox();
  try {
    let origin;
    const registry = makeRegistry(async (id) => {
      await rm(origin, { recursive: true, force: true });
      await writeFile(markerOf(origin), JSON.stringify({ token: OTHER_TOKEN, sessionId: id, trashId: "foreign", target: origin }));
      return [id];
    });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    origin = dirname(entry.originalLogPath);
    const backup = backupOf(box, entry);

    const result = await purgeSessions(api, ["s1"]);
    assert.deepEqual(result.purged, []);
    assert.deepEqual(result.official, []);
    assert.deepEqual(result.skipped, ["s1"]);
    assert.equal(result.errors[0].code, "official-staging-conflict");
    assert.equal(existsSync(backup), true, "confirmed, but its backup still could not be finalized");
    assert.equal(existsSync(markerOf(origin)), true, "foreign marker untouched");
    const after = await entryOf(api, "s1");
    assert.equal(after.official.state, "confirmed");
    assert.equal(after.official.token.length > 8, true);

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 0, kept: 1 });
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(markerOf(origin)), true);
    assert.ok(await entryOf(api, "s1"));
  } finally {
    await box.cleanup();
  }
});

test("a confirmed DSH receipt that cannot be journaled keeps its backup and a retry finishes without deleting again", async () => {
  const box = await sandbox();
  try {
    let armed = false;
    let failed = false;
    const registry = makeRegistry(async (id) => {
      armed = true;
      await rm(origin, { recursive: true, force: true });
      return [id];
    });
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    const origin = dirname(entry.originalLogPath);
    const trash = api.documents.trash;
    const realMutate = trash.mutate;
    trash.mutate = async (mutator, expectedRevision) => {
      if (armed && !failed) {
        const probe = structuredClone(await trash.read());
        const changed = mutator(probe);
        const document = changed && typeof changed === "object" ? changed : probe;
        if (document.entries?.s1?.official?.state === "confirmed") {
          failed = true;
          throw new Error("journal disk full");
        }
      }
      return realMutate(mutator, expectedRevision);
    };

    const first = await purgeSessions(api, ["s1"]);
    assert.equal(failed, true, "the fault hit the confirmed-receipt write after DSH succeeded");
    assert.deepEqual(first.purged, []);
    assert.deepEqual(first.official, []);
    assert.deepEqual(first.skipped, ["s1"]);
    assert.equal(first.errors[0].code, "official-delete-journal");
    assert.match(first.errors[0].message, /DSH deleted the session but confirmation could not be recorded \(journal disk full\); backup kept/);
    assert.equal(existsSync(backup), true);
    assert.equal(existsSync(origin), false);
    assert.equal((await entryOf(api, "s1")).official.state, "deleting", "the last durable journal is still recoverable");
    assert.deepEqual(registry.calls, ["s1"]);

    const retry = await purgeSessions(api, ["s1"]);
    assert.deepEqual(retry.purged, ["s1"]);
    assert.deepEqual(retry.official, ["s1"]);
    assert.deepEqual(retry.errors, []);
    assert.deepEqual(retry.skipped, []);
    assert.deepEqual(registry.calls, ["s1"], "confirmation comes from disk, never from repeating the delete");
    assert.equal(existsSync(backup), false);
    assert.equal(existsSync(markerOf(origin)), false);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});

test("reconcile finishes a durable confirmed receipt and removes its backup without another DSH call", async () => {
  const box = await sandbox();
  try {
    const persistence = fsPersistence(box.home, { s1: "proj" }, {});
    const registry = makeRegistry();
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s1");
    await trashSessions(api, ["s1"]);
    const entry = await entryOf(api, "s1");
    const backup = backupOf(box, entry);
    const { origin, marker } = await plantStaging(box, entry);
    await rm(origin, { recursive: true, force: true });
    await setJournal(api, "s1", { token: TOKEN, state: "confirmed", deleted: ["s1"] });

    const reconciled = await reconcileTrash(api);
    assert.deepEqual(reconciled.official, { cleared: 0, confirmed: 1, kept: 0 });
    assert.equal(reconciled.recordsError, "");
    assert.deepEqual(registry.calls, []);
    assert.equal(existsSync(backup), false);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(origin), false);
    assert.equal(await entryOf(api, "s1"), undefined);
  } finally {
    await box.cleanup();
  }
});

test("restore refuses a related bound session even when the requested parent or child itself has no journal", async () => {
  const box = await sandbox();
  try {
    const persistence = fsPersistence(box.home, { root: "proj", child1: "proj", child2: "proj" }, {});
    const api = fakeApi({
      home: box.home, dataDir: box.dataDir, registry: makeRegistry(), persistence,
      sessions: [
        { id: "root", title: "root", workspaceId: "w1" },
        { id: "child1", title: "child1", workspaceId: "w1", parentSession: "root", origin: "subagent" },
        { id: "child2", title: "child2", workspaceId: "w1", parentSession: "root", origin: "subagent" },
      ],
    });
    await writeSession(box.home, "proj", "root");
    await writeSession(box.home, "proj", "child1", { parentSession: "root", origin: "subagent" });
    await writeSession(box.home, "proj", "child2", { parentSession: "root", origin: "subagent" });
    await trashSessions(api, ["root", "child1", "child2"]);
    const entries = (await api.documents.trash.read()).entries;
    assert.equal(entries.child1.parentSession, "root");
    assert.equal(entries.child2.parentSession, "root");
    await setJournal(api, "child1", { token: TOKEN, state: "deleting" });

    const parentRequest = await restoreSessions(api, ["root"]);
    assert.deepEqual(parentRequest.restored, []);
    assert.deepEqual(parentRequest.skipped, ["root"]);
    assert.deepEqual(parentRequest.errors.map((e) => [e.sessionId, e.code]), [["child1", "official-delete-pending"]]);

    await setJournal(api, "child1", undefined);
    await setJournal(api, "root", { token: TOKEN, state: "deleting" });
    const childRequest = await restoreSessions(api, ["child1"]);
    assert.deepEqual(childRequest.restored, []);
    assert.deepEqual(childRequest.skipped, ["child1"]);
    assert.deepEqual(childRequest.errors.map((e) => [e.sessionId, e.code]), [["root", "official-delete-pending"]]);
    for (const entry of Object.values(entries)) {
      assert.equal(existsSync(backupOf(box, entry)), true);
      assert.equal(existsSync(dirname(entry.originalLogPath)), false);
    }
  } finally {
    await box.cleanup();
  }
});

test("an empty-trash request queued after a trash write covers that newly arrived session", async () => {
  const box = await sandbox();
  try {
    const registry = makeRegistry(async (id) => {
      const entry = await entryOf(api, id);
      await rm(dirname(entry.originalLogPath), { recursive: true, force: true });
      return [id];
    });
    const persistence = fsPersistence(box.home, { s2: "proj" }, {});
    const api = fakeApi({ home: box.home, dataDir: box.dataDir, registry, persistence });
    await writeSession(box.home, "proj", "s2");

    const trashing = trashSessions(api, ["s2"]);
    const emptying = emptyTrash(api);
    const [trashed, emptied] = await Promise.all([trashing, emptying]);
    assert.deepEqual(trashed.trashed, ["s2"]);
    assert.deepEqual(emptied.purged, ["s2"]);
    assert.deepEqual(emptied.official, ["s2"]);
    assert.deepEqual(emptied.errors, []);
    assert.deepEqual((await api.documents.trash.read()).entries, {});
  } finally {
    await box.cleanup();
  }
});
