/**
 * The keymap: the command table, the chord grammar, and how a keystroke becomes
 * one command.
 *
 * Every assertion here is about a promise the settings page makes — "the same
 * keystroke on this platform is a conflict", "a bare Space cannot be bound",
 * "an override that repeats the default is not stored" — because those are the
 * promises that keep a rebound panel predictable.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  KEYMAP_GROUPS,
  KEY_ACTIONS,
  CHORD_MODIFIERS,
  MAX_CHORD_LENGTH,
  normalizeChord,
  resolveChord,
  isBindableChord,
  chordFromEvent,
  chordMatches,
  formatChord,
  resolveBindings,
  normalizeKeyBindings,
} from "../src/domain/keymap.js";

test("the catalog names every shortcut once, under the two groups the page draws", () => {
  // Twelve rows: opening and closing the panel, and the verbs it performs on the
  // session under the cursor — with 入口位置 = 全部关闭 the first is the only way in.
  assert.equal(KEY_ACTIONS.length, 12);
  assert.deepEqual({ ...KEY_ACTIONS[0] }, { id: "panel.open", group: "panel", chord: "mod+shift+e" });
  // 在独立窗口中打开 is the panel in a window of its own, so it is listed with
  // the panel's own ways in and out — not with the verbs that act on a row.
  assert.deepEqual({ ...KEY_ACTIONS[3] }, { id: "session.detach", group: "panel", chord: "shift+d" });
  // 新建文件夹 keeps the file manager's gesture, so nobody learns a second one.
  assert.deepEqual({ ...KEY_ACTIONS[4] }, { id: "folder.new", group: "action", chord: "mod+shift+n" });
  const ids = KEY_ACTIONS.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length, "no id is listed twice");
  for (const action of KEY_ACTIONS) {
    assert.ok(KEYMAP_GROUPS.includes(action.group), action.id + " belongs to a drawn group");
    // A default that is not canonical, or that the panel would refuse to claim,
    // would ship a shortcut the settings page shows but the panel ignores.
    assert.equal(normalizeChord(action.chord), action.chord, action.id + " ships a canonical chord");
    assert.equal(isBindableChord(action.chord), true, action.id + " ships a bindable chord");
  }
  // The groups run in the order the page draws them, so a user scrolling the
  // list meets 面板功能, then 操作功能.
  const order = KEY_ACTIONS.map((action) => KEYMAP_GROUPS.indexOf(action.group));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("a chord is canonicalised: aliases folded, modifiers reordered, nonsense refused", () => {
  assert.equal(normalizeChord("Cmd+Shift+K"), "mod+shift+k");
  assert.equal(normalizeChord("SHIFT+CTRL+ALT+MOD+K"), "mod+ctrl+alt+shift+k");
  assert.equal(normalizeChord(" control + e "), "ctrl+e");
  assert.equal(normalizeChord("option+up"), "alt+ArrowUp");
  assert.equal(normalizeChord("escape"), "Escape");
  assert.equal(normalizeChord("f2"), "F2");
  assert.equal(normalizeChord("x+y"), null, "two keys are not a chord");
  assert.equal(normalizeChord("hyper+k"), null, "an unknown modifier is not a chord");
  assert.equal(normalizeChord("mod+"), null);
  assert.equal(normalizeChord("mod+k+"), null);
  assert.equal(normalizeChord(""), null);
  assert.equal(normalizeChord("   "), null);
  assert.equal(normalizeChord(42), null);
  assert.equal(normalizeChord("mod+" + "k".repeat(MAX_CHORD_LENGTH)), null, "a chord stays bounded");
  assert.deepEqual([...CHORD_MODIFIERS], ["mod", "ctrl", "alt", "shift"]);
});

test("mod is the platform's key and ctrl is Control, so the two can differ", () => {
  assert.equal(resolveChord("mod+k", false), "ctrl+k");
  assert.equal(resolveChord("mod+k", true), "meta+k");
  // A literal Control stays Control on a Mac: that is what lets ⌃K coexist with ⌘K.
  assert.equal(resolveChord("ctrl+k", true), "ctrl+k");
  assert.equal(resolveChord("mod+ctrl+shift+k", true), "meta+ctrl+shift+k");
  assert.equal(resolveChord("Escape", false), "Escape");
  assert.equal(resolveChord("x+y", false), null);
});

test("two commands on one keystroke: the catalog's first claimant keeps it", () => {
  const windows = resolveBindings({ "session.rename": "ctrl+e" }, false);
  // mod+e and ctrl+e are the same keystroke on Windows, so the later command loses.
  assert.equal(windows.map["panel.search"], "mod+e");
  assert.equal(windows.map["session.rename"], null);
  assert.deepEqual(windows.conflicts, [
    { id: "session.rename", chord: "ctrl+e", resolved: "ctrl+e", owner: "panel.search" },
  ]);

  const mac = resolveBindings({ "session.rename": "ctrl+e" }, true);
  assert.equal(mac.map["session.rename"], "ctrl+e", "on a Mac ⌃E is a key of its own");
  assert.deepEqual(mac.conflicts, []);
});

test("an override wins, a null unbinds, and a corrupted value falls back to the default", () => {
  const rebound = resolveBindings({ "list.copy": "mod+shift+c" }, false);
  assert.equal(rebound.map["list.copy"], "mod+shift+c");
  assert.equal(rebound.map["list.cut"], "mod+x", "every other command keeps its default");

  const unbound = resolveBindings({ "list.paste": null }, false);
  assert.equal(unbound.map["list.paste"], null);
  assert.equal(unbound.resolved["list.paste"], null);

  // A hand-edited document can hold anything; the panel must still reach paste.
  const corrupted = resolveBindings({ "list.paste": "space" }, false);
  assert.equal(corrupted.map["list.paste"], "mod+v");
  assert.equal(resolveBindings({ "nope": "mod+k" }, false).map["list.copy"], "mod+c", "unknown ids are ignored");
});

test("a bare key is bindable only when the panel can see it without swallowing typing", () => {
  assert.equal(isBindableChord("Escape"), true);
  assert.equal(isBindableChord("t"), true, "a bare letter is legal to bind");
  assert.equal(isBindableChord("5"), true);
  assert.equal(isBindableChord("F2"), true);
  assert.equal(isBindableChord("ArrowDown"), true);
  // Space would swallow scrolling the list, and punctuation is what a user types.
  assert.equal(isBindableChord("Space"), false);
  assert.equal(isBindableChord("Comma"), false);
  assert.equal(isBindableChord("mod+Space"), true, "a modifier makes any key claimable");
  assert.equal(isBindableChord("x+y"), false);
});

test("the stored overrides keep only what says something the default does not", () => {
  assert.deepEqual(normalizeKeyBindings({ "session.rename": "F2" }), {}, "a default restated is dropped");
  assert.deepEqual(normalizeKeyBindings({ "list.copy": "mod+shift+c" }), { "list.copy": "mod+shift+c" });
  assert.deepEqual(normalizeKeyBindings({ "list.paste": null }), { "list.paste": null }, "an unbind survives");
  assert.deepEqual(normalizeKeyBindings({ "nope": "mod+k" }), {}, "an unknown command is dropped");
  assert.deepEqual(normalizeKeyBindings({ "list.cut": "space" }), {}, "an unbindable chord is dropped");
  assert.deepEqual(normalizeKeyBindings({ "list.cut": 7 }), {});
  assert.deepEqual(normalizeKeyBindings(null), {});
  assert.deepEqual(normalizeKeyBindings("mod+k"), {});
});

test("a keystroke becomes a chord, and a modifier pressed alone says nothing", () => {
  assert.equal(chordFromEvent({ key: "K", ctrlKey: true }, false), "mod+k");
  assert.equal(chordFromEvent({ key: "D", shiftKey: true }, false), "shift+d");
  assert.equal(chordFromEvent({ key: "k", metaKey: true }, false), null, "Meta is the OS's key on Windows");
  assert.equal(chordFromEvent({ key: "k", metaKey: true }, true), "mod+k");
  assert.equal(chordFromEvent({ key: "k", ctrlKey: true, metaKey: true }, true), "mod+ctrl+k");
  assert.equal(chordFromEvent({ key: "Control" }, false), null);
  assert.equal(chordFromEvent({ key: "Shift" }, false), null);
  assert.equal(chordFromEvent({ key: "Unidentified" }, false), null);
  assert.equal(chordFromEvent({}, false), null);
  assert.equal(chordFromEvent(null, false), null);
  // An IME that is composing reports `Process` instead of a character, and a key
  // whose layout has no character at all reports `Dead` or `Unidentified`. The
  // physical key is still named in `code`, which is what the recorder reads.
  assert.equal(chordFromEvent({ key: "Process", code: "KeyE", ctrlKey: true, shiftKey: true }, false), "mod+shift+e");
  assert.equal(chordFromEvent({ key: "Unidentified", code: "F2" }, false), "F2");
  assert.equal(chordFromEvent({ key: "Dead", code: "Digit3", ctrlKey: true }, false), "mod+3");
  assert.equal(chordFromEvent({ key: "", code: "Numpad7" }, false), "7");
  assert.equal(chordFromEvent({ key: "", code: "ShiftLeft", shiftKey: true }, false), null, "a modifier is still not a key");

  assert.equal(chordMatches({ key: "t" }, "t", false), true);
  assert.equal(chordMatches({ key: "t" }, "T", false), true, "the comparison is on the resolved chord");
  assert.equal(chordMatches({ key: "c", ctrlKey: true }, "mod+c", false), true);
  assert.equal(chordMatches({ key: "c" }, "mod+c", false), false);
});

test("chips read the way the platform writes them", () => {
  assert.equal(formatChord("mod+shift+k", false), "Ctrl+Shift+K");
  assert.equal(formatChord("mod+shift+k", true), "⌘⇧K");
  assert.equal(formatChord("shift+d", true), "⇧D");
  assert.equal(formatChord("Escape"), "Esc");
  assert.equal(formatChord("arrowup"), "↑");
  assert.equal(formatChord("x+y"), "");
});
