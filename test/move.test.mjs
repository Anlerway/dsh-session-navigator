/** Moving changes membership only; copying delegates to the public SessionController.fork. */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readArtifact, inheritedCutOf, isContiguousLog } from "../src/sources/artifact.js";
import { moveSessions } from "../src/host/move.js";
import { attachReleasingOwners } from "../src/host/workspace-target.js";
import { LOG, apiWith, fakeRegistry, ownershipRegistry, sandbox, writeSession } from "./support/move-fixtures.mjs";

function pair() {
  return fakeRegistry([
    { id: "w-source", title: "source", sessionIds: ["s1"] },
    { id: "w-target", title: "target", sessionIds: [] },
    { id: "w-other", title: "other", sessionIds: ["s2"] },
  ]);
}

test("moving changes public membership and leaves every log byte-identical in place", async () => {
  const box = await sandbox();
  const registry = pair();
  try {
    const api = apiWith(box.home, registry);
    const { log } = await writeSession(box.home, "proj", "s1");
    const before = await readArtifact(log);
    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.deepEqual(result.results, [{ sessionId: "s1", ok: true, moved: true, fromWorkspaceIds: ["w-source"], toWorkspaceId: "w-target", toWorkspaceTitle: "target" }]);
    assert.deepEqual(registry.find("w-source").sessionIds, []);
    assert.deepEqual(registry.find("w-target").sessionIds, ["s1"]);
    assert.deepEqual(await readArtifact(log), before, "the plugin never rewrites a session log");
    assert.equal(api.reader.invalidated, 1);
  } finally { await box.cleanup(); }
});

test("exclusive ownership releases the old owner before attach, including hidden durable owners", async () => {
  const registry = ownershipRegistry([
    { id: "w-source", title: "source", sessionIds: ["s1"] },
    { id: "w-target", title: "target", sessionIds: [] },
  ]);
  const api = apiWith("/unused", registry);
  assert.equal((await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } })).results[0].moved, true);
  assert.deepEqual(registry.find("w-source").sessionIds, []);
  assert.deepEqual(registry.find("w-target").sessionIds, ["s1"]);

  const hidden = fakeRegistry([{ id: "old", title: "old", sessionIds: [] }, { id: "next", title: "next", sessionIds: [] }]);
  let attempts = 0;
  const baseDetach = hidden.find("old").detachSession;
  hidden.find("old").detachSession = async function (id) { await baseDetach.call(this, id); };
  const baseAttach = hidden.find("next").attachSession;
  hidden.find("next").attachSession = async function (id) {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("still owned"), { code: "WORKSPACE_SESSION_OWNED" });
    return baseAttach.call(this, id);
  };
  await attachReleasingOwners(hidden, hidden.find("next"), "ghost");
  assert.equal(attempts, 2, "the target attach is retried once after every listed owner is released");
  assert.deepEqual(hidden.find("next").sessionIds, ["ghost"]);
});

test("a refused attach restores public owners and throws when nothing in the batch moved", async () => {
  const registry = pair();
  const target = registry.find("w-target");
  target.attachSession = async () => { throw Object.assign(new Error("registry read-only"), { code: "gateway/internal" }); };
  const api = apiWith("/unused", registry);
  await assert.rejects(() => moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } }), /registry read-only/);
  assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
  assert.deepEqual(target.sessionIds, []);
});

test("a mixed batch keeps the successful move and reports the refused one without changing it", async () => {
  const registry = pair();
  registry.find("w-target").attachSession = async function (id) {
    if (id === "s1") throw Object.assign(new Error("cannot take s1"), { code: "gateway/internal" });
    this.sessionIds.push(id);
  };
  const api = apiWith("/unused", registry);
  const result = await moveSessions(api, { ids: ["s1", "s2"], target: { workspaceId: "w-target" } });
  assert.equal(result.results.length, 2);
  assert.deepEqual([result.results[0].sessionId, result.results[0].ok, result.results[0].code], ["s1", false, "gateway/internal"]);
  assert.equal(result.results[1].moved, true);
  assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
  assert.deepEqual(registry.find("w-other").sessionIds, []);
  assert.deepEqual(registry.find("w-target").sessionIds, ["s2"]);
});

test("a running open session can change membership while its open log remains untouched", async () => {
  const box = await sandbox();
  const registry = pair();
  try {
    const api = apiWith(box.home, registry);
    const agent = { id: "s1", status: "running" };
    api.ctx.agents = { get: (id) => (id === "s1" ? agent : undefined) };
    api.ctx.sessions = { get: () => ({ id: "s1" }) };
    const { log } = await writeSession(box.home, "proj", "s1");
    const before = await readArtifact(log);
    const result = await moveSessions(api, { ids: ["s1"], target: { workspaceId: "w-target" } });
    assert.equal(result.results[0].moved, true);
    assert.equal(agent.status, "running");
    assert.equal(api.ctx.sessions.get("s1").id, "s1");
    assert.deepEqual(await readArtifact(log), before);
  } finally { await box.cleanup(); }
});

test("invalid targets and a missing registry are coded failures before any membership changes", async () => {
  const registry = pair();
  const api = apiWith("/unused", registry);
  await assert.rejects(() => moveSessions(api, { ids: ["s1"], target: { workspaceId: "nope" } }), (error) => error.code === "workspace-not-found");
  await assert.rejects(() => moveSessions(api, { ids: [], target: { workspaceId: "w-target" } }), (error) => error.code === "bad-request");
  assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
  await assert.rejects(() => moveSessions(apiWith("/unused", {}), { ids: ["s1"], target: { workspaceId: "w-target" } }), (error) => error.code === "capability-missing");
});

test("copy delegates identity to public fork, then renames the child and transfers only its membership", async () => {
  const box = await sandbox();
  const registry = pair();
  try {
    const api = apiWith(box.home, registry);
    api.reader.snapshot = async () => ({ sessions: [{ id: "s1", displayTitle: "Plan" }, { id: "child", displayTitle: "Plan（副本）" }] });
    const calls = [];
    api.ctx.sessionController = {
      async fork(request) { calls.push(["fork", request]); return { sessionId: "child" }; },
      async rename(request) { calls.push(["rename", request]); return { seq: 8 }; },
    };
    const { log } = await writeSession(box.home, "proj", "s1");
    const before = await readArtifact(log);
    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    assert.deepEqual(calls, [["fork", { sessionId: "s1" }], ["rename", { sessionId: "child", title: "Plan（副本 2）" }]]);
    assert.equal(result.results[0].sessionId, "child");
    assert.equal(result.results[0].parentSessionId, "s1");
    assert.equal(result.results[0].copied, true);
    assert.equal(Object.hasOwn(result.results[0], "artifactTo"), false, "no plugin-authored copy file is reported");
    assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
    assert.deepEqual(registry.find("w-target").sessionIds, ["child"]);
    assert.deepEqual(await readArtifact(log), before);
    assert.equal(existsSync(join(box.home, "sessions", "proj", "child")), false, "the plugin writes no session payload");
  } finally { await box.cleanup(); }
});

test("a failed rename does not undo a successful public fork and transfer", async () => {
  const registry = pair();
  const api = apiWith("/unused", registry);
  api.ctx.sessionController = {
    async fork() { return { sessionId: "child" }; },
    async rename() { throw new Error("title service unavailable"); },
  };
  const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
  assert.equal(result.results[0].copied, true);
  assert.deepEqual(registry.find("w-target").sessionIds, ["child"]);
  assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
});

test("a child that cannot attach is put back with its source, and the failure is surfaced", async () => {
  const registry = pair();
  const target = registry.find("w-target");
  target.attachSession = async () => { throw Object.assign(new Error("cannot attach child"), { code: "gateway/internal" }); };
  const api = apiWith("/unused", registry);
  api.ctx.sessionController = { async fork() { return { sessionId: "child" }; } };
  await assert.rejects(() => moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } }), /cannot attach child/);
  assert.deepEqual(registry.find("w-source").sessionIds, ["child", "s1"]);
  assert.deepEqual(target.sessionIds, []);
});

test("copy requires public SessionController.fork and rejects a host that returns the source id", async () => {
  const registry = pair();
  const api = apiWith("/unused", registry);
  await assert.rejects(() => moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } }), (error) => error.code === "capability-missing");
  api.ctx.sessionController = { async fork() { return { sessionId: "s1" }; } };
  await assert.rejects(() => moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } }), (error) => error.code === "fork-failed");
  assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
  assert.deepEqual(registry.find("w-target").sessionIds, []);
});

test("the retained artifact helpers still read contiguous logs and inherited cut markers", async () => {
  const box = await sandbox();
  try {
    const { log } = await writeSession(box.home, "proj", "s1");
    const artifact = await readArtifact(log);
    assert.equal(artifact.header.id, "s1");
    assert.equal(artifact.events.length, 2);
    assert.equal(inheritedCutOf([{ seq: 0 }, { seq: 1, type: "session/end-seed", data: { inherited: true } }]), 2);
    assert.equal(isContiguousLog(artifact.events), true);
  } finally { await box.cleanup(); }
});
