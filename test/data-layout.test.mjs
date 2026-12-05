/**
 * Tests for the documents split: `userdata/` and `cache/`.
 *
 *   node --test test/data-layout.test.mjs
 *
 * Only seven documents move. The trash, wallpaper, quarantine, `.tmp/`, the
 * move journal and the runtime directories keep their root paths, because
 * emptying the trash or wiping a cache names those paths; a test that let them
 * drift would hide the day one of them moved with the documents.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { DATA_DIR_NAME, dataPaths, ensureDataDir, migrateDocumentsLayout, resolveDataDir } from "../src/paths.js";

/** A throwaway directory under the OS temp dir, removed after the test. */
async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "se-layout-"));
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/**
 * Lay out a data directory exactly as a build before the split left it: every
 * document at the root, beside everything that is staying there.
 *
 * @param {string} dir
 */
async function legacyFlat(dir) {
  await mkdir(dir, { recursive: true });
  const documents = ["tree.v1.json", "annotations.v1.json", "settings.v1.json", "summaries.v1.json", "notes-seen.v1.json", "content-index.v1.json", "sessions-manifest.v1.json"];
  for (const name of documents) await writeFile(join(dir, name), `{"name":"${name}"}`, "utf8");
  await mkdir(join(dir, "trash"), { recursive: true });
  await writeFile(join(dir, "trash", "index.v1.json"), "{}", "utf8");
  await mkdir(join(dir, "wallpaper"), { recursive: true });
  await writeFile(join(dir, "wallpaper", "wallpaper.png"), "png", "utf8");
  await mkdir(join(dir, "quarantine"), { recursive: true });
  await writeFile(join(dir, "quarantine", "tree.v1.json.corrupt-1.json"), "{}", "utf8");
  await mkdir(join(dir, ".tmp"), { recursive: true });
  await mkdir(join(dir, "component"), { recursive: true });
  await writeFile(join(dir, "component", "state.v1.json"), "{}", "utf8");
  await mkdir(join(dir, "detached"), { recursive: true });
  await writeFile(join(dir, "detached", "window.json"), "{}", "utf8");
  await mkdir(join(dir, "logs"), { recursive: true });
  await writeFile(join(dir, "logs", "reveal.log"), "", "utf8");
  await writeFile(join(dir, "move-journal.v1.json"), "{}", "utf8");
  await writeFile(join(dir, "_backup-tree.json"), "{}", "utf8");
}

test("the seven documents move into userdata/ and cache/, nothing else moves", async () => {
  const box = await sandbox();
  try {
    const dir = join(box.root, "data");
    await legacyFlat(dir);
    const result = ensureDataDir(dir);
    assert.equal(result.moved.length, 7, "five documents into userdata/, two into cache/");

    const paths = dataPaths(dir);
    for (const file of [paths.tree, paths.annotations, paths.settings, paths.summaries, paths.notesSeen, paths.contentIndex, paths.manifest]) {
      assert.equal(existsSync(file), true, `${file} must exist where dataPaths() says`);
    }
    for (const name of ["tree.v1.json", "annotations.v1.json", "settings.v1.json", "summaries.v1.json", "notes-seen.v1.json", "content-index.v1.json", "sessions-manifest.v1.json"]) {
      assert.equal(existsSync(join(dir, name)), false, `${name} must not stay at the root`);
    }

    // Everything else keeps its old path: a purge of the trash or the cache
    // relies on it, and a backup that copies the root gets these for free.
    for (const kept of [
      join(dir, "trash", "index.v1.json"),
      join(dir, "wallpaper", "wallpaper.png"),
      join(dir, "quarantine", "tree.v1.json.corrupt-1.json"),
      join(dir, ".tmp"),
      join(dir, "component", "state.v1.json"),
      join(dir, "detached", "window.json"),
      join(dir, "logs", "reveal.log"),
      join(dir, "move-journal.v1.json"),
      join(dir, "_backup-tree.json"),
    ]) {
      assert.equal(existsSync(kept), true, `${kept} must keep its place`);
    }
  } finally {
    await box.cleanup();
  }
});

test("the migration runs on every start and does not overwrite a document that already moved", async () => {
  const box = await sandbox();
  try {
    const dir = join(box.root, "data");
    await legacyFlat(dir);
    ensureDataDir(dir);
    assert.deepEqual(migrateDocumentsLayout(dir), [], "a second run has nothing left to move");

    // A file at the destination is the newer copy: the next start must not
    // clobber it with a stale one that a failed earlier migration left behind.
    await writeFile(join(dir, "tree.v1.json"), '{"stale":true}', "utf8");
    await writeFile(dataPaths(dir).tree, '{"fresh":true}', "utf8");
    assert.deepEqual(migrateDocumentsLayout(dir), []);
    assert.equal(existsSync(join(dir, "tree.v1.json")), true, "the stale copy is left where it is, never deleted");
  } finally {
    await box.cleanup();
  }
});

test("a settings document still at the root is read after the split", async () => {
  const box = await sandbox();
  const previous = process.env.DSH_SE_DATA_DIR;
  try {
    delete process.env.DSH_SE_DATA_DIR;
    const home = join(box.root, "home");
    const fallback = join(home, DATA_DIR_NAME);
    const recorded = join(box.root, "recorded");
    await mkdir(fallback, { recursive: true });
    // The shape a build before the split wrote: the document at the root.
    await writeFile(join(fallback, "settings.v1.json"), JSON.stringify({ dataDir: { current: recorded } }), "utf8");
    assert.equal(resolveDataDir({ HOME: home, USERPROFILE: home }), recorded);
  } finally {
    if (previous === undefined) delete process.env.DSH_SE_DATA_DIR;
    else process.env.DSH_SE_DATA_DIR = previous;
    await box.cleanup();
  }
});
