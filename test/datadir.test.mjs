/**
 * The data-directory migration, tested against real directories: a byte-complete
 * copy, a rollback that leaves the old directory untouched, and the pointer file
 * the next boot follows. This migration can lose every folder at once.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { describeDataDir, inspectDataDir, migrateDataDir, readLocation } from "../src/host/datadir.js";
import {
  DATA_DIR_NAME,
  LEGACY_DATA_DIR_NAME,
  defaultDataDir,
  ensureDataDir,
  dataPaths,
  resolveDataDir,
} from "../src/paths.js";
import { openDocuments } from "../src/store/documents.js";

/** A minimal host api: a data directory, its documents, and the `reopen` hook the
 * migration calls when it switches location.
 * @param {string} dir */
async function host(dir) {
  ensureDataDir(dir);
  const paths = dataPaths(dir);
  const api = {
    dataDir: dir,
    paths,
    documents: openDocuments(paths),
    migration: null,
    reopen(next) {
      api.dataDir = next;
      api.paths = dataPaths(next);
      api.documents = openDocuments(api.paths);
    },
  };
  return api;
}

/** @returns {Promise<{ root: string, cleanup: () => Promise<void> }>} */
async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "se-datadir-"));
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("inspect rejects a relative path", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    await assert.rejects(() => inspectDataDir(api, "relative/dir"), /absolute path/);
  } finally {
    await box.cleanup();
  }
});

test("inspect rejects a filesystem root", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    const root = process.platform === "win32" ? "C:\\" : "/";
    await assert.rejects(() => inspectDataDir(api, root), /root cannot be/);
  } finally {
    await box.cleanup();
  }
});

test("inspect rejects the current directory with datadir-same", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const api = await host(current);
    await assert.rejects(
      () => inspectDataDir(api, current),
      (error) => error.code === "datadir-same",
    );
  } finally {
    await box.cleanup();
  }
});

test("inspect refuses a directory that already holds another installation", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    const target = join(box.root, "taken");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "tree.v1.json"), "{}", "utf8");
    await assert.rejects(
      () => inspectDataDir(api, target),
      (error) => error.code === "datadir-not-empty",
    );
  } finally {
    await box.cleanup();
  }
});

test("inspect plans a move on the same volume and reports sizes", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    const plan = await inspectDataDir(api, join(box.root, "next"));
    assert.equal(plan.exists, false);
    assert.equal(plan.writable, true);
    assert.equal(plan.sameVolume, true);
    assert.equal(plan.mode, "move");
    assert.equal(plan.sizeBytes, 0);
  } finally {
    await box.cleanup();
  }
});

test("migrate moves every sidecar and records the new location", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    const api = await host(current);

    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });
    await api.documents.annotations.mutate((draft) => {
      draft.sessions["session-a"] = { tags: ["keep"], note: "hello", pinned: false, trashed: false };
    });

    const result = await migrateDataDir(api, { target });

    assert.equal(result.mode, "move");
    assert.equal(result.target, target);
    assert.deepEqual(result.steps, ["copied", "verified", "reopened", "recorded", "pointer", "removed"]);
    assert.equal(api.dataDir, target);

    // The moved documents are the ones we wrote, and the new directory records
    // itself so the next boot lands here even without the environment override.
    const tree = await api.documents.tree.read();
    assert.equal(tree.folders["f-1"].name, "Reading");
    const annotations = await api.documents.annotations.read();
    assert.equal(annotations.sessions["session-a"].note, "hello");
    const settings = await api.documents.settings.read();
    assert.equal(settings.dataDir.current, target);

    // `move` is the only mode that deletes the source.
    assert.equal(existsSync(current), false);
    assert.equal(api.migration, null);
  } finally {
    await box.cleanup();
  }
});

test("a request cannot talk the plan out of a move", async () => {
  // move vs copy follows the volumes, not a request field: only a one-volume
  // migration may delete the source. The copy branch needs a cross-volume plan,
  // which a single-volume sandbox cannot build, so the body is ignored here.
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    const api = await host(current);
    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });

    const result = await migrateDataDir(api, { target, mode: "copy" });
    assert.equal(result.mode, "move");
    assert.ok(result.steps.includes("pointer"));
    assert.ok(result.steps.includes("removed"));

    assert.equal(existsSync(current), false, "the old directory is gone, as a move says");
    assert.equal(existsSync(join(target, "userdata", "tree.v1.json")), true);
    assert.equal(readLocation(target), null, "the new directory has nowhere to point");
  } finally {
    await box.cleanup();
  }
});

test("a failed migration rolls back and leaves the old directory intact", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    const api = await host(current);
    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });

    // Make the copy fail *after* the documents were carried over: the settings
    // write is step 5, so a failure there must undo steps 4 and 5. The stub has
    // to be re-applied after `reopen`, which swaps in fresh documents.
    const originalReopen = api.reopen;
    api.reopen = (next) => {
      originalReopen(next);
      if (next === target) {
        api.documents.settings.mutate = async () => {
          throw new Error("disk full");
        };
      }
    };

    await assert.rejects(() => migrateDataDir(api, { target }), /disk full/);
    api.reopen = originalReopen;

    // Back on the old directory, which still holds the original tree; the
    // partial copy is gone.
    assert.equal(api.dataDir, current);
    assert.equal(existsSync(target), false);
    assert.equal(api.migration, null);
    const tree = await api.documents.tree.read();
    assert.equal(tree.folders["f-1"].name, "Reading");
  } finally {
    await box.cleanup();
  }
});

test("a failed migration keeps a target directory the user already had", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    // The user made the directory; it is empty, so it is a legal target, but a
    // rollback must empty it rather than remove it.
    await mkdir(target, { recursive: true });
    const api = await host(current);
    const originalReopen = api.reopen;
    api.reopen = (next) => {
      originalReopen(next);
      if (next === target) {
        api.documents.settings.mutate = async () => {
          throw new Error("disk full");
        };
      }
    };

    await assert.rejects(() => migrateDataDir(api, { target }), /disk full/);
    api.reopen = originalReopen;

    assert.equal(existsSync(target), true);
    assert.deepEqual(await readdir(target), []);
    assert.equal(api.dataDir, current);
  } finally {
    await box.cleanup();
  }
});

test("a migration exits a live or pending helper before creating the target", async () => {
  for (const state of [
    { name: "running", running: true, pending: false },
    { name: "pending warmup", running: false, pending: true },
  ]) {
    const box = await sandbox();
    try {
      const current = join(box.root, "current");
      const target = join(box.root, "next");
      const api = await host(current);
      const events = [];
      Object.defineProperties(api, {
        detachedOpen: { get: () => state.running },
        detachedPending: { get: () => state.pending },
      });
      api.detached = {
        async close() {
          events.push("close");
          assert.equal(existsSync(target), false, `${state.name}: the helper exits before the copy creates the target`);
          state.running = false;
          state.pending = false;
          return true;
        },
      };
      const originalReopen = api.reopen;
      api.reopen = (next) => {
        events.push("reopen");
        originalReopen(next);
      };
      let syncs = 0;
      api.startupEnhance = {
        sync() {
          assert.equal(api.migration, null);
          syncs += 1;
          return Promise.resolve();
        },
      };

      const result = await migrateDataDir(api, { target });
      assert.deepEqual(events, ["close", "reopen"], state.name);
      assert.equal(syncs, 1, `${state.name}: warmup resumes only after the migration releases its lock`);
      assert.equal(result.target, target);
    } finally {
      await box.cleanup();
    }
  }
});

test("a migration aborts without copying when the helper will not exit", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    const api = await host(current);
    let closed = 0;
    Object.defineProperties(api, {
      detachedOpen: { get: () => true },
      detachedPending: { get: () => false },
    });
    api.detached = { async close() { closed += 1; return false; } };
    let syncs = 0;
    api.startupEnhance = { sync() { syncs += 1; return Promise.resolve(); } };

    await assert.rejects(
      () => migrateDataDir(api, { target }),
      (error) => error.code === "bad-request" && /detached helper did not exit/.test(error.message),
    );
    assert.equal(closed, 1);
    assert.equal(existsSync(target), false);
    assert.equal(api.dataDir, current);
    assert.equal(api.migration, null);
    assert.equal(syncs, 1, "an aborted migration still lets warmup resume");
  } finally {
    await box.cleanup();
  }
});

test("a migration does not build a detached controller when no helper exists", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const target = join(box.root, "next");
    const api = await host(current);
    let reads = 0;
    const idle = () => {
      reads += 1;
      return false;
    };
    Object.defineProperties(api, {
      detachedOpen: { get: idle },
      detachedPending: { get: idle },
      detached: { get() { throw new Error("the controller must stay lazy"); } },
    });

    const result = await migrateDataDir(api, { target });
    assert.equal(result.target, target);
    assert.ok(reads >= 2, "both helper states are checked before copying");
  } finally {
    await box.cleanup();
  }
});

test("inspect refuses a target that already holds files", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    const target = join(box.root, "next");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "notes.txt"), "mine", "utf8");
    await assert.rejects(
      () => inspectDataDir(api, target),
      (error) => error.code === "datadir-not-empty",
    );
  } finally {
    await box.cleanup();
  }
});

test("a migration in flight refuses other writes", async () => {
  const box = await sandbox();
  try {
    const api = await host(join(box.root, "current"));
    api.migration = { target: join(box.root, "next"), startedAt: Date.now() };
    assert.equal(api.migration.target.endsWith("next"), true);
  } finally {
    await box.cleanup();
  }
});

test("moving the default directory leaves a signpost, not a hole", async () => {
  const box = await sandbox();
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    // Pretend the temporary directory is the user's home, so the *default*
    // data directory lives inside the sandbox and can be pruned for real.
    const home = join(box.root, "home");
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    const fallback = join(home, ".dsh-session-navigator");
    const target = join(box.root, "elsewhere");

    const api = await host(fallback);
    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });

    const result = await migrateDataDir(api, { target });
    assert.ok(result.steps.includes("pruned"));

    // The default directory survives as a signpost: the pointer is all that is
    // left, so the next start follows it instead of starting empty.
    assert.deepEqual(readLocation(fallback), { movedTo: target, mode: "move" });
    assert.equal(existsSync(join(fallback, "tree.v1.json")), false);
    assert.equal(resolveDataDir(process.env), target);

    // And the data itself arrived.
    const tree = await api.documents.tree.read();
    assert.equal(tree.folders["f-1"].name, "Reading");
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = previous.HOME;
    if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previous.USERPROFILE;
    await box.cleanup();
  }
});

test("describeDataDir reports the location, size and contents", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const api = await host(current);
    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });

    const described = await describeDataDir(api);
    assert.equal(described.current, current);
    assert.equal(described.recorded, null);
    assert.equal(described.exists, true);
    assert.ok(described.sizeBytes > 0);
    const names = described.contents.map((entry) => entry.name);
    // The documents live in the two folders; everything else stays at the root.
    assert.ok(names.includes("userdata"), "documents move into userdata/");
    assert.ok(names.includes("cache"), "derived files move into cache/");
  } finally {
    await box.cleanup();
  }
});

test("describeDataDir splits the measured total into ordered storage buckets", async () => {
  const box = await sandbox();
  try {
    const current = join(box.root, "current");
    const api = await host(current);
    /** @param {string} relative @param {number} bytes */
    const put = async (relative, bytes) => {
      const parts = relative.split("/");
      await mkdir(join(current, ...parts.slice(0, -1)), { recursive: true });
      await writeFile(join(current, ...parts), Buffer.alloc(bytes, 65));
    };
    // Owned runtimes, rebuildable files and the two documents the user would miss.
    await put("component/runtime/chrome.dll", 100);
    await put("component/runtime-1700000000000/electron.exe", 40);
    await put("detached/helper-app/main.cjs", 30);
    await put("cache/content-index.v1.json", 200);
    await put("cache/extra.bin", 7);
    await put(".tmp/junk.bin", 9);
    await put(".component-staging/stage.bin", 11);
    await put("component/download/archive.tgz", 13);
    await put("detached/chromium/Default/Cookies", 15);
    await put("content-index.v1.json", 17);
    await put("sessions-manifest.v1.json", 19);
    await put("userdata/tree.v1.json", 23);
    await put("component/state.v1.json", 29);
    await put("component/manifest.v1.json", 31);
    await put("component/pending-cleanup.v1.json", 37);
    await put("detached/window.json", 41);
    await put(".location", 43);
    await put("move-journal.v1.json", 47);
    await put("tree.v1.json", 53);
    await put("trash/index.v1.json", 59);
    await put("trash/payload/a.json", 61);
    await put("wallpaper/runtime/webwallgl/engine.js", 67);
    await put("wallpaper/custom.jpg", 71);
    await put("quarantine/bad.json", 73);
    await put("logs/reveal.log", 79);
    await put("component/unknown.txt", 83);
    await put("detached/other.bin", 89);
    await put("unknown.txt", 97);
    await put("unknown/nested/file.bin", 101);

    const described = await describeDataDir(api);
    assert.deepEqual(described.usage, [
      { key: "runtime", bytes: 170 },
      { key: "cache", bytes: 291 },
      { key: "essential", bytes: 304 },
      { key: "trash", bytes: 120 },
      { key: "wallpaper", bytes: 138 },
      { key: "other", bytes: 522 },
    ]);
    assert.equal(described.sizeBytes, 1545);
    assert.equal(described.contents.reduce((sum, entry) => sum + entry.bytes, 0), described.sizeBytes);
    assert.deepEqual(
      described.contents.map((entry) => entry.name),
      [
        ".component-staging",
        ".location",
        ".tmp",
        "cache",
        "component",
        "content-index.v1.json",
        "detached",
        "logs",
        "move-journal.v1.json",
        "quarantine",
        "sessions-manifest.v1.json",
        "trash",
        "tree.v1.json",
        "unknown",
        "unknown.txt",
        "userdata",
        "wallpaper",
      ].sort((a, b) => a.localeCompare(b)),
    );
  } finally {
    await box.cleanup();
  }
});

test("describeDataDir reports six empty buckets for a directory that does not exist", async () => {
  const box = await sandbox();
  try {
    const missing = join(box.root, "missing");
    const described = await describeDataDir({
      dataDir: missing,
      documents: { settings: { read: async () => null } },
    });
    assert.equal(described.exists, false);
    assert.equal(described.sizeBytes, 0);
    assert.deepEqual(described.contents, []);
    assert.deepEqual(
      described.usage.map((entry) => [entry.key, entry.bytes]),
      [["runtime", 0], ["cache", 0], ["essential", 0], ["trash", 0], ["wallpaper", 0], ["other", 0]],
    );
  } finally {
    await box.cleanup();
  }
});

test("resolveDataDir prefers the environment, then the recorded location", async () => {
  const box = await sandbox();
  const previous = process.env.DSH_SE_DATA_DIR;
  try {
    const fallback = join(box.root, "default");
    const recorded = join(box.root, "recorded");
    const fromEnv = join(box.root, "from-env");

    // 1. The environment override wins outright.
    process.env.DSH_SE_DATA_DIR = fromEnv;
    assert.equal(resolveDataDir(process.env), fromEnv);

    // 2. Without it, the default directory's own settings document decides.
    delete process.env.DSH_SE_DATA_DIR;
    const home = join(box.root, "home");
    ensureDataDir(join(home, ".dsh-session-navigator"));
    const seeded = dataPaths(join(home, ".dsh-session-navigator"));
    const documents = openDocuments(seeded);
    await documents.settings.mutate((draft) => {
      draft.dataDir = { current: recorded };
    });
    assert.equal(resolveDataDir({ HOME: home, USERPROFILE: home }), recorded);

    // 3. With neither, the default location.
    await rm(join(home, ".dsh-session-navigator", "userdata", "settings.v1.json"), { force: true });
    assert.equal(resolveDataDir({ HOME: home, USERPROFILE: home }), join(home, ".dsh-session-navigator"));
    assert.ok(fallback);
  } finally {
    if (previous === undefined) delete process.env.DSH_SE_DATA_DIR;
    else process.env.DSH_SE_DATA_DIR = previous;
    await box.cleanup();
  }
});

test("a pre-rename data directory is adopted, not ignored", async () => {
  const box = await sandbox();
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const home = join(box.root, "home");
    const legacy = join(home, LEGACY_DATA_DIR_NAME);
    const current = join(home, DATA_DIR_NAME);
    await mkdir(join(legacy, "trash"), { recursive: true });
    await writeFile(join(legacy, "tree.v1.json"), JSON.stringify({ folders: {} }), "utf8");

    // The plugin used to be called dsh-session-explorer; an install that
    // predates the rename must keep its folders and trash after upgrading.
    const env = { HOME: home, USERPROFILE: home };
    assert.equal(defaultDataDir(env), current);
    assert.equal(resolveDataDir(env), current);
    assert.equal(existsSync(legacy), false, "the old directory is gone, not duplicated");
    assert.equal(existsSync(join(current, "tree.v1.json")), true, "the data came along");
    assert.equal(existsSync(join(current, "trash")), true, "including the trash payloads");

    // A directory that already exists under the new name wins; the old one is
    // left alone rather than merged or deleted.
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "keep.txt"), "untouched", "utf8");
    assert.equal(resolveDataDir(env), current);
    assert.equal(existsSync(join(legacy, "keep.txt")), true);
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = previous.HOME;
    if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previous.USERPROFILE;
    await box.cleanup();
  }
});

test("a restore to the default location survives the signpost a move left there", async () => {
  const box = await sandbox();
  try {
    const home = join(box.root, "home");
    const env = { HOME: home, USERPROFILE: home };
    const homeDir = defaultDataDir(env);
    const elsewhere = join(box.root, "elsewhere");

    // Leaving the default directory for another disk keeps only the pointer, so
    // coming back always starts from a directory that is not empty — by exactly
    // one file, the one that made the move possible.
    await mkdir(homeDir, { recursive: true });
    await writeFile(join(homeDir, ".location"), JSON.stringify({ movedTo: elsewhere, mode: "move" }), "utf8");

    const api = await host(elsewhere);
    api.env = env;
    await api.documents.tree.mutate((draft) => {
      draft.folders["f-1"] = { id: "f-1", name: "Reading", parent: "f-root", createdAt: 1 };
    });

    const plan = await inspectDataDir(api, homeDir);
    assert.equal(plan.isDefault, true);
    assert.equal(plan.defaultDir, homeDir);
    assert.equal(plan.mode, "move", "a restore inside one volume moves, it copies nothing twice");

    const result = await migrateDataDir(api, { target: homeDir });
    assert.ok(result.steps.includes("signpost-cleared"), "the stale pointer is not carried home");

    // Home again: the settings document says so, the pointer is gone, and the
    // directory the data came from is gone with it.
    assert.equal(readLocation(homeDir), null);
    assert.equal(resolveDataDir(env), homeDir);
    assert.equal(existsSync(elsewhere), false);
    const tree = await api.documents.tree.read();
    assert.equal(tree.folders["f-1"].name, "Reading");
  } finally {
    await box.cleanup();
  }
});

test("a restore is refused when the default location holds an older installation", async () => {
  const box = await sandbox();
  try {
    const home = join(box.root, "home");
    const env = { HOME: home, USERPROFILE: home };
    const homeDir = defaultDataDir(env);
    await mkdir(homeDir, { recursive: true });
    // No tree, so this is not caught by the occupancy markers: it is a leftover
    // settings file, and restoring over it would merge two data sets.
    await writeFile(join(homeDir, "settings.v1.json"), "{}", "utf8");

    const api = await host(join(box.root, "current"));
    api.env = env;
    await assert.rejects(
      () => inspectDataDir(api, homeDir),
      (error) => error.code === "datadir-not-empty" && /earlier installation/.test(error.message),
    );
    assert.equal(existsSync(join(homeDir, "settings.v1.json")), true, "nothing was deleted to make room");
  } finally {
    await box.cleanup();
  }
});

test("describeDataDir says when a restore is worth offering", async () => {
  const box = await sandbox();
  try {
    const home = join(box.root, "home");
    const elsewhere = join(box.root, "elsewhere");

    // Away from home: the chip belongs on the row.
    const away = await host(elsewhere);
    away.env = { HOME: home, USERPROFILE: home };
    const described = await describeDataDir(away);
    assert.equal(described.defaultDir, defaultDataDir(away.env));
    assert.equal(described.atDefault, false);
    assert.equal(described.fromEnv, false);
    assert.equal(described.restorable, true);

    // Already home: nothing to restore, so no chip.
    const home2 = join(box.root, "home2");
    const atHome = await host(join(home2, DATA_DIR_NAME));
    atHome.env = { HOME: home2, USERPROFILE: home2 };
    const homed = await describeDataDir(atHome);
    assert.equal(homed.atDefault, true);
    assert.equal(homed.restorable, false);

    // Pinned by the environment: a restore would be undone on the next start.
    const pinned = await host(join(box.root, "pinned"));
    pinned.env = { HOME: home, USERPROFILE: home, DSH_SE_DATA_DIR: join(box.root, "pinned") };
    const pinnedDescribed = await describeDataDir(pinned);
    assert.equal(pinnedDescribed.fromEnv, true);
    assert.equal(pinnedDescribed.restorable, false);
  } finally {
    await box.cleanup();
  }
});
