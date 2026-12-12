/**
 * The artifact check: lib/client.js must rebuild byte-for-byte from src/client/, so a
 * forgotten rebuild is a red test instead of a user finding a missing panel. The
 * rebuild is scripts/build-client.mjs --check: asserted here is its exit code.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FRAGMENT_DIR = fileURLToPath(new URL("../src/client/", import.meta.url));
const BUNDLE = fileURLToPath(new URL("../lib/client.js", import.meta.url));

test("the bundle on disk is reproducible from src/client", () => {
  const run = spawnSync(process.execPath, ["scripts/build-client.mjs", "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(
    run.status,
    0,
    `build-client --check failed\n${run.stdout ?? ""}${run.stderr ?? ""}`,
  );
});

test("the bundle keeps the module-loader contract the host loads it by", () => {
  const head = readFileSync(BUNDLE, "utf8").slice(0, 4000);
  assert.match(head, /^\/\/ GENERATED FILE/, "the product announces itself as generated");
  assert.match(
    head,
    /window\.__ModuleLoader__\.load\(\{\s*id:\s*"dsh-session-navigator"/,
    "the host finds the plugin by this exact call",
  );
  assert.match(head, /factory:/, "the factory is what the loader executes");
});

test("the manifest lists every fragment and nothing else", () => {
  const manifest = JSON.parse(readFileSync(FRAGMENT_DIR + "manifest.json", "utf8"));
  assert.ok(Array.isArray(manifest) && manifest.length >= 8, "the bundle stays split");

  const listed = new Set(manifest.map((entry) => entry.file));
  const onDisk = readdirSync(FRAGMENT_DIR).filter((name) => name.endsWith(".js"));
  const missing = onDisk.filter((name) => !listed.has(name));
  const stray = [...listed].filter((name) => !onDisk.includes(name));

  assert.deepEqual(missing, [], "a fragment nobody listed would be dropped from the product");
  assert.deepEqual(stray, [], "a listed file that does not exist would break the build");
});

test("no fragment outgrows the 2,000-line split budget", () => {
  const manifest = JSON.parse(readFileSync(FRAGMENT_DIR + "manifest.json", "utf8"));
  for (const entry of manifest) {
    const lines = readFileSync(FRAGMENT_DIR + entry.file, "utf8").split("\n").length - 1;
    assert.ok(lines <= 2000, `${entry.file} is ${lines} lines`);
  }
});
