/**
 * A copied session gets its own identity while retaining the source history and
 * retargeting the delivery markers that describe this generation.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { readArtifact, retargetDeliveryMarkers } from "../src/sources/artifact.js";
import { moveSessions } from "../src/host/move.js";
import { apiWith, fakeRegistry, sandbox, writeSession } from "./support/move-fixtures.mjs";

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
