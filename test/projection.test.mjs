/**
 * DSH writes a rename to its projection cache behind the event log. The host bridge flushes that cache
 * before it announces a title, and neither an older build without the cache nor a failed write may
 * turn a rename that already succeeded into a failed request or silence its update.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { flushSessionProjection } from "../src/host/projection.js";

const context = (services) => ({
  get(name) {
    return services[name];
  },
});

test("a title event's own session is written, even when the registry cannot resolve it", async () => {
  const written = [];
  const snapshot = { id: "s-1", readonlyView: () => ({ getStates: () => ({ title: "new" }) }) };
  const ctx = context({
    sessionProjectionCache: {
      async write(session) {
        written.push(session);
      },
    },
    sessions: {
      get() {
        throw new Error("the event already carries the session");
      },
    },
  });
  await flushSessionProjection(ctx, "s-1", snapshot);
  assert.deepEqual(written, [snapshot]);
});

test("without an event snapshot the projection writer resolves the session by id", async () => {
  const written = [];
  const snapshot = { id: "s-2" };
  const ctx = context({
    sessionProjectionCache: {
      async write(session) {
        written.push(session);
      },
    },
    sessions: {
      get(id) {
        return id === "s-2" ? snapshot : null;
      },
    },
  });
  await flushSessionProjection(ctx, "s-2");
  assert.deepEqual(written, [snapshot]);
});

test("a lean build or a missing session is a quiet no-op", async () => {
  let writes = 0;
  const cache = {
    write() {
      writes += 1;
    },
  };
  await flushSessionProjection(context({}), "s-1");
  await flushSessionProjection(context({ sessionProjectionCache: cache }), "s-1");
  await flushSessionProjection(context({ sessionProjectionCache: cache, sessions: { get: () => null } }), "s-1");
  assert.equal(writes, 0);
});

test("a failed or unavailable cache never rejects the rename that already reached the log", async () => {
  const snapshot = { id: "s-1" };
  await flushSessionProjection(context({
    sessionProjectionCache: {
      async write() {
        throw new Error("disk full");
      },
    },
  }), "s-1", snapshot);
  await flushSessionProjection(context({
    sessionProjectionCache: {
      write() {
        throw new Error("writer unavailable");
      },
    },
  }), "s-1", snapshot);
  await flushSessionProjection(context({
    get() {
      throw new Error("service not active");
    },
  }), "s-1", snapshot);
});
