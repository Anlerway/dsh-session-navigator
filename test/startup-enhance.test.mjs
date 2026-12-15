/**
 * Startup enhancement is a Host policy, not a second window: a hidden warm helper exists only while the wallpaper
 * switch has an actually applied picture, the enhancement opt-out is still on, and the Electron component is ready.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createStartupEnhance, startupEnhanceEligible } from "../src/host/startup-enhance.js";

const picture = { id: "applied", title: "Applied", type: "video", kind: "video", source: "scene", posterModified: 1, modified: 2 };

/** A settings document plus just enough of the wallpaper engine API to have one applied wallpaper. */
function fixture(settings, options = {}) {
  let current = settings;
  const calls = { prewarm: 0, retain: [], status: 0 };
  const api = {
    dataDir: options.dataDir ?? "",
    documents: { settings: { read: async () => current } },
    wallpaperEngine: {
      snapshot: async () => ({
        available: options.engineAvailable !== false,
        items: options.items ?? [picture],
        activeId: options.activeId ?? picture.id,
      }),
    },
    wallpaperRuntime: { status: async () => ({ installed: true }) },
    get detachedOpen() {
      return options.running === true;
    },
    get detachedPending() {
      return options.pending === true;
    },
    get detached() {
      calls.controllerReads = (calls.controllerReads ?? 0) + 1;
      return {
        prewarm: async () => {
          calls.prewarm += 1;
          options.running = true;
        },
        retain: (enabled) => calls.retain.push(enabled),
      };
    },
    component: {
      status: async () => {
        calls.status += 1;
        return { phase: options.phase ?? "ready" };
      },
    },
  };
  return { api, calls, set: (next) => (current = next) };
}

const applied = (extra = {}) => ({ wallpaper: { enabled: true, mode: "engine", engineEnabled: true, startupEnhance: true, ...extra } });

test("an applied engine wallpaper is required, in addition to both switches", async () => {
  const f = fixture(applied());
  assert.equal(await startupEnhanceEligible(f.api), true);
  for (const bad of [
    applied({ enabled: false }),
    applied({ startupEnhance: false }),
    applied({ engineEnabled: false }),
    applied({ mode: "custom" }),
    applied({ engineId: "we-0000000000000000" }),
  ]) {
    f.set(bad);
    assert.equal(await startupEnhanceEligible(f.api), false, JSON.stringify(bad.wallpaper));
  }
  f.set(applied());
  const absent = fixture(applied(), { engineAvailable: false });
  assert.equal(await startupEnhanceEligible(absent.api), false, "a missing Wallpaper Engine library is not an applied wallpaper");
  const empty = fixture(applied({ engineId: "" }), { activeId: "", items: [] });
  assert.equal(await startupEnhanceEligible(empty.api), false, "an empty library is not an applied wallpaper");
});

test("a custom wallpaper counts only when its stored file actually exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-startup-enhance-"));
  try {
    const custom = (file) => ({ wallpaper: { enabled: true, mode: "custom", startupEnhance: true, custom: file } });
    const missing = fixture(custom("wallpaper.png"), { dataDir: dir });
    assert.equal(await startupEnhanceEligible(missing.api), false);
    await mkdir(join(dir, "wallpaper"), { recursive: true });
    await writeFile(join(dir, "wallpaper", "wallpaper.png"), "picture");
    assert.equal(await startupEnhanceEligible(missing.api), true);
    missing.set(custom("../secrets.png"));
    assert.equal(await startupEnhanceEligible(missing.api), false, "a path outside the wallpaper slot never counts");
    missing.set({ wallpaper: { ...custom("wallpaper.png").wallpaper, startupEnhance: false } });
    assert.equal(await startupEnhanceEligible(missing.api), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("startup prewarms only when eligible and the component is ready", async () => {
  const f = fixture({ wallpaper: { enabled: true, startupEnhance: true } });
  const enhance = createStartupEnhance(f.api);
  await enhance.sync();
  assert.equal(f.calls.prewarm, 0, "no applied wallpaper: no process, not even a controller");
  assert.equal(f.calls.controllerReads ?? 0, 0);
  assert.equal(f.calls.status, 0);
  assert.deepEqual(f.calls.retain, []);

  f.set(applied());
  await enhance.sync();
  assert.equal(f.calls.prewarm, 1, "applied wallpaper + both switches on starts one hidden warmup");
  assert.equal(f.calls.status, 1);
  await enhance.sync();
  assert.equal(f.calls.prewarm, 2, "the controller itself coalesces repeat prewarm requests onto the one helper");
});

test("an uninstalled or not-yet-ready Electron component suppresses warmup", async () => {
  const f = fixture(applied(), { phase: "absent" });
  const enhance = createStartupEnhance(f.api);
  await enhance.sync();
  assert.equal(f.calls.prewarm, 0);
  assert.equal(f.calls.status, 1);
});

test("a hidden warmup still starting or waiting for a retry is released before it has a live child", async () => {
  for (const reason of ["starting", "waiting for retry"]) {
    const f = fixture(applied(), { running: false, pending: true });
    const enhance = createStartupEnhance(f.api);
    await enhance.sync();
    assert.equal(f.calls.prewarm, 1, reason);
    assert.deepEqual(f.calls.retain, []);
    f.set(applied({ startupEnhance: false }));
    await enhance.sync();
    assert.deepEqual(f.calls.retain, [false], `${reason}: disabling enhancement releases the pending warmup`);
  }
});

test("turning either eligibility off releases a warm or retained helper, without touching a hidden controller that is not running", async () => {
  const f = fixture(applied(), { running: false });
  const enhance = createStartupEnhance(f.api);
  await enhance.sync();
  assert.equal(f.calls.prewarm, 1);
  assert.equal(f.calls.retain.length, 0, "starting a warmup does not immediately release it");
  f.set(applied({ enabled: false }));
  await enhance.sync();
  assert.deepEqual(f.calls.retain, [false], "wallpaper master off releases the hidden warmup/standby renderer");
  f.set(applied({ startupEnhance: false }));
  await enhance.sync();
  assert.deepEqual(f.calls.retain, [false, false], "enhancement off also releases it");
});

test("a quick change is reconciled again, so a prewarm started from an older read is released by the newest state", async () => {
  let releaseFirst;
  let reads = 0;
  const order = [];
  const api = {
    documents: {
      settings: {
        read: () => {
          reads += 1;
          if (reads === 1) return new Promise((resolve) => (releaseFirst = resolve));
          return { wallpaper: { enabled: true, mode: "engine", engineEnabled: true, startupEnhance: false } };
        },
      },
    },
    wallpaperEngine: { snapshot: async () => ({ available: true, items: [picture], activeId: picture.id }) },
    component: { status: async () => ({ phase: "ready" }) },
    detachedOpen: true,
    detached: { prewarm: async () => order.push("prewarm"), retain: (enabled) => order.push(`retain:${enabled}`) },
  };
  const enhance = createStartupEnhance(api);
  const first = enhance.sync();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = enhance.sync();
  releaseFirst(applied());
  await Promise.all([first, second]);
  assert.equal(reads, 2, "the second pass rereads settings written while the first was in flight");
  assert.deepEqual(order, ["prewarm", "retain:false"], "the newest state, enhancement off, releases the warmup the older read started");
});

test("a failed check is logged without dropping a change queued behind it", async () => {
  let release;
  let reads = 0;
  let failSnapshot = true;
  const calls = { prewarm: 0 };
  const logs = [];
  const api = {
    documents: {
      settings: {
        read: () => {
          reads += 1;
          if (reads === 1) return new Promise((resolve) => (release = resolve));
          return { wallpaper: { enabled: true, mode: "engine", engineEnabled: true, startupEnhance: true } };
        },
      },
    },
    wallpaperEngine: {
      snapshot: async () => {
        if (failSnapshot) {
          failSnapshot = false;
          throw new Error("library busy");
        }
        return { available: true, items: [picture], activeId: picture.id };
      },
    },
    component: { status: async () => ({ phase: "ready" }) },
    detachedOpen: false,
    detached: { prewarm: async () => (calls.prewarm += 1), retain() {} },
  };
  const enhance = createStartupEnhance(api, { log: (level, message) => logs.push(`${level}:${message}`) });
  const first = enhance.sync();
  const second = enhance.sync();
  release(applied());
  await Promise.all([first, second]);
  assert.equal(reads, 2);
  assert.equal(calls.prewarm, 1, "the queued reconcile still ran after the earlier failure");
  assert.deepEqual(logs, ["warn:startup enhancement: library busy"]);
});

test("a dispose during an in-flight check cannot start or stop anything afterwards", async () => {
  let release;
  const calls = { prewarm: 0, retain: 0 };
  const api = {
    documents: { settings: { read: () => new Promise((resolve) => (release = resolve)) } },
    wallpaperEngine: { snapshot: async () => ({ available: true, items: [picture], activeId: picture.id }) },
    component: { status: async () => ({ phase: "ready" }) },
    detachedOpen: true,
    detached: { prewarm: async () => (calls.prewarm += 1), retain: () => (calls.retain += 1) },
  };
  const enhance = createStartupEnhance(api);
  const pending = enhance.sync();
  await new Promise((resolve) => setTimeout(resolve, 5));
  enhance.dispose();
  release(applied());
  await pending;
  assert.deepEqual(calls, { prewarm: 0, retain: 0 });
  await enhance.sync();
  assert.equal(calls.prewarm, 0, "a disposed coordinator stays inert");
});

test("a migration suppresses checks already in flight and resumes warmup once it finishes", async () => {
  let release;
  let reads = 0;
  let prewarms = 0;
  const api = {
    migration: null,
    documents: {
      settings: {
        read: () => {
          reads += 1;
          if (reads === 1) return new Promise((resolve) => (release = resolve));
          return applied();
        },
      },
    },
    wallpaperEngine: { snapshot: async () => ({ available: true, items: [picture], activeId: picture.id }) },
    component: { status: async () => ({ phase: "ready" }) },
    detachedOpen: false,
    detached: { prewarm: async () => (prewarms += 1), retain() {} },
  };
  const enhance = createStartupEnhance(api);
  const inFlight = enhance.sync();
  await new Promise((resolve) => setTimeout(resolve, 5));
  api.migration = { target: "next", startedAt: Date.now() };
  const queued = enhance.sync();
  release(applied());
  await Promise.all([inFlight, queued]);
  assert.equal(reads, 1, "the in-flight check stops before reading further or prewarming");
  assert.equal(prewarms, 0);
  await enhance.sync();
  assert.equal(prewarms, 0, "the migration lock blocks fresh checks too");
  api.migration = null;
  await enhance.sync();
  assert.equal(prewarms, 1, "warmup runs again after the migration releases its lock");
});
