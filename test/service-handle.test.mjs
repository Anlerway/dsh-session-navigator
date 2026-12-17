/**
 * DSH 0.3.0 enforces `inject`: an undeclared service read throws `cannot get
 * property "…" without inject`, which must not escape `apply()`. The panel
 * declares what it needs and reads optional services via `serviceProperty()`.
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
  for (const name of ["slots", "locale", "uiWorkspace", "uiSession", "uiSession.sessionStatus"]) {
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
