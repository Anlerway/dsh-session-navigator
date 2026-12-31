/**
 * DSH official session-content search: adapter contract, runtime hand-off and HTTP route.
 * The plugin owns no index here: warm-up and index failures are the official service's states.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { CONTENT_FIELDS, DEFAULT_CONTENT_LIMIT, officialSearchAvailable, searchOfficialSessionContent, searchOfficialSessionMatches } from "../src/sources/official-search.js";
import * as runtime from "../src/plugin-runtime.js";
import { libraryRoutes } from "../src/routes/library.js";
import { settingsRoutes } from "../src/routes/settings.js";
import { defaultSettings } from "../src/domain/settings.js";
import { statusFor } from "../src/errors.js";

const capabilities = (overrides = {}) => ({
  enabled: true,
  indexedFields: ["prompt", "response", "tool"],
  maxLimit: 5,
  ...overrides,
});

function officialService({ caps = capabilities(), frames = [], error = null, within = null, withinError = null } = {}) {
  const calls = [];
  const service = {
    calls,
    capabilities() {
      calls.push({ kind: "capabilities" });
      if (caps instanceof Error) throw caps;
      return typeof caps === "function" ? caps() : caps;
    },
    async *stream(query, options) {
      calls.push({ kind: "stream", query, options });
      if (error) throw error;
      for await (const frame of typeof frames === "function" ? frames(query, options) : frames) yield frame;
    },
  };
  if (within) {
    service.searchSession = async (query, options) => {
      calls.push({ kind: "searchSession", query, options });
      if (withinError) throw withinError;
      return within(query, options);
    };
  }
  return service;
}

const hit = (sessionId, snippet = "text", field = "response") => ({ sessionId, match: { field, seq: 1, time: 10, snippet, highlights: [] } });
const settled = (overrides = {}) => ({ type: "done", hasMore: false, complete: true, progress: { state: "settled", counts: { indexed: 2, total: 2 } }, ...overrides });

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.ok(statusFor(code) !== 500 || code === "SESSION_SEARCH_INVALID_CONFIG", `${code} must have its own HTTP status`);
    return true;
  });
}

test("officialSearchAvailable requires a live service indexing both conversation fields", () => {
  assert.equal(officialSearchAvailable(officialService()), true);
  assert.equal(officialSearchAvailable(null), false);
  assert.equal(officialSearchAvailable({}), false);
  assert.equal(officialSearchAvailable({ capabilities: () => capabilities() }), false, "no stream method");
  assert.equal(officialSearchAvailable({ stream() {} }), false, "no capabilities method");
  assert.equal(officialSearchAvailable({ stream: true, capabilities: () => capabilities() }), false);
  assert.equal(officialSearchAvailable({ stream() {}, capabilities: "caps" }), false);
  assert.equal(officialSearchAvailable({ stream() {}, capabilities: () => { throw new Error("not ready"); } }), false);
  for (const [caps, label] of [
    [null, "null capabilities"],
    [capabilities({ enabled: false }), "disabled"],
    [capabilities({ enabled: "yes" }), "enabled must be strictly true"],
    [capabilities({ indexedFields: ["prompt"] }), "user messages alone are not enough"],
    [capabilities({ indexedFields: ["response"] }), "assistant messages alone are not enough"],
    [capabilities({ indexedFields: "prompt,response" }), "fields must be a list"],
    [capabilities({ indexedFields: undefined }), "fields must be present"],
    [capabilities({ maxLimit: 0 }), "zero maxLimit"],
    [capabilities({ maxLimit: -1 }), "negative maxLimit"],
    [capabilities({ maxLimit: 1.5 }), "fractional maxLimit"],
    [capabilities({ maxLimit: Infinity }), "non-finite maxLimit"],
    [capabilities({ maxLimit: "5" }), "string maxLimit"],
  ]) assert.equal(officialSearchAvailable(officialService({ caps })), false, label);
});

test("invalid queries and unavailable services fail with official codes before streaming", async () => {
  let touched = false;
  let streamed = false;
  const poisoned = { capabilities() { touched = true; throw new Error("not ready"); }, stream() { streamed = true; throw new Error("must not stream"); } };
  for (const raw of ["", "   \n\t", null, undefined, 42, ["needle"], "bad\0needle"]) {
    await rejectsCode(searchOfficialSessionContent(poisoned, raw), "SESSION_SEARCH_INVALID_QUERY");
  }
  assert.equal(touched, false);
  await rejectsCode(searchOfficialSessionContent(null, "needle"), "SESSION_SEARCH_DISABLED");
  await rejectsCode(searchOfficialSessionContent(poisoned, "needle"), "SESSION_SEARCH_DISABLED");
  await rejectsCode(searchOfficialSessionContent(officialService({ caps: capabilities({ enabled: false }) }), "needle"), "SESSION_SEARCH_DISABLED");
  assert.equal(streamed, false, "no unavailable service is streamed");
});

test("the official query trims text, requests only prompt/response and keeps official result semantics", async () => {
  const service = officialService({ frames: (query, options) => {
    query.includeSessionIds.push("mutation");
    options.signal?.throwIfAborted();
    return [
      { type: "matches", items: [
        { sessionId: "s1", title: "one", match: { field: "response", seq: 3, time: 10, snippet: "one snippet", highlights: [{ start: 0, end: 3 }] } },
        hit("s2", "two snippet", "prompt"),
      ] },
      { type: "matches", items: [hit("s3", "third")] },
      settled({ hasMore: true }),
      { type: "matches", items: [hit("after-done", "must not be read")] },
    ];
  } });
  const includeSessionIds = ["s1", "s2"];
  const signal = new AbortController().signal;
  const result = await searchOfficialSessionContent(service, "  needle  ", { limit: "2", includeSessionIds, signal, continuation: true });
  assert.deepEqual(includeSessionIds, ["s1", "s2"], "caller's id list is copied, not mutated");
  const stream = service.calls.find((call) => call.kind === "stream");
  assert.deepEqual(stream.query, { query: "needle", fields: ["prompt", "response"], limit: 2, includeSessionIds: ["s1", "s2", "mutation"] });
  assert.equal(stream.options.signal, signal);
  assert.equal(stream.options.continuation, true);
  assert.equal(stream.options.preferContentExcerpt, true);
  assert.deepEqual(CONTENT_FIELDS, ["prompt", "response"]);
  assert.deepEqual(result, {
    items: [
      { sessionId: "s1", title: "one", match: { field: "response", seq: 3, time: 10, snippet: "one snippet", highlights: [{ start: 0, end: 3 }] } },
      hit("s2", "two snippet", "prompt"),
    ],
    hasMore: true,
    complete: true,
    progress: { state: "settled", counts: { indexed: 2, total: 2 } },
  }, "official hits are untouched and there is no plugin-invented count or readiness field");
  assert.equal("count" in result.items[0].match, false);
});

test("limit defaults to the adapter ceiling capped by maxLimit, and invalid explicit limits are rejected", async () => {
  for (const [maxLimit, expected] of [[5, 5], [500, DEFAULT_CONTENT_LIMIT], [200, 200]]) {
    const service = officialService({ caps: capabilities({ maxLimit }), frames: [settled()] });
    await searchOfficialSessionContent(service, "needle", { includeSessionIds: "not-a-list" });
    const query = service.calls.find((call) => call.kind === "stream").query;
    assert.equal(query.limit, expected);
    assert.equal("includeSessionIds" in query, false);
  }
  for (const limit of [0, -1, 1.5, 6, "0", "six", "-2", "1.5", NaN, Infinity]) {
    const service = officialService({ frames: [settled()] });
    await rejectsCode(searchOfficialSessionContent(service, "needle", { limit }), "SESSION_SEARCH_INVALID_LIMIT");
    assert.equal(service.calls.some((call) => call.kind === "stream"), false, `limit ${String(limit)} must not reach DSH`);
  }
  for (const limit of [undefined, null, "", "1", 1]) {
    const service = officialService({ frames: [settled()] });
    await searchOfficialSessionContent(service, "needle", { limit });
    assert.equal(service.calls.find((call) => call.kind === "stream").query.limit, limit === undefined || limit === null || limit === "" ? 5 : 1);
  }
  const plain = officialService({ frames: [settled()] });
  await searchOfficialSessionContent(plain, "needle");
  assert.deepEqual(plain.calls.find((call) => call.kind === "stream").options, { preferContentExcerpt: true }, "no signal or continuation option is invented");
});

test("only an incomplete indexing answer asks the caller to poll again", async () => {
  const indexing = { state: "indexing", counts: { indexed: 2, total: 9 } };
  const partial = await searchOfficialSessionContent(officialService({ frames: [
    { type: "matches", items: [hit("s1", "partial hit")] },
    { type: "done", hasMore: true, complete: false, progress: indexing },
  ] }), "needle");
  assert.deepEqual(partial, { items: [hit("s1", "partial hit")], hasMore: true, complete: false, progress: indexing });
  const uncounted = await searchOfficialSessionContent(officialService({ frames: [
    { type: "done", hasMore: false, complete: false, progress: { state: "indexing" } },
  ] }), "needle");
  assert.equal(uncounted.complete, false);
  assert.deepEqual(uncounted.progress, { state: "indexing" });
  assert.deepEqual(uncounted.items, []);
  const noProgress = await searchOfficialSessionContent(officialService({ frames: [settled({ progress: undefined })] }), "needle");
  assert.equal(noProgress.complete, true);
  assert.equal(noProgress.progress, null);
});

test("failed or unexplained incomplete answers become SESSION_SEARCH_INDEX_FAILED", async () => {
  const cases = [
    ["reported failed while incomplete", { type: "done", hasMore: false, complete: false, progress: { state: "failed" } }],
    ["reported failed even when marked complete", { type: "done", hasMore: false, complete: true, progress: { state: "failed" } }],
    ["settled without complete", settled({ complete: false })],
    ["incomplete without progress", settled({ complete: false, progress: undefined })],
    ["complete is only true when strictly boolean true", settled({ complete: "yes" })],
    ["stream ended without done", null],
  ];
  for (const [label, terminal] of cases) {
    const frames = [{ type: "matches", items: [hit("s1")] }];
    if (terminal) frames.push(terminal);
    await rejectsCode(searchOfficialSessionContent(officialService({ frames }), "needle"), "SESSION_SEARCH_INDEX_FAILED");
  }
});

test("official stream errors keep their code; uncoded failures are wrapped", async () => {
  for (const code of ["SESSION_SEARCH_ABORTED", "SESSION_SEARCH_CLOSED", "SESSION_SEARCH_INDEX_FAILED", "SESSION_SEARCH_SOURCE_UNAVAILABLE", "SESSION_SEARCH_CUSTOM_FUTURE"]) {
    const boom = Object.assign(new Error("official search failed"), { code });
    const service = officialService({ error: boom });
    await assert.rejects(searchOfficialSessionContent(service, "needle"), (error) => {
      assert.equal(error, boom);
      assert.equal(error.code, code);
      return true;
    });
    assert.equal(service.calls.filter((call) => call.kind === "stream").length, 1);
  }
  for (const error of [new Error("socket broke"), { code: "", message: "empty code" }, "failure"]) {
    const service = officialService({ error });
    await rejectsCode(searchOfficialSessionContent(service, "needle"), "SESSION_SEARCH_INDEX_FAILED");
  }
});

test("official error codes map to distinct actionable HTTP statuses", () => {
  const expected = {
    SESSION_SEARCH_ABORTED: 408,
    SESSION_SEARCH_CLOSED: 503,
    SESSION_SEARCH_DISABLED: 503,
    SESSION_SEARCH_INDEX_FAILED: 503,
    SESSION_SEARCH_SOURCE_UNAVAILABLE: 503,
    SESSION_SEARCH_INVALID_CONFIG: 500,
    SESSION_SEARCH_INVALID_FILTER: 400,
    SESSION_SEARCH_INVALID_LIMIT: 400,
    SESSION_SEARCH_INVALID_QUERY: 400,
    SESSION_SEARCH_SESSION_NOT_FOUND: 404,
  };
  for (const [code, status] of Object.entries(expected)) assert.equal(statusFor(code), status, code);
});

// ── Plugin runtime and the HTTP route ───────────────────────────────────────

function runtimeApi(service) {
  const observed = { snapshots: [] };
  return { observed, api: {
    sessionSearch: service,
    reader: { async snapshot(options) { observed.snapshots.push(options); return { sessions: [{ id: "s1" }, { id: "s2" }] }; } },
  } };
}

test("searchSessionContent uses only DSH and forwards snapshot ids, limit, signal and continuation", async () => {
  let release;
  const signal = new AbortController().signal;
  const service = officialService({ frames: async function* (query, options) {
    await new Promise((resolve) => { release = resolve; });
    assert.equal(query.query, "needle");
    assert.deepEqual(query.includeSessionIds, ["s1", "s2"]);
    assert.equal(query.limit, 2);
    assert.equal(options.signal, signal);
    assert.equal(options.continuation, true);
    yield { type: "matches", items: [hit("s2", "official answer")] };
    yield settled();
  } });
  const { api, observed } = runtimeApi(service);
  const pending = runtime.searchSessionContent(api, "  needle  ", { limit: "2", signal, continuation: true });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  release();
  const result = await pending;
  assert.deepEqual(result, { items: [hit("s2", "official answer")], hasMore: false, complete: true, progress: { state: "settled", counts: { indexed: 2, total: 2 } } });
  assert.deepEqual(observed.snapshots, [{}]);
  assert.equal(typeof runtime.createIndexBuilder, "undefined");
});

test("runtime refuses invalid queries and missing capability without reading sessions", async () => {
  const service = officialService();
  const { api, observed } = runtimeApi(service);
  await rejectsCode(runtime.searchSessionContent(api, " "), "SESSION_SEARCH_INVALID_QUERY");
  await rejectsCode(runtime.searchSessionContent({ ...api, sessionSearch: null }, "needle"), "SESSION_SEARCH_DISABLED");
  await rejectsCode(runtime.searchSessionContent({ ...api, sessionSearch: officialService({ caps: capabilities({ enabled: false }) }) }, "needle"), "SESSION_SEARCH_DISABLED");
  assert.deepEqual(observed.snapshots, []);
  assert.equal(service.calls.some((call) => call.kind === "stream"), false);
});

test("GET /search/content forwards the request and retired index-management routes stay gone", async () => {
  const signal = new AbortController().signal;
  const service = officialService({ frames: [settled({ hasMore: false })] });
  const { api, observed } = runtimeApi(service);
  const params = new URLSearchParams("q=%20needle%20&limit=2&continuation=1");
  const result = await libraryRoutes["GET /search/content"](api, { signal }, null, params);
  assert.deepEqual(result, { items: [], hasMore: false, complete: true, progress: { state: "settled", counts: { indexed: 2, total: 2 } } });
  assert.deepEqual(observed.snapshots, [{}]);
  const stream = service.calls.find((call) => call.kind === "stream");
  assert.deepEqual(stream.query, { query: "needle", fields: ["prompt", "response"], limit: 2, includeSessionIds: ["s1", "s2"] });
  assert.equal(stream.options.signal, signal);
  assert.equal(stream.options.continuation, true);
  await rejectsCode(libraryRoutes["GET /search/content"](api, {}, null, new URLSearchParams()), "SESSION_SEARCH_INVALID_QUERY");
  for (const removed of ["GET /search/index", "POST /search/index/rebuild", "POST /search/index/clear"]) {
    assert.equal(libraryRoutes[removed], undefined, removed + " was removed");
  }
});

// ── Within-session related results ─────────────────────────────────────────

const withinHit = (field, seq, snippet, highlights = []) => ({
  field, seq, time: 100 + seq, snippet, highlights,
});

test("within-session search validates its query and requires the optional official method", async () => {
  for (const raw of ["", "   \n\t", null, undefined, 42, ["needle"], "bad\0needle"]) {
    await rejectsCode(searchOfficialSessionMatches(officialService({ within: async () => { throw new Error("must not call"); } }), "s1", raw), "SESSION_SEARCH_INVALID_QUERY");
  }
  const streamOnly = officialService();
  await rejectsCode(searchOfficialSessionMatches(streamOnly, "s1", "needle"), "SESSION_SEARCH_DISABLED");
  const disabled = officialService({ caps: capabilities({ enabled: false }), within: async () => { throw new Error("must not call"); } });
  await rejectsCode(searchOfficialSessionMatches(disabled, "s1", "needle"), "SESSION_SEARCH_DISABLED");
  const missingField = officialService({ caps: capabilities({ indexedFields: ["prompt", "tool"] }), within: async () => { throw new Error("must not call"); } });
  await rejectsCode(searchOfficialSessionMatches(missingField, "s1", "needle"), "SESSION_SEARCH_DISABLED");
  assert.equal(disabled.calls.some((call) => call.kind === "searchSession"), false);
});

test("within-session search requests all prompt/response matches with official relevance and highlights", async () => {
  const items = [
    withinHit("response", 9, "first related answer", [{ start: 0, end: 5 }]),
    withinHit("prompt", 2, "earlier user question", [{ start: 8, end: 16 }]),
    withinHit("response", 9, "same reply has another matched field"),
  ];
  const signal = new AbortController().signal;
  const service = officialService({ within: async () => ({ sessionId: "s1", cwd: "C:/work", items, hasMore: true, complete: true }) });
  const result = await searchOfficialSessionMatches(service, "s1", "  needle  ", { signal, limit: "3" });
  assert.deepEqual(service.calls.find((call) => call.kind === "searchSession"), {
    kind: "searchSession", query: { sessionId: "s1", query: "needle", fields: ["prompt", "response"], limit: 3 }, options: { signal },
  });
  assert.deepEqual(result, { sessionId: "s1", cwd: "C:/work", items, hasMore: true, complete: true });
  assert.notEqual(result.items, items, "result list is copied before handing it to HTTP callers");
  const plain = officialService({ within: async () => ({ sessionId: "s2", items: [], hasMore: false, complete: false }) });
  assert.deepEqual(await searchOfficialSessionMatches(plain, "s2", "needle"), { sessionId: "s2", items: [], hasMore: false, complete: false });
  assert.equal(plain.calls.find((call) => call.kind === "searchSession").options, undefined, "no stream options are passed to searchSession");
});

test("within-session search validates ids and limits, preserves official errors and wraps invalid answers", async () => {
  for (const sessionId of ["", "   ", null, 12, "s\0bad"]) {
    await rejectsCode(searchOfficialSessionMatches(officialService({ within: async () => ({ items: [] }) }), sessionId, "needle"), "SESSION_SEARCH_SESSION_NOT_FOUND");
  }
  for (const limit of [0, -1, 1.5, 6, "six"]) {
    let called = false;
    const service = officialService({ within: async () => { called = true; return { items: [] }; } });
    await rejectsCode(searchOfficialSessionMatches(service, "s1", "needle", { limit }), "SESSION_SEARCH_INVALID_LIMIT");
    assert.equal(called, false, `limit ${String(limit)} must not reach DSH`);
  }
  const boom = Object.assign(new Error("session is not indexed"), { code: "SESSION_SEARCH_SESSION_NOT_FOUND" });
  const failed = officialService({ within: async () => ({}), withinError: boom });
  await assert.rejects(searchOfficialSessionMatches(failed, "s1", "needle"), (error) => error === boom);
  for (const malformed of [null, {}, { items: "not-a-list" }]) {
    await rejectsCode(searchOfficialSessionMatches(officialService({ within: async () => malformed }), "s1", "needle"), "SESSION_SEARCH_INDEX_FAILED");
  }
  const uncoded = officialService({ within: async () => ({}), withinError: new Error("socket closed") });
  await rejectsCode(searchOfficialSessionMatches(uncoded, "s1", "needle"), "SESSION_SEARCH_INDEX_FAILED");
});

test("searchSessionWithin checks visible-session membership before calling DSH", async () => {
  const items = [withinHit("prompt", 1, "official related prompt")];
  const service = officialService({ within: async () => ({ sessionId: "s2", items, hasMore: false, complete: true }) });
  const { api, observed } = runtimeApi(service);
  const signal = new AbortController().signal;
  assert.deepEqual(await runtime.searchSessionWithin(api, "s2", " needle ", { limit: "1", signal }), { sessionId: "s2", items, hasMore: false, complete: true });
  assert.deepEqual(observed.snapshots, [{}]);
  const call = service.calls.find((entry) => entry.kind === "searchSession");
  assert.deepEqual(call.query, { sessionId: "s2", query: "needle", fields: ["prompt", "response"], limit: 1 });
  assert.deepEqual(call.options, { signal });
  for (const bad of ["missing", "", null, " s1 "]) {
    await rejectsCode(runtime.searchSessionWithin(api, bad, "needle"), "SESSION_SEARCH_SESSION_NOT_FOUND");
  }
  await rejectsCode(runtime.searchSessionWithin({ ...api, sessionSearch: officialService() }, "s2", "needle"), "SESSION_SEARCH_DISABLED");
  const before = observed.snapshots.length;
  await rejectsCode(runtime.searchSessionWithin(api, "s2", " "), "SESSION_SEARCH_INVALID_QUERY");
  await rejectsCode(runtime.searchSessionWithin({ ...api, sessionSearch: officialService({ caps: capabilities({ enabled: false }) }) }, "s2", "needle"), "SESSION_SEARCH_DISABLED");
  assert.equal(observed.snapshots.length, before, "invalid queries and unavailable services do not read sessions");
});

test("GET /search/session forwards the visible session, query, limit and signal", async () => {
  const signal = new AbortController().signal;
  const items = [withinHit("response", 4, "answer hit", [{ start: 0, end: 6 }])];
  const service = officialService({ within: async () => ({ sessionId: "s1", items, hasMore: false, complete: false }) });
  const { api, observed } = runtimeApi(service);
  const params = new URLSearchParams("sessionId=s1&q=%20needle%20&limit=2");
  assert.deepEqual(await libraryRoutes["GET /search/session"](api, { signal }, null, params), { sessionId: "s1", items, hasMore: false, complete: false });
  assert.deepEqual(observed.snapshots, [{}]);
  const call = service.calls.find((entry) => entry.kind === "searchSession");
  assert.deepEqual(call.query, { sessionId: "s1", query: "needle", fields: ["prompt", "response"], limit: 2 });
  assert.deepEqual(call.options, { signal });
  await rejectsCode(libraryRoutes["GET /search/session"](api, {}, null, new URLSearchParams("sessionId=s3&q=needle")), "SESSION_SEARCH_SESSION_NOT_FOUND");
  await rejectsCode(libraryRoutes["GET /search/session"](api, {}, null, new URLSearchParams("sessionId=s1")), "SESSION_SEARCH_INVALID_QUERY");
});

test("the HTTP layer reports official search failures with mapped statuses", async () => {
  const service = officialService({ error: Object.assign(new Error("closed"), { code: "SESSION_SEARCH_CLOSED" }) });
  const { api } = runtimeApi(service);
  await assert.rejects(libraryRoutes["GET /search/content"](api, {}, null, new URLSearchParams("q=needle")), (error) => {
    assert.equal(error.code, "SESSION_SEARCH_CLOSED");
    assert.equal(statusFor(error.code), 503);
    return true;
  });
});

test("a settings write removes the retired search group already persisted on disk", async () => {
  const stored = {
    ...defaultSettings(),
    search: { indexIdle: true, officialIndex: false },
    revision: 2,
  };
  const api = {
    documents: {
      settings: {
        async mutate(change) {
          change(stored);
          stored.revision += 1;
          return stored;
        },
      },
    },
  };
  const result = await settingsRoutes["PUT /settings"](api, {
    body: { shell: { modal: { dim: 0.2 } } },
  });
  assert.equal("search" in stored, false);
  assert.equal("search" in result.settings, false);
  assert.equal(stored.shell.modal.dim, 0.2);
  assert.equal(result.revision, 3);
});
