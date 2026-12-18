/**
 * src/host/theme.js — the live palette the detached window follows. The store hands back
 * exactly the tokens the window may use, each safe for `style.setProperty`: a palette
 * value that escapes a declaration or fetches a URL would make theme sync an injection point.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createThemeStore, isSafeTokenValue, THEME_TOKENS } from "../src/host/theme.js";

test("a fresh store has no palette, so the window keeps its fallbacks", () => {
  const store = createThemeStore();
  assert.equal(store.snapshot(), null);
});

test("record keeps only the tokens the stylesheet uses", () => {
  const store = createThemeStore({ now: () => 1234 });
  const recorded = store.record({
    mode: "light",
    tokens: {
      "--dsw-alias-bg-layer-1": "#ffffff",
      "--dsw-alias-label-primary": "#1b1b1c",
      // Not in the allow-list: a scrape of the whole app is not the goal.
      "--dsw-alias-something-private": "#ff0000",
      "--some-other-plugin-token": "red",
    },
  });

  assert.equal(recorded.mode, "light");
  assert.equal(recorded.at, 1234);
  assert.deepEqual(Object.keys(recorded.tokens).sort(), ["--dsw-alias-bg-layer-1", "--dsw-alias-label-primary"]);
  assert.deepEqual(store.snapshot(), recorded);
});

test("mode defaults to dark and only light is recognised", () => {
  const store = createThemeStore();
  assert.equal(store.record({ tokens: {} }).mode, "dark");
  assert.equal(store.record({ mode: "light", tokens: {} }).mode, "light");
  assert.equal(store.record({ mode: "sepia", tokens: {} }).mode, "dark");
});

test("a value that could escape a declaration is refused", () => {
  const bad = [
    "red; background: url(https://evil)",
    "#fff} body{display:none",
    "url(https://evil/x.png)",
    "expression(alert(1))",
    "@import 'x'",
    "javascript:alert(1)",
    "x".repeat(400),
    "",
    "   ",
    42,
    null,
  ];
  for (const value of bad) {
    assert.equal(isSafeTokenValue(value), false, JSON.stringify(value));
  }
});

test("the values DSH actually reports are accepted", () => {
  const good = [
    "#1b1b1c",
    "rgba(255,255,255,.12)",
    "rgb(210 216 222)",
    "color-mix(in oklab, #4176e6 22%, transparent)",
    "oklch(0.62 0.12 250 / 0.9)",
    "var(--dsw-alias-bg-layer-2)",
  ];
  for (const value of good) {
    assert.equal(isSafeTokenValue(value), true, value);
  }
});

test("record drops unsafe values but keeps the rest of the palette", () => {
  const store = createThemeStore();
  const recorded = store.record({
    mode: "light",
    tokens: {
      "--dsw-alias-bg-layer-1": "red;background:url(https://evil)",
      "--dsw-alias-label-primary": "#111111",
    },
  });
  assert.equal(recorded.tokens["--dsw-alias-bg-layer-1"], undefined, "the unsafe value is gone");
  assert.equal(recorded.tokens["--dsw-alias-label-primary"], "#111111");
});

test("clear() forgets the palette", () => {
  const store = createThemeStore();
  store.record({ mode: "light", tokens: { "--dsw-alias-bg-layer-1": "#fff" } });
  store.clear();
  assert.equal(store.snapshot(), null);
});

test("THEME_TOKENS is a fixed, frozen list of CSS custom properties", () => {
  assert.ok(Object.isFrozen(THEME_TOKENS));
  assert.ok(THEME_TOKENS.length >= 8);
  for (const name of THEME_TOKENS) assert.ok(name.startsWith("--dsw-alias-"), name);
  assert.equal(new Set(THEME_TOKENS).size, THEME_TOKENS.length, "no duplicates");
});

test("the live palette forwards DSH's native warn and success tokens, not a misspelled alias", () => {
  for (const name of ["--dsw-alias-state-business-primary", "--dsw-alias-state-warn-primary", "--dsw-alias-state-success-primary"]) {
    assert.ok(THEME_TOKENS.includes(name), "host whitelists " + name);
  }
  assert.equal(THEME_TOKENS.includes("--dsw-alias-state-warning-primary"), false, "DSH names amber warn-primary; warning-primary reads as empty and silently falls back");
  const store = createThemeStore();
  store.record({ mode: "dark", tokens: {
    "--dsw-alias-state-business-primary": "color-mix(in srgb, #67DCE7 100%, #ffffff)",
    "--dsw-alias-state-warn-primary": "#f59e0b",
    "--dsw-alias-state-success-primary": "#22c55e",
  } });
  assert.deepEqual(store.snapshot().tokens, {
    "--dsw-alias-state-business-primary": "color-mix(in srgb, #67DCE7 100%, #ffffff)",
    "--dsw-alias-state-warn-primary": "#f59e0b",
    "--dsw-alias-state-success-primary": "#22c55e",
  });
  const client = readFileSync(new URL("../src/client/01-boot-helpers.js", import.meta.url), "utf8");
  for (const name of ["--dsw-alias-state-warn-primary", "--dsw-alias-state-success-primary"]) {
    assert.ok(client.includes(JSON.stringify(name)), "the panel reports " + name);
  }
});
