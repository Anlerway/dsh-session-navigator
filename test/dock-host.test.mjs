/**
 * 右侧栏: the third mount, exercised against a stub right sidebar.
 *
 * The docked panel is not drawn by this plugin — it is a tab type that DSH's
 * own right sidebar draws. So the contract to pin is narrow and exact: the
 * registration shape the host documents, the one close that a tab body is given,
 * and the fallback that keeps a host without the service from breaking a launch.
 *
 * Everything here runs against `lib/client.js` with a fake host, because the
 * failure modes that matter (a service that is not there, an `openTab` that
 * refuses) cannot be produced in a real browser on demand.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = [
  "openDockSurface",
  "closeDockSurface",
  "dockAvailable",
  "mountPanel",
  "unmountPanel",
  "peekLaunchHint",
];

/** A host with a right sidebar that records what was asked of it. */
function makeHost({ withSidebar = true, openTabError = null } = {}) {
  const registrations = [];
  const bodies = [];
  const opened = [];
  const disposers = [];
  const host = {
    locale: { register: () => () => {}, bind: () => () => (key) => key },
    slots: {
      inject: () => () => {},
      register: (options, component) => {
        bodies.push({ options, component });
        return () => {};
      },
    },
    effect: (fn) => {
      disposers.push(fn());
      return () => {};
    },
    inject: () => () => {},
    get: (name) => (withSidebar ? services[name] : undefined),
  };
  const services = {
    sidebarRightTabs: {
      register(definition) {
        registrations.push(definition);
        return () => {
          definition.closed = true;
        };
      },
    },
    sidebarRight: {
      openTab(kind) {
        if (openTabError) throw new Error(openTabError);
        opened.push(kind);
      },
    },
  };
  return { host, registrations, bodies, opened, disposers };
}

function load(hostOptions) {
  const DOM = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {}, textContent: "" }),
    head: { appendChild() {} },
    getElementById: () => null,
    body: { appendChild() {}, contains: () => true },
    documentElement: { getAttribute: () => null },
  };
  const harness = makeHost(hostOptions);
  const { bundle, test: api } = loadClientBundle({ document: DOM, expose: EXPOSE });
  bundle.apply(harness.host);
  return { bundle, api, ...harness };
}

test("a host with a right sidebar gets a tab type and a body for it", () => {
  const { registrations, bodies } = load();
  assert.equal(registrations.length, 1, "one tab type, registered once");
  const definition = registrations[0];
  assert.equal(definition.id, "dsh-session-navigator");
  assert.equal(definition.kind, "session-navigator");
  // Kept mounted through hiding and Session switches: a remount would throw
  // away the panel's scroll, selection and navigation on every conversation.
  assert.equal(definition.keepMounted, true);
  assert.equal(typeof definition.title, "function", "the title is a thunk, so it follows 界面语言");
  assert.equal(definition.title(), "会话浏览器");

  assert.equal(bodies.length, 1, "the body arrives through the slot table");
  assert.equal(bodies[0].options.name, "sidebar.right.pane.tab");
  assert.equal(bodies[0].options.key, definition.id, "the slot key is the tab type's id");
  assert.equal(typeof bodies[0].component, "function", "and it is a component the host can draw");
});

test("a 右侧栏 launch asks the host for the tab and opens the panel", () => {
  const { bundle, api, opened } = load();
  assert.equal(api.dockAvailable(), true);
  assert.equal(api.openDockSurface(), true);
  assert.deepEqual(opened, ["session-navigator"]);
  // The panel is "open" while it lives in the column: the bridge, the keymap and
  // the footer all ask panelStore, and a docked panel that answered false would
  // make the shortcut open a second one.
  assert.equal(bundle.panelStore.getSnapshot(), true);
  assert.equal(api.peekLaunchHint(), "");
});

test("a host without a right sidebar falls back, and says why", () => {
  const { bundle, api } = load({ withSidebar: false });
  assert.equal(api.dockAvailable(), false);
  assert.equal(api.openDockSurface(), false, "no seat, no throw");
  assert.equal(bundle.panelStore.getSnapshot(), false, "and the caller still owns the launch");
  assert.match(api.peekLaunchHint(), /没有右侧栏/);
});

test("an openTab that refuses is a fallback too, with the host's own words", () => {
  // No Session on screen is the ordinary refusal: the column belongs to a
  // conversation, so there is nothing to dock beside yet.
  const { bundle, api } = load({ openTabError: "no active session" });
  assert.equal(api.openDockSurface(), false);
  assert.equal(bundle.panelStore.getSnapshot(), false);
  assert.match(api.peekLaunchHint(), /右侧栏打不开/);
  assert.match(api.peekLaunchHint(), /no active session/);
});

test("the tab registration is released when the plugin unloads", () => {
  const { registrations, disposers } = load();
  const definition = registrations[0];
  assert.equal(definition.closed, undefined);
  for (const dispose of disposers) dispose();
  // Disposed once, by the effect that installed it; a second dispose would mean
  // the seat was rebuilt without the first one being released.
  assert.equal(definition.closed, true);
});

test("mountPanel fills a container and hands back one way to stop", () => {
  const { api } = load();
  const el = { appendChild() {} };
  assert.throws(() => api.mountPanel(null), TypeError, "a container is required");
  const handle = api.mountPanel(el);
  assert.equal(typeof handle.unmount, "function");
  handle.unmount();
  // Idempotent: a host that unmounts twice must not take a newer container down.
  handle.unmount();
  api.unmountPanel(el);
});
