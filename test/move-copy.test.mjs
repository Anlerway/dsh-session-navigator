/** Copy coordinates through public SessionController methods; DSH writes the child log. */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readArtifact } from "../src/sources/artifact.js";
import { moveSessions } from "../src/host/move.js";
import { apiWith, fakeRegistry, sandbox, writeSession } from "./support/move-fixtures.mjs";

test("copy asks public fork for a child and leaves the source artifact and membership intact", async () => {
  const box = await sandbox();
  try {
    const targetPath = join(box.root, "target-workspace");
    await mkdir(targetPath, { recursive: true });
    const registry = fakeRegistry([
      { id: "w-source", title: "source", sessionIds: ["s1"] },
      { id: "w-target", title: "target", sessionIds: [] },
    ]);
    const api = apiWith(box.home, registry);
    const requests = [];
    api.ctx.sessionController = { async fork(request) { requests.push(request); return { sessionId: "child" }; } };
    const { log } = await writeSession(box.home, "proj", "s1");
    const before = await readArtifact(log);
    const result = await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
    assert.deepEqual(requests, [{ sessionId: "s1" }]);
    assert.equal(result.results[0].sessionId, "child");
    assert.equal(result.results[0].parentSessionId, "s1");
    assert.equal(result.results[0].copied, true);
    assert.deepEqual(await readArtifact(log), before);
    assert.deepEqual(registry.find("w-source").sessionIds, ["s1"]);
    assert.deepEqual(registry.find("w-target").sessionIds, ["child"]);
  } finally { await box.cleanup(); }
});

test("copy carries plugin annotations to the child without copying the source", async () => {
  const registry = fakeRegistry([{ id: "w-source", title: "source", sessionIds: ["s1"] }, { id: "w-target", title: "target", sessionIds: [] }]);
  const api = apiWith("/unused", registry);
  api.ctx.sessionController = { async fork() { return { sessionId: "child" }; } };
  const notes = { sessions: { s1: { tags: ["important"], note: "keep this" } } };
  api.documents = {
    annotations: { async read() { return structuredClone(notes); }, async mutate(fn) { fn(notes); } },
    tree: { async read() { return { shortcuts: {} }; } },
  };
  await moveSessions(api, { ids: ["s1"], copy: true, target: { workspaceId: "w-target" } });
  assert.deepEqual(notes.sessions.child.tags, ["important"]);
  assert.equal(notes.sessions.child.note, "keep this");
  assert.deepEqual(notes.sessions.s1.tags, ["important"]);
});
