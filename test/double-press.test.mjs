/**
 * Double clicks are the panel's own count — same target, both presses inside
 * DOUBLE_CLICK_MS — not the browser's, which follows the OS double-click speed
 * and would open a session the user was only picking rows on.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({ expose: ["countsAsDoublePress", "DOUBLE_CLICK_MS"] });

test("two presses on the same row inside the window are a double click", () => {
  assert.equal(api.countsAsDoublePress("session:a", 1000), false);
  assert.equal(api.countsAsDoublePress("session:a", 1000 + api.DOUBLE_CLICK_MS), true);
});

test("a slow pair is two single clicks", () => {
  assert.equal(api.countsAsDoublePress("session:a", 1000), false);
  assert.equal(api.countsAsDoublePress("session:a", 1000 + api.DOUBLE_CLICK_MS + 1), false);
  // The slow press starts a new pair where it landed, so the next press pairs with it.
  assert.equal(api.countsAsDoublePress("session:a", 1000 + api.DOUBLE_CLICK_MS + 60), true);
});

test("presses on two different rows never pair up", () => {
  assert.equal(api.countsAsDoublePress("session:a", 1000), false);
  assert.equal(api.countsAsDoublePress("session:b", 1010), false);
  assert.equal(api.countsAsDoublePress("session:b", 1020), true);
});

test("a double click spends the pair, so a third press starts over", () => {
  assert.equal(api.countsAsDoublePress("node:d-1", 1000), false);
  assert.equal(api.countsAsDoublePress("node:d-1", 1010), true);
  assert.equal(api.countsAsDoublePress("node:d-1", 1020), false, "a third press is a new single click");
  assert.equal(api.countsAsDoublePress("node:d-1", 1030), true, "and it can start a new pair");
});

test("an unnamed target never counts", () => {
  assert.equal(api.countsAsDoublePress("", 1000), false);
  assert.equal(api.countsAsDoublePress("", 1010), false);
});
