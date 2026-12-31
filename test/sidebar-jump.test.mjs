/**
 * Sidebar content hits can land on the exact chat message the official index matched. The
 * service stays private to the chat UI, so these tests pin the seq-to-node mapping and the
 * loading/reveal/highlight lifecycle without opening a live session.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FIXED_NODES } from "../src/constants.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: [
    "sidebarJumpPositionOf", "sidebarJumpNodeKey", "sidebarJumpLookupOf", "sidebarJumpToMatch",
    "sidebarContentHitOf", "sidebarSearchResultsOf",
  ],
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeNode(attributes = {}) {
  const attrs = new Map(Object.entries(attributes));
  const node = {
    parentElement: null,
    events: [],
    scrollCalls: [],
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    hasAttribute(name) { return attrs.has(name); },
    appendChild(child) { child.parentElement = node; return child; },
    scrollIntoView(options) { node.scrollCalls.push(options); },
    dispatchEvent(event) {
      node.events.push({ type: event.type, bubbles: event.bubbles });
      if (event.type === "beforematch") node.removeAttribute("hidden");
      return true;
    },
  };
  return node;
}

function fakeDocument(nodes, getNodes = () => nodes) {
  return {
    selectors: [],
    querySelectorAll(selector) {
      this.selectors.push(selector);
      return getNodes();
    },
  };
}

const append = (event) => ({ seq: event.seq, type: event.type, surfaceOp: "append", data: event.data });
const promptEvent = (seq, id = "m-1") => append({ seq, type: "user/message", data: { id, content: [] } });
const responseEvent = (seq, turn = 2, step = 3) => append({ seq, type: "assistant/message", data: { turn, step, message: { id: "a-" + seq } } });

// ── Durable seq to chat node mapping ──────────────────────────────────────────────────────────

test("only official content fields with a usable durable seq become jump positions", () => {
  assert.deepEqual(api.sidebarJumpPositionOf({ field: "prompt", seq: 7 }), { seq: 7, field: "prompt" });
  assert.deepEqual(api.sidebarJumpPositionOf({ match: { field: "response", seq: 22, snippet: "x" } }), { seq: 22, field: "response" });
  for (const bad of [null, undefined, {}, { field: "title", seq: 3 }, { field: "prompt" }, { field: "prompt", seq: -1 },
    { field: "prompt", seq: 1.5 }, { field: "prompt", seq: "3" }, { field: "prompt", seq: NaN }, { field: "tags", seq: 3 }]) {
    assert.equal(api.sidebarJumpPositionOf(bad), null, JSON.stringify(bad));
  }
});

test("prompt and response map to the official stable chat node keys", () => {
  assert.equal(api.sidebarJumpNodeKey(promptEvent(7, "m-1"), "prompt"), "13:input-messagem-1");
  assert.equal(api.sidebarJumpNodeKey({ type: "user/message", seq: 8, data: { id: 42 } }, "prompt"), "13:input-message42", "older append events without an explicit surfaceOp remain mappable");
  assert.equal(api.sidebarJumpNodeKey(responseEvent(22, 2, 3), "response"), "14:assistant-step2:3");
  assert.equal(api.sidebarJumpNodeKey({ type: "assistant/message", seq: 23, data: { turn: 0, step: 0 } }, "response"), "", "assistant rows require explicit append");
});

test("wrong event kinds, replacement surfaces and unusable coordinates never invent a row", () => {
  assert.equal(api.sidebarJumpNodeKey(responseEvent(22), "prompt"), "");
  assert.equal(api.sidebarJumpNodeKey(promptEvent(7), "response"), "");
  assert.equal(api.sidebarJumpNodeKey(promptEvent(7), "title"), "");
  assert.equal(api.sidebarJumpNodeKey({ ...promptEvent(7), surfaceOp: "replace" }, "prompt"), "");
  assert.equal(api.sidebarJumpNodeKey({ ...promptEvent(7), surfaceOp: "remove" }, "prompt"), "");
  assert.equal(api.sidebarJumpNodeKey({ ...promptEvent(7), data: { id: "m-1", source: { kind: "compact-checkpoint" } } }, "prompt"), "");
  assert.equal(api.sidebarJumpNodeKey({ ...promptEvent(7), data: {} }, "prompt"), "");
  assert.equal(api.sidebarJumpNodeKey({ ...responseEvent(22), surfaceOp: "replace" }, "response"), "");
  for (const data of [{}, { turn: 2 }, { turn: -1, step: 0 }, { turn: 1.5, step: 0 }, { turn: "2", step: "3" }]) {
    assert.equal(api.sidebarJumpNodeKey({ ...responseEvent(22), data }, "response"), "", JSON.stringify(data));
  }
  assert.equal(api.sidebarJumpNodeKey(null, "prompt"), "");
});

// ── Search rows retain the position without replacing tag/note evidence ──────────────────────

function dataFixture() {
  const root = FIXED_NODES.root;
  return {
    tree: {
      nodes: {
        [root]: { id: root, parent: "" },
        [FIXED_NODES.all]: { id: FIXED_NODES.all, kind: "all", fixed: true, parent: root },
        [FIXED_NODES.trash]: { id: FIXED_NODES.trash, kind: "trash", fixed: true, parent: root },
        "w-other": { id: "w-other", type: "workspace", kind: "workspace", name: "Other", path: "C:\\other", workspaceId: "other", homeWorkspaceId: "other", parent: root, accepts: {} },
      },
      children: { [root]: ["w-other"], [FIXED_NODES.all]: [], [FIXED_NODES.trash]: [], "w-other": [] },
    },
    sessions: [
      { id: "s-alpha", title: "Alpha notes", home: "w-other", workspaceTitle: "Other", activityAt: 5_000_000, tags: ["launch", "later"] },
      { id: "s-body", title: "Beta notes", home: "w-other", workspaceTitle: "Other", activityAt: 4_000_000 },
      { id: "s-plain", title: "Plain launch notes", home: "w-other", workspaceTitle: "Other", activityAt: 3_000_000 },
    ],
  };
}

function searchRows(contentItems) {
  return api.sidebarSearchResultsOf({
    data: dataFixture(), dshStatuses: null, query: "launch", layout: "list", archive: "hide", openIds: new Set(), now: 10_000_000, contentItems,
  });
}

test("only content rows carry jump targets; tag and title rows open their session without a message location", () => {
  const rows = searchRows([
    { sessionId: "s-alpha", match: { field: "response", seq: 22, snippet: "launch reply", highlights: [] } },
    { sessionId: "s-body", match: { field: "prompt", seq: 8, snippet: "launch question", highlights: [] } },
  ]);
  assert.deepEqual(rows.map((row) => row.id).sort(), ["s-alpha", "s-alpha", "s-body", "s-plain"]);
  const tag = rows.find((row) => row.id === "s-alpha" && row.field === "tags");
  const alpha = rows.find((row) => row.id === "s-alpha" && row.contentMatch === true);
  const body = rows.find((row) => row.id === "s-body" && row.contentMatch === true);
  const plain = rows.find((row) => row.id === "s-plain");
  assert.equal(tag.snippet, "launch", "the tag row shows only its own matching evidence");
  assert.equal(tag.contentMatch, undefined);
  assert.equal(tag.jump, undefined, "a tag hit must not jump to its session's separate body hit");
  assert.equal(Object.hasOwn(tag, "jump"), false);
  assert.equal(alpha.field, "response");
  assert.equal(alpha.contentMatch, true);
  assert.deepEqual(alpha.jump, { seq: 22, field: "response" });
  assert.equal(body.field, "prompt");
  assert.equal(body.contentMatch, true);
  assert.deepEqual(body.jump, { seq: 8, field: "prompt" });
  assert.equal(plain.field, undefined);
  assert.equal(plain.jump, undefined, "a title-only row has nowhere to jump");
  assert.equal(rows.filter((row) => row.id === "s-body").length, 1);
});

test("an invalid official seq does not leak a partial jump target", () => {
  const row = api.sidebarContentHitOf({
    sessionId: "s-body", match: { field: "prompt", seq: "eight", snippet: "launch question", highlights: [] },
  }, dataFixture().sessions[1], "launch");
  assert.equal(row.id, "s-body");
  assert.equal(row.jump, undefined);
  assert.equal(Object.hasOwn(row, "jump"), false);
});

// ── Waiting for the binding/history, revealing and scrolling ─────────────────────────────────

function bindingFixture(entries, state) {
  const session = {
    loads: [],
    getSnapshot: () => ({ ...state.snapshot }),
    loadThrough(seq) {
      session.loads.push(seq);
      return state.load(seq, entries, (patch) => Object.assign(state.snapshot, patch));
    },
  };
  return { session, eventSource: { getSnapshot: () => ({ entries: entries.slice() }) } };
}

test("assistant hits scroll the reply row, not the reasoning row sharing its node key, without expanding folds", async () => {
  const key = "14:assistant-step2:3";
  const reply = fakeNode({ "data-chat-node-key": key, "data-chat-group-part": "response" });
  const reasoning = fakeNode({ "data-chat-node-key": key, "data-chat-group-part": "reasoning" });
  const inner = fakeNode({ hidden: "until-found" });
  const outer = fakeNode({ hidden: "until-found", "data-step-process": "" });
  inner.appendChild(reasoning);
  outer.appendChild(inner);
  const conversation = fakeNode({ "data-conversation-session": "s-chat" });
  conversation.appendChild(outer);
  conversation.appendChild(reply);
  const wrongTarget = fakeNode({ "data-chat-node-key": key, "data-chat-group-part": "response" });
  const wrongConversation = fakeNode({ "data-conversation-session": "s-previous" });
  wrongConversation.appendChild(wrongTarget);
  const dom = fakeDocument([wrongTarget, reasoning, reply]);
  const entries = [];
  const state = { snapshot: { openState: "open", hasMore: true, loadingOlder: false, historyLoadStatus: "idle" } };
  let attempts = 0;
  state.load = async (seq, list, patch) => {
    attempts += 1;
    assert.equal(seq, 22);
    if (attempts === 1) return; // an ordinary older page owns the load: resolve softly, retry later
    await delay(10);
    list.unshift({ type: "event", event: responseEvent(22) });
    patch({ hasMore: false });
  };
  const binding = bindingFixture(entries, state);
  let exposedAt = Date.now() + 10;
  const service = {
    binding(id) {
      assert.equal(id, "s-chat");
      return Date.now() < exposedAt ? undefined : binding;
    },
  };
  const ok = await api.sidebarJumpToMatch({
    service, sessionId: "s-chat", position: { seq: 22, field: "response" }, document: dom, pollMs: 2, timeoutMs: 800, highlightMs: 25,
  });
  assert.equal(ok, true);
  assert.deepEqual(binding.session.loads, [22, 22], "the public loader is retried after a soft no-progress resolution");
  assert.deepEqual(reply.scrollCalls, [{ block: "center", inline: "nearest" }]);
  assert.equal(reply.getAttribute("data-se-jump-highlight"), "1");
  assert.equal(reply.events.length, 0, "the visible reply is scrolled directly, with no synthetic find event");
  assert.deepEqual(reasoning.scrollCalls, [], "the reasoning row has the same node key but is not the indexed response");
  assert.equal(reasoning.getAttribute("data-se-jump-highlight"), null);
  assert.deepEqual(reasoning.events, [], "jumping to a reply never dispatches beforematch on reasoning");
  assert.equal(outer.getAttribute("hidden"), "until-found", "the folded process stays folded");
  assert.equal(inner.getAttribute("hidden"), "until-found");
  assert.deepEqual(outer.events, []);
  assert.deepEqual(inner.events, []);
  assert.deepEqual(dom.selectors, ["[data-chat-node-key]"], "one lookup on the visible conversation, no reveal polling");
  await delay(45);
  assert.equal(reply.getAttribute("data-se-jump-highlight"), null);
  assert.equal(reply.scrollCalls.length, 1);
  assert.deepEqual(wrongTarget.scrollCalls, [], "the same node key in the conversation being switched away from is ignored");
});

test("a response hit never falls back to a reasoning row when no reply row exists", async () => {
  const key = "14:assistant-step2:3";
  const reasoning = fakeNode({ "data-chat-node-key": key, "data-chat-group-part": "reasoning" });
  const outer = fakeNode({ hidden: "until-found", "data-step-process": "" });
  outer.appendChild(reasoning);
  const conversation = fakeNode({ "data-conversation-session": "s-chat" });
  conversation.appendChild(outer);
  const entries = [{ type: "event", event: responseEvent(22) }];
  const state = { snapshot: { openState: "open", hasMore: false }, load: () => { throw new Error("must not load"); } };
  const ok = await api.sidebarJumpToMatch({
    service: { binding: () => bindingFixture(entries, state) }, sessionId: "s-chat", position: { seq: 22, field: "response" },
    document: fakeDocument([reasoning]), pollMs: 2, timeoutMs: 15, highlightMs: 0,
  });
  assert.equal(ok, false);
  assert.deepEqual(reasoning.scrollCalls, []);
  assert.deepEqual(reasoning.events, []);
  assert.equal(reasoning.getAttribute("data-se-jump-highlight"), null);
  assert.equal(outer.getAttribute("hidden"), "until-found");
});

test("already loaded append events jump directly without an older-history request", async () => {
  const target = fakeNode({ "data-chat-node-key": "13:input-messagem-1" });
  const conversation = fakeNode({ "data-conversation-session": "s-chat" });
  conversation.appendChild(target);
  const dom = fakeDocument([target]);
  const entries = [{ type: "event", event: promptEvent(7) }];
  const state = { snapshot: { openState: "open", hasMore: true }, load: () => { throw new Error("must not load"); } };
  const binding = bindingFixture(entries, state);
  const ok = await api.sidebarJumpToMatch({
    service: { binding: () => binding }, sessionId: "s-chat", position: { seq: 7, field: "prompt" }, document: dom, pollMs: 2, timeoutMs: 100, highlightMs: 0,
  });
  assert.equal(ok, true);
  assert.deepEqual(binding.session.loads, []);
  assert.deepEqual(target.scrollCalls, [{ block: "center", inline: "nearest" }]);
  assert.equal(target.events.length, 0, "an already visible row needs no beforematch");
});

test("a durable event that cannot be displayed fails fast without loading or scrolling", async () => {
  const entry = { type: "event", event: { ...responseEvent(22), surfaceOp: "replace" } };
  const entries = [entry];
  const target = fakeNode({ "data-chat-node-key": "14:assistant-step2:3" });
  const state = { snapshot: { openState: "open", hasMore: true }, load: () => { throw new Error("must not load"); } };
  const binding = bindingFixture(entries, state);
  assert.deepEqual(api.sidebarJumpLookupOf(binding, { seq: 22, field: "response" }), { found: true, key: "" });
  assert.deepEqual(api.sidebarJumpLookupOf(binding, { seq: 23, field: "response" }), { found: false, key: "" });
  const ok = await api.sidebarJumpToMatch({
    service: { binding: () => binding }, sessionId: "s-chat", position: { seq: 22, field: "response" },
    document: fakeDocument([target]), pollMs: 2, timeoutMs: 100, highlightMs: 0,
  });
  assert.equal(ok, false);
  assert.deepEqual(binding.session.loads, []);
  assert.deepEqual(target.scrollCalls, []);
});

test("a stale jump stops polling and never scrolls; missing services fail softly", async () => {
  const target = fakeNode({ "data-chat-node-key": "13:input-messagem-1" });
  const entries = [{ type: "event", event: promptEvent(7) }];
  const state = { snapshot: { openState: "open", hasMore: false }, load: () => { throw new Error("must not load"); } };
  const binding = bindingFixture(entries, state);
  const stale = await api.sidebarJumpToMatch({
    service: { binding: () => binding }, sessionId: "s-chat", position: { seq: 7, field: "prompt" },
    document: fakeDocument([target]), isCurrent: () => false, pollMs: 2, timeoutMs: 50, highlightMs: 0,
  });
  assert.equal(stale, false);
  assert.deepEqual(target.scrollCalls, []);
  const absent = await api.sidebarJumpToMatch({ service: null, sessionId: "s-chat", position: { seq: 7, field: "prompt" }, document: fakeDocument([target]), timeoutMs: 5, pollMs: 1 });
  assert.equal(absent, false);
  const throwing = await api.sidebarJumpToMatch({ service: { binding() { throw new Error("not injected"); } }, sessionId: "s-chat", position: { seq: 7, field: "prompt" }, document: fakeDocument([target]), timeoutMs: 8, pollMs: 1 });
  assert.equal(throwing, false);
  assert.deepEqual(target.scrollCalls, []);
});

test("a missing DOM row times out without marking anything", async () => {
  const dom = fakeDocument([]);
  const entries = [{ type: "event", event: promptEvent(7) }];
  const state = { snapshot: { openState: "open", hasMore: false }, load: () => { throw new Error("must not load"); } };
  const ok = await api.sidebarJumpToMatch({
    service: { binding: () => bindingFixture(entries, state) }, sessionId: "s-chat", position: { seq: 7, field: "prompt" }, document: dom, pollMs: 2, timeoutMs: 15, highlightMs: 0,
  });
  assert.equal(ok, false);
  assert.equal(dom.selectors.length > 0, true);
});

// ── Wiring, styling and the localized miss notice ────────────────────────────────────────────

test("the click path forwards the saved position, cancels old jumps, and the UI has a pulse style and miss notice", () => {
  const swap = readFileSync(new URL("../src/client/24d-sidebar-swap.js", import.meta.url), "utf8");
  assert.match(swap, /openSession\(sessionId, result\.jump \?\? null\)/);
  assert.match(swap, /const generation = \+\+jumpGenerationRef\.current;/);
  assert.match(swap, /jumpGenerationRef\.current \+= 1/);
  assert.match(swap, /service: serviceOf\("sessions"\), sessionId: id, position, isCurrent: stillCurrent/);
  assert.match(swap, /setHint\(T\("sidebar\.jumpToMatchFailed"\)\)/);
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.match(css, /\[data-se-jump-highlight\]\{[^}]*animation:se-session-jump-pulse/);
  assert.match(css, /@keyframes se-session-jump-pulse/);
  const manifest = JSON.parse(readFileSync(new URL("../src/client/manifest.json", import.meta.url), "utf8"));
  const files = (Array.isArray(manifest) ? manifest : manifest.fragments ?? manifest.files ?? []).map((entry) => entry.file);
  assert.ok(files.indexOf("24d3-session-jump.js") > files.indexOf("24d2-sidebar-search.js"));
  assert.ok(files.indexOf("24d3-session-jump.js") < files.indexOf("24d-sidebar-swap.js"));
  for (const code of ["en", "zh", "zh-hant", "ja", "ko", "de", "fr", "es", "pt", "ru"]) {
    const dict = JSON.parse(readFileSync(new URL("../assets/i18n/" + code + ".json", import.meta.url), "utf8"));
    assert.ok(dict.panel["sidebar.jumpToMatchFailed"].trim().length > 0, code);
  }
  assert.equal(JSON.parse(readFileSync(new URL("../assets/i18n/zh.json", import.meta.url), "utf8")).panel["sidebar.jumpToMatchFailed"], "未能定位到该会话中的匹配位置");
});
