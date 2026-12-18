/**
 * The recent-session strip (issue #4): DSH's conversation header grows one row of the sessions last used, the way
 * a browser lines up its tabs. What the host owns is the two live hooks and the open call; what this plugin owns is
 * which sessions qualify, and that the row draws nothing while its switch is off.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = ["stripRows", "stripPrefs", "RecentStrip", "openedTabs", "closeOpenedTab", "stripStateOf", "stripTab"];

const DOM = {
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, textContent: "" }),
  head: { appendChild() {} },
  getElementById: () => null,
  body: { appendChild() {}, contains: () => true },
  documentElement: { getAttribute: () => null },
};

/** A host that answers the slot table: `inject` runs the registration immediately when the slot exists. */
function makeHost({ withSlot = true, openSession = true } = {}) {
  const registered = [];
  const injected = [];
  const opened = [];
  const host = {
    locale: { register: () => () => {}, bind: () => () => (key) => key },
    slots: {
      inject: (name, factory) => {
        injected.push(name);
        if (withSlot) factory();
        return () => {};
      },
      register: (options, component) => {
        registered.push({ options, component });
        return () => {};
      },
    },
    effect: (fn) => {
      fn();
      return () => {};
    },
    inject: () => () => {},
    get: (name) =>
      name === "uiWorkspace" && openSession ? { openSession: (id) => opened.push(id) } : undefined,
  };
  return { host, registered, injected, opened };
}

function load(options) {
  const harness = makeHost(options);
  const { bundle, test: api, fetch } = loadClientBundle({ document: DOM, expose: EXPOSE });
  bundle.apply(harness.host);
  return { bundle, api, fetch, ...harness };
}

/** One session row in the shape `useSessions` publishes. */
const session = (id, extra = {}) => ({
  id,
  title: id,
  updatedAt: 0,
  origin: "user",
  blank: false,
  retainedBy: { mainView: 0 },
  ...extra,
});

test("the strip is a header slot, and a host without that slot loses the strip instead of the plugin", () => {
  const { registered, injected } = load();
  assert.ok(injected.includes("conversation.header.leading"), "the registration asks for the header slot");
  const strip = registered.find((entry) => entry.options.id === "session-navigator-recent-strip");
  assert.ok(strip, "the strip is registered");
  assert.equal(strip.options.name, "conversation.header.leading");
  assert.equal(strip.options.locale, "session-navigator", "its words come from the plugin's dictionaries");
  assert.equal(typeof strip.component, "function", "the host gets a component to draw");

  const older = load({ withSlot: false });
  assert.equal(older.registered.length, 0, "no slot, no registration");
  assert.ok(older.bundle, "and the plugin still loaded");
});

test("only first-level, used, unarchived sessions become tabs, most recent first", () => {
  const { api } = load();
  const list = {
    ids: ["old", "mid", "new", "child", "blank", "archived"],
    byId: {
      old: session("old", { updatedAt: 10 }),
      mid: session("mid", { updatedAt: 20 }),
      new: session("new", { updatedAt: 30, retainedBy: { mainView: 1 } }),
      child: session("child", { updatedAt: 40, origin: "subagent" }),
      blank: session("blank", { updatedAt: 50, blank: true }),
      archived: session("archived", { updatedAt: 60 }),
    },
  };
  const { rows, currentId } = api.stripRows(list, { archivedSessionIds: ["archived"] });
  assert.deepEqual(rows.map((row) => row.id), ["new", "mid", "old"], "subagent, blank and archived stay out");
  assert.equal(currentId, "new", "the session a main view holds is the current tab");
});

test("a conversation just created is a tab, blank as it still is", () => {
  const { api } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const fresh = session("fresh", { blank: true, retainedBy: { mainView: 1 } });
  const list = { ids: ["fresh"], byId: { fresh } };
  const prefs = () => api.stripPrefs.snapshot();
  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["fresh"], "the session on screen gets a tab");
  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["fresh"], "and it survives the next render");
  fresh.blank = false;
  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["fresh"], "the first message keeps it there");
});

test("a long session list is capped, so the row stays one row", () => {
  const { api } = load();
  const ids = Array.from({ length: 30 }, (_, index) => "s" + index);
  const list = { ids, byId: Object.fromEntries(ids.map((id, index) => [id, session(id, { updatedAt: index })])) };
  const { rows } = api.stripRows(list, { archivedSessionIds: [] });
  assert.equal(rows.length, 12);
  assert.equal(rows[0].id, "s29", "the most recent leads the row");
});

test("the strip draws nothing while its switch is off", () => {
  const { api } = load();
  api.stripPrefs.set(false);
  const list = { ids: ["a"], byId: { a: session("a") } };
  assert.equal(api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) }), null);
});

test("switched on, it draws one tab per session, separators between them, and the refresh nudge", () => {
  const { api } = load();
  api.stripPrefs.set({ enabled: true, mode: "recent" });
  const list = {
    ids: ["a", "b"],
    byId: {
      a: session("a", { title: "primeira", updatedAt: 20, retainedBy: { mainView: 1 } }),
      b: session("b", { title: "", updatedAt: 10 }),
    },
  };
  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({ archivedSessionIds: [] }) });
  assert.equal(tree.type, "nav");
  assert.equal(tree.props.role, undefined, "nav + aria-label, not tablist: the refresh nudge is not a tab");
  assert.equal(tree.props["aria-label"], "stripLabel", "the row names itself for a screen reader");
  assert.equal(tree.children.length, 4, "two tabs, one separator, one refresh");
  // Each tab is an item so its close button (opened mode) can sit beside it without nesting buttons.
  const items = tree.children.filter((child) => child.props?.className?.split?.(" ")[0] === "se-recent-item");
  const tabs = items.map((item) => item.children[0]);
  assert.equal(tabs.length, 2);
  assert.match(tabs[0].props.className, /is-current/, "the session on screen is the marked tab");
  assert.doesNotMatch(tabs[1].props.className, /is-current/);
  // A session with no title still needs a label: the dictionary's own word, not a blank chip.
  assert.equal(tabs[1].children[1].children[0], "stripUntitled");
  // Recent mode has nothing to close: every item is just its tab.
  assert.deepEqual(items.map((item) => item.children.length), [1, 1]);
  tabs[0].props.onClick();
});

test("a tab opens its session through the host's workspace surface", () => {
  const { api, opened } = load();
  assert.equal(api.stripPrefs.snapshot().mode, "opened", "a fresh document opens browser-like tabs");
  api.stripPrefs.set({ enabled: true, mode: "recent" });
  const list = { ids: ["a"], byId: { a: session("a") } };
  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const item = tree.children.find((child) => child.props?.className?.split?.(" ")[0] === "se-recent-item");
  item.children[0].props.onClick();
  assert.deepEqual(opened, ["a"]);
});

test("a tab's dot reports running, pending and finished-unread on DSH's state ladder", () => {
  const { api } = load();
  assert.equal(api.stripStateOf(session("a"), null), "", "no snapshot, no claim");
  assert.equal(api.stripStateOf(session("a", { running: true }), null), "running", "the host's own running flag");
  assert.equal(api.stripStateOf(session("a"), new Map([["a", { running: true }]])), "running");
  assert.equal(
    api.stripStateOf(session("a"), new Map([["a", { running: true, pendingInteraction: "approval" }]])),
    "pending",
    "waiting on a person outranks a running turn",
  );
  for (const kind of ["plan-review", "question"]) {
    assert.equal(api.stripStateOf(session("a"), new Map([["a", { pendingInteraction: { kind } }]])), "pending");
  }
  assert.equal(
    api.stripStateOf(session("a"), new Map([["a", { pendingInteraction: "mystery" }]])),
    "",
    "an unknown wait is not guessed into a badge",
  );
  assert.equal(
    api.stripStateOf(session("a"), new Map([["a", { completionUnread: true }]])),
    "done",
    "a finished turn nobody opened remains done, and earns the finished green dot",
  );
  assert.equal(
    api.stripStateOf(session("a"), new Map([["a", { completionUnread: true, pendingInteraction: "question" }]])),
    "pending",
    "a pending question outranks a finished turn",
  );
  assert.equal(
    api.stripStateOf(session("a"), new Map([["a", { running: true, completionUnread: true }]])),
    "running",
    "a running turn outranks the finished one behind it",
  );
});

test("the state rides on the tab as a class, so the stylesheet can pulse it", () => {
  const { api } = load();
  const t = (key) => key;
  const chip = (item) => item.children[0];
  const idle = api.stripTab(t, session("a"), null, "", null);
  assert.doesNotMatch(chip(idle).props.className, /is-running|is-pending|is-done/);
  assert.match(chip(api.stripTab(t, session("a"), null, "running", null)).props.className, /is-running/);
  assert.match(chip(api.stripTab(t, session("a"), null, "done", null)).props.className, /is-done/);
  const pending = api.stripTab(t, session("a"), "a", "pending", null);
  assert.match(chip(pending).props.className, /is-pending/);
  assert.match(chip(pending).props.className, /is-current/);
});

test("tab dots separate idle grey, running accent, warning orange and finished green", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const ruleOf = (selector) => {
    const start = css.indexOf("." + selector + "{");
    assert.ok(start >= 0, "found the rule for " + selector);
    return css.slice(start, css.indexOf("}", start) + 1);
  };
  const idle = ruleOf("se-recent-dot");
  assert.ok(idle.includes("background:#8a9099"), "idle dots paint a literal neutral grey");
  for (const forbidden of ["var(", "color-mix", "currentColor", "animation:"]) {
    assert.equal(idle.includes(forbidden), false, "an idle dot is steady and independent of accent-tinted theme tokens");
  }
  assert.equal(/\.se-recent-tab\.is-current \.se-recent-dot\{/.test(css), false, "selection never turns an idle status dot into an activity colour");
  const done = ruleOf("se-recent-tab.is-done .se-recent-dot");
  assert.ok(done.includes("background:var(--dsw-alias-state-success-primary,#22c55e)"), "a finished turn is green");
  assert.equal(done.includes("animation:"), false, "a finished dot is steady");
  const running = ruleOf("se-recent-tab.is-running .se-recent-dot");
  assert.ok(running.includes("background:var(--dsw-alias-state-business-primary,#4d6bfe)"), "running keeps the live theme accent");
  assert.ok(running.includes("animation:se-recent-pulse-slow "), "running breathes slowly");
  const pending = ruleOf("se-recent-tab.is-pending .se-recent-dot");
  assert.ok(pending.includes("background:var(--dsw-alias-state-warn-primary,#f59e0b)"), "waiting for approval, plan review or an answer is orange, never error red");
  assert.ok(pending.includes("animation:se-recent-pulse-fast "), "waiting for a person flashes faster than running");
  assert.ok(css.includes("@keyframes se-recent-pulse-slow{") && css.includes("@keyframes se-recent-pulse-fast{"));
});

test("opened mode appends each session on the right, in the order it was opened", () => {
  const { api } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const a = session("a", { retainedBy: { mainView: 1 } });
  const b = session("b");
  const list = { ids: ["a", "b"], byId: { a, b } };
  const prefs = () => api.stripPrefs.snapshot();

  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["a"], "the open session starts the row");
  a.retainedBy = { mainView: 0 };
  b.retainedBy = { mainView: 1 };
  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["a", "b"], "a switch joins on the right");
  a.retainedBy = { mainView: 1 };
  b.retainedBy = { mainView: 0 };
  assert.deepEqual(api.stripRows(list, {}, prefs()).rows.map((row) => row.id), ["a", "b"], "switching back does not duplicate");
  assert.equal(a.updatedAt, b.updatedAt, "order is the opening order, not the clock");
});

test("opened mode keeps a blank tab after another session takes the screen", () => {
  const { api } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const blank = session("blank", { blank: true, retainedBy: { mainView: 1 } });
  const other = session("other");
  const list = { ids: ["blank", "other"], byId: { blank, other } };
  const rows = () => api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id);

  assert.deepEqual(rows(), ["blank"], "the new conversation starts the row");
  blank.retainedBy = { mainView: 0 };
  other.retainedBy = { mainView: 1 };
  assert.deepEqual(rows(), ["blank", "other"], "switching away does not delete the blank tab");
});

test("a refused open leaves the current tab in place when closing it", () => {
  const { api, opened } = load({ openSession: false });
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const a = session("a", { retainedBy: { mainView: 1 } });
  const b = session("b");
  const list = { ids: ["a", "b"], byId: { a, b } };
  api.stripRows(list, {}, api.stripPrefs.snapshot());
  a.retainedBy = { mainView: 0 };
  b.retainedBy = { mainView: 1 };
  api.stripRows(list, {}, api.stripPrefs.snapshot());

  assert.equal(api.closeOpenedTab("b", "b"), null, "no switch happened");
  assert.deepEqual(api.openedTabs.ids, ["a", "b"], "the current tab is still there to return to");
  assert.deepEqual(opened, [], "the host never opened the neighbour");
});

test("opened mode closes any tab, and closing the one on screen walks to its left neighbour", () => {
  const { api, opened } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const a = session("a", { retainedBy: { mainView: 1 } });
  const b = session("b");
  const c = session("c");
  const list = { ids: ["a", "b", "c"], byId: { a, b, c } };
  const show = (id) => {
    for (const s of [a, b, c]) s.retainedBy = { mainView: s.id === id ? 1 : 0 };
    api.stripRows(list, {}, api.stripPrefs.snapshot());
  };
  show("a");
  show("b");
  show("c");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c"]);

  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const items = tree.children.filter((child) => child.props?.className?.split?.(" ")[0] === "se-recent-item");
  assert.deepEqual(items.map((item) => item.children.length), [2, 2, 2], "every tab carries its close button");
  assert.ok(
    items.every((item) => item.props.className.endsWith("has-close")),
    "the × is drawn over the chip, so the chip keeps the whole column and its highlight runs edge to edge",
  );

  // c is the session on screen: closing it walks left to b.
  items[2].children[1].props.onClick();
  assert.deepEqual(api.openedTabs.ids, ["a", "b"], "the closed tab leaves the row");
  assert.deepEqual(opened, ["b"], "the tab on the left takes the screen");
  assert.ok(list.byId.b, "the session itself is still there");
  const after = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  assert.equal(after.children.filter((child) => child.props?.className?.split?.(" ")[0] === "se-recent-item").length, 2);
});

test("closing the leftmost tab on screen falls back to its right neighbour", () => {
  const { api, opened } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const a = session("a", { retainedBy: { mainView: 1 } });
  const b = session("b");
  const list = { ids: ["a", "b"], byId: { a, b } };
  api.stripRows(list, {}, api.stripPrefs.snapshot());
  a.retainedBy = { mainView: 0 };
  b.retainedBy = { mainView: 1 };
  api.stripRows(list, {}, api.stripPrefs.snapshot());

  assert.equal(api.closeOpenedTab("a", "a"), "b", "nothing on the left, so the right neighbour is next");
  assert.deepEqual(api.openedTabs.ids, ["b"]);
  assert.deepEqual(opened, ["b"]);
});

test("closing a tab behind the current one only shortens the row, and a lone tab keeps no close button", () => {
  const { api, opened } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const a = session("a", { retainedBy: { mainView: 1 } });
  const b = session("b");
  const list = { ids: ["a", "b"], byId: { a, b } };
  api.stripRows(list, {}, api.stripPrefs.snapshot());
  a.retainedBy = { mainView: 0 };
  b.retainedBy = { mainView: 1 };
  api.stripRows(list, {}, api.stripPrefs.snapshot());

  assert.equal(api.closeOpenedTab("a", "b"), null, "the session on screen stays put");
  assert.deepEqual(opened, []);
  assert.deepEqual(api.openedTabs.ids, ["b"]);

  const lone = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const items = lone.children.filter((child) => child.props?.className?.split?.(" ")[0] === "se-recent-item");
  assert.equal(items.length, 1);
  assert.equal(items[0].children.length, 1, "nothing to fall back to, so no close button");
  assert.ok(!items[0].props.className.includes("has-close"), "and no inset reserved for one");
});

test("opened mode stops at twenty tabs, dropping the earliest", () => {
  const { api } = load();
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const ids = Array.from({ length: 25 }, (_, index) => "s" + index);
  const byId = Object.fromEntries(ids.map((id) => [id, session(id)]));
  for (const id of ids) {
    for (const other of ids) byId[other].retainedBy = { mainView: other === id ? 1 : 0 };
    api.stripRows({ ids, byId }, {}, api.stripPrefs.snapshot());
  }
  assert.equal(api.openedTabs.ids.length, 20);
  assert.equal(api.openedTabs.ids[0], "s5", "the five earliest tabs fell off");
  assert.equal(api.openedTabs.ids[19], "s24");
});

test("recent mode draws as many tabs as the limit says, clamped to the domain range", () => {
  const { api } = load();
  const ids = Array.from({ length: 10 }, (_, index) => "s" + index);
  const list = { ids, byId: Object.fromEntries(ids.map((id, index) => [id, session(id, { updatedAt: index })])) };
  assert.equal(api.stripRows(list, {}, { mode: "recent", limit: 3 }).rows.length, 3);
  assert.equal(api.stripRows(list, {}, { mode: "recent", limit: 99 }).rows.length, 10, "a stored 99 cannot draw more than exist");
  assert.equal(api.stripRows(list, {}, { mode: "recent", limit: 1 }).rows.length, 3, "below the floor the floor wins");
});

test("the strip owns row one once the host title appears", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.match(
    css,
    /header:has\(\.se-recent-strip\):has\(\[class\*="titleRow" i\] nav\)\{\s*grid-template-columns:minmax\(0,1fr\) !important;/,
    "the host title collapses the header to one column",
  );
  assert.match(
    css,
    /header:has\(\.se-recent-strip\):has\(\[class\*="titleRow" i\] nav\) :is\(\[class\*="headerLeading" i\],\[class\*="titleRow" i\]\)\{\s*grid-column:1\/-1 !important;/,
    "the strip and title row span the full width instead of sharing columns",
  );
  assert.match(
    css,
    /\.se-recent-strip\{flex:0 0 100% !important;min-width:0\}/,
    "the strip fills its leading cell so the title starts on the next row",
  );
  assert.doesNotMatch(css, /se-recent-header|grid-template-rows:auto auto/, "no host class mutation and no reserved empty rows");
});
