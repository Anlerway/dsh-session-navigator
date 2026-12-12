/**
 * Tests for the projection-cache read and its size + mtime reuse key: an untouched file must
 * not be read again, and *any* change must be noticed — the same-length, restored-mtime
 * second write below only passes for a reader that trusts the key.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PROJCACHE_VERSION,
  clearProjcacheCache,
  readProjcache,
  readProjcacheFile,
} from "../src/sources/projcache.js";

async function tempDir() {
  return await mkdtemp(join(tmpdir(), "se-projcache-"));
}

/** A fixed stamp, so a restored mtime is byte-identical rather than "close". */
const STAMP = new Date(1_700_000_000_000);

/** Write one cache file whose projected title is `title`, stamped `STAMP`; returns the bytes written. */
async function writeRecord(path, title, stamp = STAMP) {
  const text = JSON.stringify({
    version: PROJCACHE_VERSION,
    record: {
      identity: { createdAt: 1_000, cwd: "/work" },
      rows: { title: { seq: 1, val: title } },
    },
  });
  await writeFile(path, text);
  await utimes(path, stamp, stamp);
  return Buffer.byteLength(text);
}

/** The facts a plain read of one file would produce, used as the oracle. */
async function oracleFacts(path) {
  const entry = await readProjcacheFile(path);
  return entry?.facts ?? null;
}

test("reads every record in a directory, keyed by session id", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    await writeRecord(join(dir, "s-1.json"), "first");
    await writeRecord(join(dir, "s-2.json"), "second");
    // Not a cache record: a stray file must be skipped, not thrown over.
    await writeFile(join(dir, "notes.txt"), "ignore me");
    const listing = await readProjcache(dir);
    assert.deepEqual([...listing.keys()].sort(), ["s-1", "s-2"]);
    assert.equal(listing.get("s-1").version, PROJCACHE_VERSION);
    assert.equal(listing.get("s-1").facts.title, "first");
    assert.deepEqual(listing.get("s-2").facts, await oracleFacts(join(dir, "s-2.json")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a directory that does not exist is an empty listing", async () => {
  clearProjcacheCache();
  const listing = await readProjcache(join(tmpdir(), "se-projcache-absent", "nothing-here"));
  assert.equal(listing.size, 0);
});

test("a rewritten file is read again", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    const file = join(dir, "s-1.json");
    await writeRecord(file, "first");
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "first");
    // "first" and "other" are the same length: only the mtime can betray the rewrite,
    // and DSH bumps it on every write.
    const size = await writeRecord(file, "other", new Date(1_700_000_100_000));
    const info = await stat(file);
    assert.equal(info.size, size);
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "other");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unchanged file is served from memory, not read again", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    const file = join(dir, "s-1.json");
    const size = await writeRecord(file, "first");
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "first");
    await writeRecord(file, "other");
    // Same length and same mtime as the version already in memory, so a reader that stats
    // first sees nothing to do — the whole point of the cache — while the file itself really
    // did change, so the next process (or the next clear) reads "other".
    assert.equal((await stat(file)).size, size);
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "first");
    assert.equal((await oracleFacts(file)).title, "other");
    clearProjcacheCache();
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "other");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a deleted record leaves the listing and the memory", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    const file = join(dir, "s-1.json");
    await writeRecord(file, "first");
    assert.equal((await readProjcache(dir)).size, 1);
    await unlink(file);
    assert.equal((await readProjcache(dir)).size, 0);
    // Recreated after being deleted: the entry has to come back, not stay pruned.
    await writeRecord(file, "again");
    assert.equal((await readProjcache(dir)).get("s-1").facts.title, "again");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a listing wider than the read window keeps its order and loses nothing", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    const count = 40;
    for (let at = 0; at < count; at += 1) {
      const n = String(at).padStart(2, "0");
      await writeRecord(join(dir, "s-" + n + ".json"), "t-" + n);
    }
    const first = await readProjcache(dir);
    assert.equal(first.size, count);
    // The reads run a few at a time, so a worker that overwrites the wrong slot would show
    // up here as one row wearing another row's facts.
    for (const id of first.keys()) assert.equal(first.get(id).facts.title, "t-" + id.slice(2), id);
    clearProjcacheCache();
    const second = await readProjcache(dir);
    assert.deepEqual([...second.keys()], [...first.keys()], "two reads of one directory list it the same way");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a future-schema or broken file degrades to no facts", async () => {
  const dir = await tempDir();
  try {
    clearProjcacheCache();
    await writeFile(join(dir, "s-broken.json"), "{ not json");
    await writeFile(join(dir, "s-future.json"), JSON.stringify({ version: PROJCACHE_VERSION + 1, record: {} }));
    const listing = await readProjcache(dir);
    assert.equal(listing.size, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
