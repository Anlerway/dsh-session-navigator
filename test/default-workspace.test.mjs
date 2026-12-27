/**
 * Tests for the default-workspace label after the first-use Workspace is deleted: DSH keeps
 * the dangling id forever and `initializeDefault` then returns early, so the old "whichever
 * sorts first" answer painted a user Workspace as default — the label must be absent instead.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createReader } from "../src/sources/reader.js";
import { readWorkspaceFile, readWorkspaceService } from "../src/sources/workspaces.js";

function makeReader(dshHome, service) {
  return createReader({
    dshHome: () => dshHome,
    workspaceService: () => service,
    overlay: async () => ({
      userTree: null,
      trashedIds: new Set(),
      annotations: {},
      listSettings: null,
    }),
  });
}

/** Every workspace node in a built tree. */
function workspaceNodes(tree) {
  return Object.values(tree?.nodes ?? {}).filter((node) => /** @type {any} */ (node)?.type === "workspace");
}

test("the live service never promotes the first Workspace to default", () => {
  const registry = readWorkspaceService({
    list: () => [
      { id: "w1", path: "/tmp/one", title: "one", sessionIds: [] },
      { id: "w2", path: "/tmp/two", title: "two", sessionIds: [] },
    ],
    archivedSessionIds: [],
    pinnedSessionIds: [],
  });
  assert.equal(registry.defaultWorkspaceId, null, "position in the list is not evidence of a default");
});

test("a dangling default id is reported as no default, not as the first Workspace", async () => {
  const home = await mkdtemp(join(tmpdir(), "default-ws-"));
  try {
  // What DSH leaves behind after the first-use Workspace is deleted: the id is still
  // in `global`, and only the user's own Workspace is registered.
    await mkdir(join(home, "storages"), { recursive: true });
    await writeFile(
      join(home, "storages", "workspace.json"),
      JSON.stringify({
        unit: { name: "workspace", version: 2 },
        global: {
          initialized: true,
          workspaceIds: ["w-mine"],
          defaultWorkspaceId: "w-default-workspace",
        },
        tables: {
          workspaces: {
            "w-mine": { path: "/tmp/mine", title: "mine", sessionIds: [], createdAt: "1", updatedAt: "1" },
          },
        },
      }),
    );
    const service = {
      list: () => [{ id: "w-mine", path: "/tmp/mine", title: "mine", sessionIds: [] }],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    };

    const snapshot = await makeReader(home, service).snapshot({ refresh: true });
    assert.equal(snapshot.registry.defaultWorkspaceId, null, "a dangling id names nothing");
    const nodes = workspaceNodes(snapshot.tree);
    assert.equal(nodes.length, 1, "the surviving Workspace still shows");
    assert.notEqual(nodes[0].default, true, "no Workspace is labelled 默认工作区");
    assert.notEqual(nodes[0].name, "默认工作区");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a default that is still registered keeps its label", async () => {
  const home = await mkdtemp(join(tmpdir(), "default-ws-"));
  try {
    await mkdir(join(home, "storages"), { recursive: true });
    await writeFile(
      join(home, "storages", "workspace.json"),
      JSON.stringify({
        unit: { name: "workspace", version: 2 },
        global: { initialized: true, workspaceIds: ["w-a", "w-b"], defaultWorkspaceId: "w-b" },
        tables: {
          workspaces: {
            "w-a": { path: "/tmp/a", title: "a", sessionIds: [] },
            "w-b": { path: "/tmp/b", title: "b", sessionIds: [] },
          },
        },
      }),
    );
    const service = {
      list: () => [
        { id: "w-a", path: "/tmp/a", title: "a", sessionIds: [] },
        { id: "w-b", path: "/tmp/b", title: "b", sessionIds: [] },
      ],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    };

    const snapshot = await makeReader(home, service).snapshot({ refresh: true });
    assert.equal(snapshot.registry.defaultWorkspaceId, "w-b", "the file's live id is the truth");
    const nodes = workspaceNodes(snapshot.tree);
    assert.equal(nodes.filter((node) => node.default === true).length, 1, "exactly one default");
    const marked = nodes.filter((node) => node.default === true);
    assert.equal(marked[0]?.name, "b", "the file's id decides which Workspace is the default");
    assert.equal(nodes.find((node) => node.name === "a")?.default, false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
test("a DSH 0.4 registry file resolves workspace directories through its environments table", async () => {
  const home = await mkdtemp(join(tmpdir(), "default-ws-"));
  try {
    await mkdir(join(home, "storages"), { recursive: true });
    await writeFile(
      join(home, "storages", "workspace.json"),
      JSON.stringify({
        unit: { name: "workspace", version: 3 },
        global: { initialized: true, workspaceIds: ["w-a"], defaultWorkspaceId: "w-a" },
        tables: {
          workspaces: { "w-a": { defaultEnvironmentId: "env-a", title: "", sessionIds: [] } },
          environments: { "env-a": { id: "env-a", resources: [{ kind: "dir", path: "/tmp/from-env" }] } },
        },
      }),
    );

    const registry = await readWorkspaceFile(home);
    assert.equal(registry.workspaces.get("w-a").path, "/tmp/from-env", "0.4 keeps the directory on the environment");
    assert.equal(registry.workspaces.get("w-a").title, "from-env", "an unnamed workspace is named after its directory");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("the live DSH 0.4 service resolves directories through registry.environments", () => {
  const registry = readWorkspaceService({
    list: () => [{ id: "w1", title: "", defaultEnvironmentId: "env-1", sessionIds: [] }],
    environments: { mainDirectory: (id) => (id === "env-1" ? "/tmp/live-env" : null) },
    archivedSessionIds: [],
    pinnedSessionIds: [],
  });
  assert.equal(registry.workspaces.get("w1").path, "/tmp/live-env");
  assert.equal(registry.workspaces.get("w1").title, "live-env");
});
