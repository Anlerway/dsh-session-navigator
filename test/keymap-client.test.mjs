/**
 * The bundle carries its own copy of the keymap — one factory, no imports — so
 * the copy is compared against the domain module case by case.
 *
 * A drift here is the failure this test exists for: the settings page would
 * record a chord the panel reads differently, and the shortcut would look bound
 * while doing nothing.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  KEYMAP_GROUPS as DOMAIN_GROUPS,
  KEY_ACTIONS as DOMAIN_ACTIONS,
  normalizeChord as domainNormalize,
  resolveChord as domainResolve,
  isBindableChord as domainBindable,
  formatChord as domainFormat,
  chordFromEvent as domainFromEvent,
  resolveBindings as domainBindings,
} from "../src/domain/keymap.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = [
  "KEYMAP_GROUPS",
  "KEYMAP_ACTIONS",
  "normalizeChord",
  "resolveChord",
  "isBindableChord",
  "chordFromEvent",
  "formatChord",
  "keymapBindings",
  "keymapHit",
  "keymapRecord",
];

/** Loaded per test: the bundle touches globalThis.window as it boots. */
const twin = () => loadClientBundle({ expose: EXPOSE }).test;

const plain = (action) => ({ id: action.id, group: action.group, chord: action.chord });

test("the bundle's command table is the domain's table", () => {
  const api = twin();
  assert.deepEqual([...api.KEYMAP_GROUPS], [...DOMAIN_GROUPS]);
  assert.deepEqual([...api.KEYMAP_ACTIONS].map(plain), DOMAIN_ACTIONS.map(plain));
});

test("the bundle folds, resolves and draws chords exactly like the domain", () => {
  const api = twin();
  const samples = [
    "Cmd+Shift+K",
    "SHIFT+CTRL+ALT+MOD+K",
    " control + e ",
    "option+up",
    "escape",
    "f2",
    "Escape",
    "t",
    "5",
    "space",
    "comma",
    "mod+space",
    "x+y",
    "hyper+k",
    "mod+",
    "",
    "mod+" + "k".repeat(40),
  ];
  for (const sample of samples) {
    assert.equal(api.normalizeChord(sample), domainNormalize(sample), "normalize " + JSON.stringify(sample));
    assert.equal(api.isBindableChord(sample), domainBindable(sample), "bindable " + JSON.stringify(sample));
    for (const mac of [false, true]) {
      assert.equal(api.resolveChord(sample, mac), domainResolve(sample, mac), "resolve " + sample + " mac=" + mac);
      assert.equal(api.formatChord(sample, mac), domainFormat(sample, mac), "format " + sample + " mac=" + mac);
    }
  }
  const events = [
    { key: "K", ctrlKey: true },
    { key: "k", metaKey: true },
    { key: "k", ctrlKey: true, metaKey: true },
    { key: "D", shiftKey: true },
    { key: "Escape" },
    { key: "Control" },
    { key: "Unidentified" },
    { key: "Process", code: "KeyE", ctrlKey: true, shiftKey: true },
    { key: "Unidentified", code: "F2" },
    { key: "Dead", code: "Digit3", ctrlKey: true },
    { key: "", code: "ShiftLeft", shiftKey: true },
    {},
    null,
  ];
  for (const event of events) {
    for (const mac of [false, true]) {
      assert.equal(api.chordFromEvent(event, mac), domainFromEvent(event, mac), "event " + JSON.stringify(event) + " mac=" + mac);
    }
  }
});

test("the bundle resolves the same bindings and the same conflicts", () => {
  const api = twin();
  const overrides = [
    {},
    { "session.rename": "mod+e" },
    { "session.rename": "ctrl+e" },
    { "list.copy": "ctrl+c" },
    { "list.paste": null },
    { "list.cut": "space" },
    { nope: "mod+k" },
  ];
  for (const override of overrides) {
    for (const mac of [false, true]) {
      const ours = api.keymapBindings(override, mac);
      const theirs = domainBindings(override, mac);
      assert.deepEqual(ours.map, theirs.map, "map " + JSON.stringify(override) + " mac=" + mac);
      assert.deepEqual(ours.resolved, theirs.resolved, "resolved " + JSON.stringify(override) + " mac=" + mac);
      assert.deepEqual(ours.conflicts, theirs.conflicts, "conflicts " + JSON.stringify(override) + " mac=" + mac);
    }
  }
});

test("the panel's dispatcher claims only the commands it was given", () => {
  const api = twin();
  const map = api.keymapBindings({}, false).map;
  assert.equal(api.keymapHit({ key: "c", ctrlKey: true }, map, ["list.copy"], false), "list.copy");
  // Two dispatchers listen at once (the panel and the clipboard); the panel must
  // not swallow a keystroke that belongs to the other one.
  assert.equal(api.keymapHit({ key: "c", ctrlKey: true }, map, ["list.paste"], false), "");
  assert.equal(api.keymapHit({ key: "Escape" }, map, ["panel.close"], false), "panel.close");
  assert.equal(api.keymapHit({ key: "Escape" }, map, ["panel.search"], false), "");
  assert.equal(api.keymapHit({ key: "x", ctrlKey: true, shiftKey: true }, map, ["list.cut"], false), "");
  assert.equal(api.keymapHit({ key: "Control" }, map, ["panel.close"], false), "");
});

test("the recorder answers unbind, ignore, or a chord", () => {
  const api = twin();
  // Escape is 关闭面板 by default and has to stay recordable: leaving the
  // recorder is the 取消 button's job, never a keystroke's.
  assert.deepEqual(api.keymapRecord({ key: "Escape" }, false), { chord: "Escape" });
  assert.deepEqual(api.keymapRecord({ key: "Escape", shiftKey: true }, false), { chord: "shift+Escape" });
  assert.deepEqual(api.keymapRecord({ key: "Delete" }, false), { chord: null });
  assert.deepEqual(api.keymapRecord({ key: "Backspace" }, false), { chord: null });
  assert.deepEqual(api.keymapRecord({ key: "Control" }, false), { ignore: true });
  assert.deepEqual(api.keymapRecord({ key: "Space" }, false), { ignore: true }, "an unbindable key is not recorded");
  assert.deepEqual(api.keymapRecord({ key: "k", ctrlKey: true }, false), { chord: "mod+k" });
  assert.deepEqual(api.keymapRecord({ key: "t" }, false), { chord: "t" });
});
