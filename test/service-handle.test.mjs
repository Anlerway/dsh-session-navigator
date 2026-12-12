/**
 * Client services on DSH 0.3.0.
 *
 * 0.3.0 enforces `inject`: reading a property of a service the plugin did not
 * declare throws `cannot get property "…" without inject`. That error escaped
 * `apply()`, so the plugin never loaded on that build and the settings page
 * reported 「本页面的插件未能完成同步」. Two guards keep it from happening again:
 * the services the panel truly needs are declared, and every optional one is
 * read through `serviceProperty()`, which turns the throw into `null`.
 *
 *   node --test test/service-handle.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

/** A 0.3.0-style handle: any property read throws until the service is declared. */
function guarded(name) {
  return new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error('cannot get property "' + name + "." + String(key) + '" without inject');
      },
    },
  );
}

/** The least a page can hand `apply()` and still have it register. */
function context(overrides = {}) {
  return {
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: { inject: () => () => {}, register: () => () => {} },
    effect: () => () => {},
    get: () => undefined,
    ...overrides,
  };
}

test("the services the panel needs are declared, so 0.3.0 hands them over", () => {
  const { bundle } = loadClientBundle();
  for (const name of ["slots", "locale", "uiWorkspace", "uiSession"]) {
    assert.ok(bundle.inject.includes(name), "inject must name " + name);
  }
});

test("optional services stay undeclared, or an absent one would hold the plugin in PENDING", () => {
  const { bundle } = loadClientBundle();
  for (const name of ["shortcuts", "sessions", "sidebarRightTabs", "sidebarRight", "hostBridge"]) {
    assert.ok(!bundle.inject.includes(name), name + " is probed at runtime, not declared");
  }
});

test("a guarded handle reads as absent instead of throwing out of apply()", () => {
  const { bundle, test: api } = loadClientBundle({ expose: ["serviceProperty"] });
  assert.doesNotThrow(() => bundle.apply(context({ get: (name) => guarded(name) })));
  assert.equal(api.serviceProperty("uiSession", "sessionStatus"), null);
  assert.equal(api.serviceProperty("shortcuts", "registry"), null);
});

test("a service the page provides still answers through the same reader", () => {
  const { bundle, test: api } = loadClientBundle({ expose: ["serviceProperty"] });
  const sessionStatus = { subscribe: () => () => {} };
  bundle.apply(context({ get: (name) => (name === "uiSession" ? { sessionStatus } : guarded(name)) }));
  assert.equal(api.serviceProperty("uiSession", "sessionStatus"), sessionStatus);
  assert.equal(api.serviceProperty("uiWorkspace", "startSession"), null, "an absent service is not invented");
});
