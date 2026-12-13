/**
 * The recent-session strip (issue #4): DSH's conversation header grows one row of the sessions last used, the way
 * a browser lines up its tabs. What the host owns is the two live hooks and the open call; what this plugin owns is
 * which sessions qualify, and that the row draws nothing while its switch is off.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = ["stripRows", "stripPrefs", "RecentStrip"];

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
function makeHost({ withSlot = true } = {}) {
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
    get: (name) => (name === "uiWorkspace" ? { openSession: (id) => opened.push(id) } : undefined),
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
  api.stripPrefs.set({ enabled: true });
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
  const tabs = tree.children.filter((child) => child.type === "button" && child.props.className.includes("se-recent-tab"));
  assert.equal(tabs.length, 2);
  assert.match(tabs[0].props.className, /is-current/, "the session on screen is the marked tab");
  assert.doesNotMatch(tabs[1].props.className, /is-current/);
  // A session with no title still needs a label: the dictionary's own word, not a blank chip.
  assert.equal(tabs[1].children[1].children[0], "stripUntitled");
  tabs[0].props.onClick();
});

test("a tab opens its session through the host's workspace surface", () => {
  const { api, opened } = load();
  api.stripPrefs.set(true);
  const list = { ids: ["a"], byId: { a: session("a") } };
  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const tab = tree.children.find((child) => typeof child.props?.onClick === "function" && child.props.className.includes("se-recent-tab"));
  tab.props.onClick();
  assert.deepEqual(opened, ["a"]);
});
