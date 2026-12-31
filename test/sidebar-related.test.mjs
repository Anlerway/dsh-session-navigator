/**
 * Related search results: hovering a session hit shows every official within-session prompt/response
 * match beside it. These tests pin the projection, fixed placement and all presentation states without
 * opening a live session or touching DSH's index.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: [
    "SidebarRelatedPanelView", "sidebarRelatedResultsOf", "sidebarRelatedPanelPlacement",
    "sidebarSearchResultSessionId", "SidebarSearchResult", "SidebarRelatedResults",
  ],
});

const textOf = (node) => {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return textOf(node.children);
};
const collect = (node, match, out = []) => {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) { for (const child of node) collect(child, match, out); return out; }
  if (typeof node !== "object") return out;
  if (match(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, match, out);
  return out;
};
const byClass = (node, name) => collect(node, (element) => String(element.props?.className ?? "").split(" ").includes(name));
const markTexts = (node) => collect(node, (element) => element.type === "mark").map(textOf);
const rect = { left: 280, right: 560, top: 320, bottom: 372 };
const viewport = { width: 1700, height: 1010 };
const match = (field, seq, snippet, highlights = []) => ({ field, seq, time: 1700000000000, snippet, highlights });
const sample = [
  match("prompt", 4, "intro   alpha first question", [{ start: 8, end: 13 }]),
  match("response", 11, "the alpha answer", [{ start: 4, end: 9 }]),
  match("prompt", 4, "duplicate event in another field excerpt", []),
];

// ── Result identity and official match projection ─────────────────────────────────────────────

test("a hovered session hit resolves to its real session, including a session shortcut", () => {
  assert.equal(api.sidebarSearchResultSessionId({ type: "session", id: "s-1" }), "s-1");
  assert.equal(api.sidebarSearchResultSessionId({ type: "node", shortcutKind: "session", targetId: "s-2", revealId: "s-2" }), "s-2");
  assert.equal(api.sidebarSearchResultSessionId({ type: "node", shortcutKind: "session", targetId: "", revealId: "s-legacy" }), "s-legacy");
  for (const value of [{ type: "node", id: "w-1" }, { type: "node", shortcutKind: "folder", targetId: "f-1" }, { type: "session", id: 3 }, null, "s-1"]) {
    assert.equal(api.sidebarSearchResultSessionId(value), "", JSON.stringify(value));
  }
});

test("every usable official prompt/response hit becomes its own jumpable card in relevance order", () => {
  const cards = api.sidebarRelatedResultsOf({ sessionId: "s-1", items: [
    ...sample,
    match("thinking", 22, "reasoning must not appear"),
    match("tool-call", 23, "tool call must not appear"),
    match("title", null, "title has no durable chat position"),
    { ...match("response", 30, "malformed coordinates"), seq: -1 },
    null,
  ] });
  assert.deepEqual(cards.map((card) => [card.field, card.seq, card.jump]), [
    ["prompt", 4, { seq: 4, field: "prompt" }],
    ["response", 11, { seq: 11, field: "response" }],
    ["prompt", 4, { seq: 4, field: "prompt" }],
  ]);
  assert.equal(new Set(cards.map((card) => card.key)).size, 3, "same-event prompt hits keep distinct keys");
  assert.equal(cards[0].snippet, "intro   alpha first question", "raw offsets stay intact for the shared highlighter");
  assert.deepEqual(cards[0].highlights, [{ start: 8, end: 13 }]);
  assert.deepEqual(api.sidebarRelatedResultsOf({ items: [{ ...match("response", 2, "0123456789"), highlights: [
    { start: 0, end: 4 }, { start: -1, end: 2 }, { start: 2, end: 2 }, { start: 4, end: 2 }, { start: 7, end: 11 },
    { start: 1.5, end: 3 }, { start: "2", end: 3 }, { start: 8, end: 10 },
  ] }] })[0].highlights, [{ start: 0, end: 4 }, { start: 8, end: 10 }]);
  assert.deepEqual(api.sidebarRelatedResultsOf(null), []);
  assert.deepEqual(api.sidebarRelatedResultsOf({ items: "not-an-array" }), []);
});

// ── Fixed placement beside the hovered row, inside the viewport ───────────────────────────────

test("the stack opens ten pixels to the right of the hovered hit", () => {
  assert.deepEqual(api.sidebarRelatedPanelPlacement(rect, { width: 380, height: 440 }, viewport), { left: 570, top: 320 });
});

test("placement lifts near the bottom, never covers the right edge, and survives narrow windows", () => {
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ ...rect, top: 900, bottom: 952 }, { width: 380, height: 440 }, viewport), { left: 570, top: 562 });
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ ...rect, left: 1000, right: 1280 }, { width: 380, height: 440 }, viewport), { left: 1290, top: 320 }, "a right-hand row that still leaves room keeps its natural position");
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ ...rect, left: 1600, right: 1880 }, { width: 380, height: 440 }, viewport), { left: 1312, top: 320 });
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ left: 280, right: 560, top: 10, bottom: 62 }, { width: 380, height: 440 }, { width: 500, height: 700 }), { left: 112, top: 10 });
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ left: 280, right: 560, top: 10, bottom: 62 }, { width: 380, height: 440 }, { width: 340, height: 300 }), { left: 8, top: 8 });
});

test("missing geometry falls back to a predictable in-view position", () => {
  assert.deepEqual(api.sidebarRelatedPanelPlacement(null, { width: 380, height: 440 }, viewport), { left: 8, top: 8 });
  assert.deepEqual(api.sidebarRelatedPanelPlacement({ ...rect, right: NaN }, { width: 380, height: 440 }, viewport), { left: 8, top: 8 });
});

test("a short stack near the bottom is placed by its measured height, not the maximum reservation", () => {
  const panelRef = () => {};
  const anchor = { ...rect, top: 900, bottom: 952 };
  const measured = api.SidebarRelatedPanelView({ status: "ready", items: [], sessionId: "s-1", query: "alpha", anchor, viewport, panelHeight: 160, panelRef });
  assert.equal(measured.props.style.top, "842px", "a 160px panel ends 8px above the bottom of a 1010px viewport");
  assert.equal(measured.props.style.left, "570px");
  assert.equal(measured.props.ref, panelRef, "the presentational view hands its host node to the measuring container");
  assert.equal(api.SidebarRelatedPanelView({ status: "ready", items: [], sessionId: "s-1", query: "alpha", anchor, viewport, panelHeight: 600 }).props.style.top, "562px", "measurement never reserves more than the stylesheet's 440px bound");
  assert.equal(api.SidebarRelatedPanelView({ status: "ready", items: [], sessionId: "s-1", query: "alpha", anchor: { ...rect, top: 400, bottom: 452 }, viewport, panelHeight: 160 }).props.style.top, "400px", "a panel that fits still follows its hovered row");
});

// ── Presentation and interaction ──────────────────────────────────────────────────────────────

test("ready cards label user/assistant sources, preserve highlighted excerpts and publish their jump", () => {
  const cards = api.sidebarRelatedResultsOf({ sessionId: "s-1", items: sample.slice(0, 2) });
  const entered = [];
  const left = [];
  const activated = [];
  const panel = api.SidebarRelatedPanelView({
    status: "ready", items: cards, hasMore: false, sessionId: "s-1", query: "alpha", anchor: rect, viewport,
    onPointerEnter: () => entered.push(true), onPointerLeave: () => left.push(true), onActivate: (card) => activated.push(card),
  });
  assert.equal(panel.type, "div");
  const classes = panel.props.className.split(" ");
  assert.equal(classes.includes("se-sbrelated-panel"), true);
  assert.equal(panel.props.role, "region");
  assert.equal(panel.props["aria-label"], "相关结果");
  assert.equal(panel.props["data-se-related-session"], "s-1");
  assert.equal(panel.props.style.left, "570px");
  assert.equal(panel.props.style.top, "320px");
  assert.equal(panel.props.style.width, "380px");
  assert.equal(textOf(byClass(panel, "se-sbrelated-title")), "相关结果");
  assert.equal(textOf(byClass(panel, "se-sbrelated-count")), "2");
  const buttons = byClass(panel, "se-sbrelated-card");
  assert.equal(buttons.length, 2);
  assert.deepEqual(buttons.map((button) => button.props["data-se-related-field"]), ["prompt", "response"]);
  assert.deepEqual(buttons.map((button) => textOf(byClass(button, "se-sbrelated-card-source")[0])), ["提问", "回复"]);
  assert.equal(textOf(byClass(buttons[0], "se-sbrelated-card-snippet")[0]), "intro alpha first question");
  assert.deepEqual(markTexts(byClass(buttons[0], "se-sbrelated-card-snippet")[0]), ["alpha"]);
  assert.deepEqual(markTexts(byClass(buttons[1], "se-sbrelated-card-snippet")[0]), ["alpha"]);
  assert.equal(byClass(panel, "se-sbrelated-state").length, 0, "a complete non-truncated answer has no footer noise");
  panel.props.onPointerEnter();
  panel.props.onPointerLeave();
  assert.deepEqual(entered, [true]);
  assert.deepEqual(left, [true]);
  buttons[1].props.onClick();
  assert.equal(activated.length, 1);
  assert.deepEqual(activated[0].jump, { seq: 11, field: "response" });
  assert.equal(activated[0], cards[1]);
});

test("loading and partial states keep the surface alive while official results arrive", () => {
  const loading = api.SidebarRelatedPanelView({ status: "loading", items: [], sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(textOf(byClass(loading, "se-sbrelated-state")[0]), "正在搜索会话历史…");
  assert.equal(byClass(loading, "se-sbrelated-loadingdot").length, 1);
  assert.equal(byClass(loading, "se-sbrelated-count").length, 0);
  assert.equal(byClass(loading, "se-sbrelated-retry").length, 0);
  const cards = api.sidebarRelatedResultsOf({ items: [sample[0]] });
  const partial = api.SidebarRelatedPanelView({ status: "partial", items: cards, sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(byClass(partial, "se-sbrelated-card").length, 1, "usable partial hits are shown immediately");
  assert.equal(textOf(byClass(partial, "se-sbrelated-state")[0]), "官方索引正在补全，请稍候…");
  const emptyPartial = api.SidebarRelatedPanelView({ status: "partial", items: [], sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(textOf(byClass(emptyPartial, "se-sbrelated-state")[0]), "正在搜索会话历史…");
});

test("empty, capped and failed answers are distinct and a failed request can be retried", () => {
  const empty = api.SidebarRelatedPanelView({ status: "ready", items: [], sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(textOf(byClass(empty, "se-sbrelated-state")[0]), "此会话的正文中没有匹配项");
  assert.equal(byClass(empty, "se-sbrelated-card").length, 0);
  const cards = api.sidebarRelatedResultsOf({ items: sample.slice(0, 2) });
  const capped = api.SidebarRelatedPanelView({ status: "ready", items: cards, hasMore: true, sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(textOf(byClass(capped, "se-sbrelated-state")[0]), "仅显示部分相关结果");
  let retries = 0;
  const failed = api.SidebarRelatedPanelView({ status: "error", items: cards, sessionId: "s-1", query: "alpha", anchor: rect, viewport, onRetry: () => { retries += 1; } });
  assert.equal(byClass(failed, "is-error")[0].props.role, "status");
  assert.equal(textOf(byClass(failed, "is-error")[0]).startsWith("无法加载此会话的相关结果"), true);
  assert.equal(byClass(failed, "se-sbrelated-card").length, 2, "a failed refresh keeps the previously usable cards visible");
  byClass(failed, "se-sbrelated-retry")[0].props.onClick();
  assert.equal(retries, 1);
  const noHandler = api.SidebarRelatedPanelView({ status: "error", items: [], sessionId: "s-1", query: "alpha", anchor: rect, viewport });
  assert.equal(byClass(noHandler, "se-sbrelated-retry").length, 0);
});

test("the stateful container starts in its loading presentation and forwards the session identity", () => {
  const element = api.SidebarRelatedResults({ sessionId: "s-1", query: "alpha", anchor: rect, onActivate() {} });
  assert.equal(element.type, api.SidebarRelatedPanelView);
  assert.equal(element.props.status, "loading");
  assert.equal(element.props.sessionId, "s-1");
  assert.equal(element.props.anchor, rect);
  assert.equal(typeof element.props.onRetry, "function");
});

test("a session search row forwards both hover phases without disturbing keyboard activation", () => {
  const events = [];
  const result = { type: "session", id: "s-1", title: "Alpha notes", dot: "", pinned: false, archived: false, workspaceTitle: "Library" };
  const row = api.SidebarSearchResult({
    result, query: "alpha", activeId: "", onActivate: () => events.push("activate"),
    onPointerEnter: () => events.push("enter"), onPointerLeave: () => events.push("leave"),
  });
  row.props.onPointerEnter();
  row.props.onPointerLeave();
  row.props.onClick();
  assert.deepEqual(events, ["enter", "leave", "activate"]);
  const plain = api.SidebarSearchResult({ result, query: "alpha", activeId: "", onActivate() {} });
  assert.equal(plain.props.onPointerEnter, undefined);
  assert.equal(plain.props.onPointerLeave, undefined);
});

test("related cards are portalled above the sidebar with their own theme-coloured, scrollable surface", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const declarations = (selector) => css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{([^}]*)\\}"))?.[1] ?? "";
  const panel = declarations(".se-sbrelated-panel");
  assert.match(panel, /position:fixed/);
  assert.match(panel, /pointer-events:auto/);
  assert.match(panel, /max-height:440px/);
  assert.match(panel, /var\(--dsw-alias-hovercard-bg/);
  assert.match(declarations(".se-sbrelated-list"), /overflow-y:auto/);
  assert.match(declarations(".se-sbrelated-card"), /border-radius:9px/);
  assert.match(declarations(".se-sbrelated-card:hover"), /--se-related-accent/);
  assert.match(declarations(".se-sbrelated-card[data-se-related-field=\"response\"] .se-sbrelated-card-source"), /state-success-primary/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.se-sbrelated-panel,\.se-sbrelated-loadingdot\{animation:none\}/);
});
