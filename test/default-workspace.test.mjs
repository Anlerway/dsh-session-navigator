/** Public workspace snapshots: no private storage fallback and no guessed default. */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createReader } from "../src/sources/reader.js";
import { readWorkspaceService, workspaceDirectory } from "../src/sources/workspaces.js";

function makeReader(dshHome, service) {
  return createReader({
    dshHome: () => dshHome,
    workspaceService: () => service,
    overlay: async () => ({ userTree: null, trashedIds: new Set(), annotations: {}, listSettings: null }),
  });
}

function workspaceNodes(tree) {
  return Object.values(tree?.nodes ?? {}).filter((node) => node?.type === "workspace");
}

test("the public service never promotes the first Workspace to default", () => {
  const registry = readWorkspaceService({
    list: () => [
      { id: "w1", title: "one", sessionIds: [] },
      { id: "w2", title: "two", sessionIds: [] },
    ],
    archivedSessionIds: [],
    pinnedSessionIds: [],
  });
  assert.equal(registry.defaultWorkspaceId, null);
  assert.equal(registry.workspaces.get("w1").path, "", "no legacy path property is consulted");
});

test("a workspace storage file is not read when the public registry omits a default", async () => {
  const home = await mkdtemp(join(tmpdir(), "default-ws-"));
  try {
    await mkdir(join(home, "storages"), { recursive: true });
    await writeFile(join(home, "storages", "workspace.json"), JSON.stringify({
      global: { workspaceIds: ["w-mine"], defaultWorkspaceId: "w-b" },
      tables: { workspaces: {
        "w-mine": { title: "mine", sessionIds: [] },
        "w-b": { title: "b", sessionIds: [] },
      } },
    }));
    const service = {
      list: () => [{ id: "w-mine", title: "mine", sessionIds: [] }],
      archivedSessionIds: [], pinnedSessionIds: [],
    };
    const snapshot = await makeReader(home, service).snapshot({ refresh: true });
    assert.equal(snapshot.registry.defaultWorkspaceId, null);
    const nodes = workspaceNodes(snapshot.tree);
    assert.equal(nodes.length, 1);
    assert.notEqual(nodes[0].default, true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a missing registry does not fall back to the durable file", async () => {
  const home = await mkdtemp(join(tmpdir(), "default-ws-"));
  try {
    await mkdir(join(home, "storages"), { recursive: true });
    await writeFile(join(home, "storages", "workspace.json"), JSON.stringify({
      global: { workspaceIds: ["w-old"], defaultWorkspaceId: "w-old" },
      tables: { workspaces: { "w-old": { path: "/tmp/old", title: "old", sessionIds: [] } } },
    }));
    const snapshot = await makeReader(home, undefined).snapshot({ refresh: true });
    assert.equal(workspaceNodes(snapshot.tree).length, 0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("directories come from the public EnvironmentStore and public registry getters", () => {
  const registry = readWorkspaceService({
    list: () => [{ id: "w1", title: "", defaultEnvironmentId: "env-1", sessionIds: ["s1"] }],
    environments: { mainDirectory: (id) => (id === "env-1" ? "/tmp/live-env" : null) },
    archivedSessionIds: ["s2"],
    pinnedSessionIds: ["s1"],
  });
  assert.equal(registry.workspaces.get("w1").path, "/tmp/live-env");
  assert.equal(registry.workspaces.get("w1").title, "live-env");
  assert.deepEqual(registry.workspaces.get("w1").sessionIds, ["s1"]);
  assert.deepEqual(registry.archivedSessionIds, ["s2"]);
  assert.deepEqual(registry.pinnedSessionIds, ["s1"]);
});

test("workspaceDirectory ignores legacy path and answers empty without a public environment", () => {
  const workspace = { id: "w1", defaultEnvironmentId: "missing", path: "/tmp/legacy", sessionIds: [] };
  assert.equal(workspaceDirectory(workspace, { mainDirectory() { throw new Error("ENVIRONMENT_UNKNOWN"); } }), "");
  assert.equal(workspaceDirectory(workspace), "");
  assert.equal(workspaceDirectory(workspace, { mainDirectory: () => "/tmp/real" }), "/tmp/real");
});
