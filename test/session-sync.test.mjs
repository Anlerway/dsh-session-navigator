/**
 * Pushing DSH's own changes to the panel: what an event costs and what it
 * carries. One reply must not become four repaints, a badge flip must not become
 * a reload, a settled turn must not become a filesystem walk.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createSessionSync } from "../src/host/session-sync.js";

/** A context that records listeners so a test can emit at them by name. */
function fakeContext() {
  const handlers = new Map();
  const options = new Map();
  return {
    handlers,
    options,
    on(name, handler, settings) {
      if (settings !== undefined) options.set(name, settings);
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
      return () => {
        const current = handlers.get(name) ?? [];
        const at = current.indexOf(handler);
        if (at >= 0) current.splice(at, 1);
      };
    },
    emit(name, ...args) {
      for (const handler of [...(handlers.get(name) ?? [])]) handler(...args);
    },
    count() {
      let total = 0;
      for (const list of handlers.values()) total += list.length;
      return total;
    },
  };
}

test("kernel listeners are registered globally, so no dispatch filter hides them", () => {
  // A carrier filters listeners (untagged contexts pass, scoped ones only for
  // their branch), and a registration that was silently filtered looks exactly
  // like "the panel never updates", so every listener asks to be admitted.
  const ctx = fakeContext();
  createSessionSync({
    ctx,
    bridge: fakeBridge(),
    reader: fakeReader(),
    runningIds: () => new Set(),
    debounceMs: 0,
  });
  for (const name of ["session/created", "session/disposed", "agent/created", "agent/disposed", "agent/status", "session/event"]) {
    assert.deepEqual(ctx.options.get(name), { global: true }, name);
  }
});

test("a context that refuses the options overload still gets its listeners", () => {
  // Older Cordis took two arguments; asking for a global registration must not
  // cost the subscription when the engine cannot honour it.
  const ctx = fakeContext();
  const plain = ctx.on.bind(ctx);
  ctx.on = (name, handler, settings) => {
    if (settings !== undefined) throw new TypeError("too many arguments");
    return plain(name, handler);
  };
  const sync = createSessionSync({
    ctx,
    bridge: fakeBridge(),
    reader: fakeReader(),
    runningIds: () => new Set(),
    debounceMs: 0,
  });
  assert.equal(ctx.count(), 6);
  ctx.emit("session/created", {});
  assert.equal(sync.pending?.reason, "created");
});

/** A bridge that records what the Host published. */
function fakeBridge(listeners = 1) {
  return {
    listeners,
    published: [],
    publish(kind, payload) {
      this.published.push({ kind, payload });
    },
  };
}

/** A reader that counts invalidations. */
function fakeReader() {
  return {
    invalidations: 0,
    invalidate() {
      this.invalidations += 1;
    },
  };
}

/** A sync with a debounce long enough that only `flush()` answers it. */
const start = (overrides = {}) => {
  const ctx = fakeContext();
  const bridge = fakeBridge();
  const reader = fakeReader();
  const sync = createSessionSync({
    ctx,
    bridge,
    reader,
    runningIds: () => new Set(["session-live"]),
    debounceMs: 1_000_000,
    ...overrides,
  });
  return { ctx, bridge, reader, sync };
};

test("all six kernel events are listened to, and disposing withdraws them", () => {
  const { ctx, sync } = start();
  assert.equal(ctx.count(), 6);
  assert.deepEqual([...ctx.handlers.keys()].sort(), [
    "agent/created",
    "agent/disposed",
    "agent/status",
    "session/created",
    "session/disposed",
    "session/event",
  ]);
  sync.dispose();
  assert.equal(ctx.count(), 0);
});

test("a new session is structural: the header cache is dropped and the panel reloads", () => {
  const { ctx, bridge, reader, sync } = start();
  ctx.emit("session/created", { id: "session-new" });
  const result = sync.flush();
  assert.equal(result.reason, "created");
  assert.equal(result.refresh, true);
  assert.equal(result.structural, true);
  assert.equal(result.published, true);
  assert.equal(reader.invalidations, 1, "a changed session set invalidates the walk");
  assert.deepEqual(bridge.published, [
    {
      kind: "sessions-changed",
      payload: {
        reason: "created",
        reasons: ["created"],
        refresh: true,
        structural: true,
        cosmetic: false,
        running: ["session-live"],
      },
    },
  ]);
});

test("a status flip is cosmetic: the running set travels, nothing is read", () => {
  const { ctx, bridge, reader, sync } = start();
  ctx.emit("agent/status", { status: "running" });
  const result = sync.flush();
  assert.equal(result.reason, "running");
  assert.equal(result.cosmetic, true, "a badge flip must not trigger a reload");
  assert.equal(result.refresh, false);
  assert.equal(result.structural, false);
  assert.equal(reader.invalidations, 0);
  assert.deepEqual(bridge.published[0].payload.running, ["session-live"]);
});

test("an agent going idle is named idle: content, but through the cache", () => {
  const { ctx, reader, sync } = start();
  ctx.emit("agent/status", { status: "idle" });
  const result = sync.flush();
  assert.equal(result.reason, "idle");
  // The last-activity time and the statistics come from the log, which only
  // settles once the turn is over, so the badge patch alone cannot tell them
  // apart; both are keyed by size+mtime, so the reload needs no walk.
  assert.equal(result.cosmetic, false, "the row's facts changed");
  assert.equal(result.refresh, false, "a cached reload is enough");
  assert.equal(result.structural, false, "the session set did not change");
  assert.equal(reader.invalidations, 0);
});

test("one turn is one reply: several events collapse into a single batch", () => {
  const { ctx, bridge, sync } = start();
  ctx.emit("session/event", {}, { type: "user/message" });
  ctx.emit("session/event", {}, { type: "turn/start" });
  ctx.emit("agent/status", { status: "running" });
  ctx.emit("session/event", {}, { type: "turn/end" });
  const result = sync.flush();
  assert.equal(bridge.published.length, 1, "four events, one publish");
  assert.equal(result.reason, "message", "the batch is named by the event that started it");
  assert.deepEqual(result.reasons, ["message", "turn", "running"]);
  assert.equal(result.cosmetic, false, "turn/end inside the batch needs the reload");
  assert.equal(result.refresh, false, "but not a walk: the caches invalidate themselves");
  assert.equal(bridge.published.length, 1);
  assert.equal(sync.flush(), null, "nothing was recorded twice");
});

test("turn/start alone is not worth a reload, turn/end alone is", () => {
  const first = start();
  first.ctx.emit("session/event", {}, { type: "turn/start" });
  const started = first.sync.flush();
  assert.equal(started.cosmetic, true);
  assert.equal(started.refresh, false);

  const second = start();
  second.ctx.emit("session/event", {}, { type: "turn/end" });
  const settled = second.sync.flush();
  assert.equal(settled.cosmetic, false);
  assert.equal(settled.refresh, false, "the log settled; the caches follow it");
});

test("a badge flip folded into a settled turn is not cosmetic", () => {
  // The running set and the log both moved inside one debounce window. Answering
  // that with a badge patch alone would leave the finished turn unpainted.
  const { ctx, sync } = start();
  ctx.emit("agent/status", { status: "running" });
  ctx.emit("session/event", {}, { type: "turn/end" });
  const result = sync.flush();
  assert.equal(result.reasons.includes("running"), true);
  assert.equal(result.cosmetic, false);
});

test("a structural batch always asks for the walk, whatever else is in it", () => {
  const { ctx, reader, sync } = start();
  ctx.emit("agent/status", { status: "running" });
  ctx.emit("session/created", { id: "session-new" });
  const result = sync.flush();
  assert.equal(result.refresh, true);
  assert.equal(result.structural, true);
  assert.equal(result.cosmetic, false);
  assert.equal(reader.invalidations, 1);
});

test("a title reloads uncached after the projection write and changes no session set", () => {
  const { ctx, reader, sync } = start();
  ctx.emit("session/event", {}, { type: "session/title" });
  const result = sync.flush();
  assert.equal(result.reason, "title");
  // The title lives in DSH's write-behind projection cache. Without dropping the
  // reader's short-lived header cache a forced reload still returns the old title.
  assert.equal(result.cosmetic, false);
  assert.equal(result.refresh, true);
  assert.equal(result.structural, false);
  assert.equal(reader.invalidations, 1);
});

/** A projection write the test settles explicitly, like DSH's write-behind timer. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test("a native rename is not announced until its projection snapshot has been written", async () => {
  const flush = deferred();
  const calls = [];
  const session = { id: "session-live", title: "Renamed in DSH" };
  const { ctx, bridge, reader, sync } = start({
    flushProjection: (id, snapshot) => {
      calls.push([id, snapshot]);
      return flush.promise;
    },
  });
  ctx.emit("session/event", session, { type: "session/title", seq: 7 });
  assert.deepEqual(calls, [["session-live", session]]);
  assert.equal(sync.pending, null, "the title is not queued for an early reply");
  assert.equal(sync.flush(), null);
  assert.equal(bridge.published.length, 0);
  assert.equal(reader.invalidations, 0);

  flush.resolve();
  await flush.promise;
  await Promise.resolve();
  const result = sync.flush();
  assert.equal(result.reason, "title");
  assert.equal(result.refresh, true);
  assert.equal(result.structural, false);
  assert.equal(result.cosmetic, false);
  assert.equal(reader.invalidations, 1);
  assert.equal(bridge.published.length, 1);
  sync.dispose();
});

test("other events do not wait on a title projection write", async () => {
  const flush = deferred();
  const { ctx, bridge, reader, sync } = start({ flushProjection: () => flush.promise });
  ctx.emit("session/event", { id: "session-live" }, { type: "session/title" });
  ctx.emit("session/event", {}, { type: "turn/end" });
  const settled = sync.flush();
  assert.equal(settled.reason, "turn");
  assert.equal(settled.refresh, false);
  assert.equal(bridge.published.length, 1);
  assert.equal(reader.invalidations, 0);

  flush.resolve();
  await flush.promise;
  await Promise.resolve();
  const title = sync.flush();
  assert.equal(title.reason, "title");
  assert.equal(title.refresh, true);
  assert.equal(bridge.published.length, 2);
  assert.equal(reader.invalidations, 1);
  sync.dispose();
});

test("a failed projection write is logged and still announces the committed title", async () => {
  const lines = [];
  const { ctx, bridge, reader, sync } = start({
    flushProjection: () => Promise.reject(new Error("disk full")),
    log: (level, message) => lines.push([level, message]),
  });
  ctx.emit("session/event", { id: "session-live" }, { type: "session/title" });
  await new Promise((done) => setImmediate(done));
  const result = sync.flush();
  assert.equal(result.reason, "title");
  assert.equal(result.refresh, true);
  assert.equal(result.published, true);
  assert.equal(reader.invalidations, 1);
  assert.equal(bridge.published.length, 1);
  assert.deepEqual(lines, [["warn", "session sync: title projection flush failed: disk full"]]);
  sync.dispose();
});

test("a title write that settles after dispose publishes nothing", async () => {
  const flush = deferred();
  const { ctx, bridge, reader, sync } = start({ flushProjection: () => flush.promise });
  ctx.emit("session/event", { id: "session-live" }, { type: "session/title" });
  sync.dispose();
  flush.resolve();
  await flush.promise;
  await Promise.resolve();
  assert.equal(sync.flush(), null);
  assert.equal(bridge.published.length, 0);
  assert.equal(reader.invalidations, 0);
});

test("an event outside the vocabulary is ignored instead of waking the panel", () => {
  const { ctx, sync } = start();
  ctx.emit("session/event", {}, { type: "assistant/message" });
  ctx.emit("session/event", {}, {});
  ctx.emit("session/event", {});
  assert.equal(sync.pending, null);
  assert.equal(sync.flush(), null);
});

test("an event is published even with no stream listener", () => {
  // A zero listener count means "no EventSource right now", not "nobody cares":
  // the poll fallback reads the same ring buffer, and it is what keeps a panel
  // that lost its stream in step with DSH.
  const bridge = fakeBridge(0);
  const { ctx, sync } = start({ bridge });
  ctx.emit("session/created", { id: "session-new" });
  const result = sync.flush();
  assert.equal(result.published, true);
  assert.equal(bridge.published.length, 1);
  assert.equal(bridge.published[0].kind, "sessions-changed");
  assert.equal(bridge.listeners, 0);
});

test("a bridge that throws is reported, not propagated into the event loop", () => {
  const bridge = {
    listeners: 1,
    publish() {
      throw new Error("stream closed");
    },
  };
  const lines = [];
  const { ctx, sync } = start({ bridge, log: (level, message) => lines.push([level, message]) });
  ctx.emit("session/created", { id: "session-new" });
  const result = sync.flush();
  assert.equal(result.published, false);
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], "warn");
});

test("a throwing runningIds degrades to an empty set instead of failing the batch", () => {
  const { ctx, sync } = start({
    runningIds: () => {
      throw new Error("registry gone");
    },
  });
  ctx.emit("agent/status", { status: "running" });
  assert.deepEqual(sync.flush().running, []);
});

test("after dispose no event is recorded and no timer survives", () => {
  const { ctx, sync } = start();
  sync.dispose();
  ctx.emit("session/created", { id: "session-new" });
  assert.equal(sync.pending, null);
  assert.equal(sync.flush(), null);
  assert.equal(sync.disposed, true);
  sync.dispose();
});

test("a context without the event bus still yields a working, inert sync", () => {
  const sync = createSessionSync({ ctx: {}, bridge: fakeBridge(), debounceMs: 1_000_000 });
  assert.equal(sync.flush(), null);
  sync.dispose();
});
