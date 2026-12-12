/**
 * When the explorer announces 更新说明, and when it stays quiet.
 *
 * The announcement fires at DSH startup, from the sidebar entry, and speaks
 * once per version. A machine that never recorded a version announces too: the
 * first launch is the only time *that* version will ever be new, and the notes
 * are the one place that says what it does.
 *
 * The record of "already delivered" lives on the host (src/host/notes-seen.js).
 * It used to live in localStorage, which the DSH web GUI defeats by changing
 * port on every launch: a new origin is a new, empty storage, so the notice
 * came back at every start. The tests below cover both the decision (pure) and
 * the record (a real file in a temporary directory).
 *
 * @module test/notes-gate
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadClientBundle } from "./support/client-bundle.mjs";
import { readNotesSeen, writeNotesSeen } from "../src/host/notes-seen.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

const { test: internals } = loadClientBundle({ expose: ["notesDecision"] });

/** A record path in a directory of its own, so tests never share state. */
const scratch = async () => join(await mkdtemp(join(tmpdir(), "notes-seen-")), "notes-seen.v1.json");

test("a version nobody has read yet is announced", () => {
  assert.equal(internals.notesDecision("1.1.0", ""), "announce");
});

test("the same version twice is not news", () => {
  assert.equal(internals.notesDecision("1.1.0", "1.1.0"), "idle");
});

test("a version change is the announcement", () => {
  assert.equal(internals.notesDecision("1.1.0", "1.0.4"), "announce");
});

test("no version to compare says nothing", () => {
  assert.equal(internals.notesDecision("", ""), "idle");
  assert.equal(internals.notesDecision("", "1.0.4"), "idle");
});

test("the record round-trips through one small file", async () => {
  const file = await scratch();
  assert.equal(await readNotesSeen(file), "", "a missing record means nothing delivered");
  assert.equal(await writeNotesSeen(file, "1.1.0"), "1.1.0");
  assert.equal(await readNotesSeen(file), "1.1.0");
  assert.equal(await writeNotesSeen(file, "1.2.0"), "1.2.0");
  assert.equal(await readNotesSeen(file), "1.2.0", "the newest answer wins");
});

test("an empty or non-string version is never written over the real one", async () => {
  const file = await scratch();
  await writeNotesSeen(file, "1.1.0");
  assert.equal(await writeNotesSeen(file, ""), "");
  assert.equal(await writeNotesSeen(file, undefined), "");
  assert.equal(await writeNotesSeen(file, 42), "");
  assert.equal(await readNotesSeen(file), "1.1.0");
});

test("a corrupt record reads as nothing delivered, and the next write repairs it", async () => {
  const file = await scratch();
  await writeFile(file, "{ this is not json", "utf8");
  assert.equal(await readNotesSeen(file), "");
  await writeNotesSeen(file, "1.3.0");
  assert.equal(await readNotesSeen(file), "1.3.0");
});

// The decision above is worth nothing unless both halves are wired to it, and
// neither wire has a runtime test that would notice the other one going away:
// calling the host route with a fake api here would spawn a PowerShell warm-up
// on Windows, and the gate needs a live page. Source-level guards, in the
// spirit of test/panel-copy.test.mjs.
test("the notes route answers which version it belongs to, and which was delivered", () => {
  const source = read("src/index.js");
  const start = source.indexOf('"GET /release-notes"');
  assert.notEqual(start, -1, "the /release-notes route is gone");
  const body = source.slice(start, source.indexOf("\n  },", start));
  assert.match(body, /version:\s*pluginVersion\(\)/);
  assert.match(body, /seen:\s*await readNotesSeen\(api\.paths\.notesSeen\)/);
  assert.match(body, /readNotes\(\{ language: notesLanguage\(query\?\.get\("lang"\), settings\) \}\)/, "the notes are read in the language the page named");
});

test("the gate is mounted with the sidebar entry, not with the panel", () => {
  const source = read("lib/client.js");
  const footer = source.slice(source.indexOf("function FooterAction"), source.indexOf("// ── Settings page"));
  assert.match(footer, /h\(NotesGate, \{ t \}\)/, "the announcement no longer mounts at startup");
  const gate = source.slice(source.indexOf("function NotesGate"), source.indexOf("// ── 关于"));
  assert.match(gate, /notesDecision\(data\?\.version, data\?\.seen\)/);
  assert.match(gate, /apiSend\("POST", "\/release-notes\/seen", \{ version: shown\.version \}/);
});

test("both notes surfaces name the language the page is drawing in", () => {
  const source = read("lib/client.js");
  const calls = source.match(/apiGet\(notesPath\(t\)\)/g) ?? [];
  assert.equal(calls.length, 2, "the startup announcement and 设置 › 关于 both ask with `notesPath(t)`");
  assert.match(source, /function notesPath\(t\)/);
});

test("nothing about the record is kept in the page", () => {
  const source = read("lib/client.js");
  assert.doesNotMatch(source, /notesSeenVersion|rememberNotesVersion|NOTES_SEEN_KEY/);
});

// The announcement is a dialog like any other, so it is drawn by the same
// frame — the host's Modal. Drawing its own layer again would put it back
// outside the app's dialog tier, and firing on the first frame would race the
// sidebar it mounts with. Both are one line away from regressing silently.
test("the announcement is a host dialog, and does not land on the first frame", () => {
  const source = read("lib/client.js");
  const modal = source.slice(source.indexOf("function NotesModal"), source.indexOf("function NotesGate"));
  assert.match(modal, /return h\(\s*SeModal,/, "the announcement draws its own layer again");
  assert.match(modal, /wide: true/, "the document needs the wide frame");
  const gate = source.slice(source.indexOf("function NotesGate"), source.indexOf("// ── 关于"));
  assert.match(gate, /setTimeout\(/, "the announcement fires on the first frame again");
  assert.match(gate, /NOTES_DELAY_MS/);
});

// The tour owns the first launch. On a fresh install both dialogs want the
// screen in the same second, and the notes must not win: they announce what the
// tour is still asking about. The hand-off is one flag, and losing it puts two
// modals back on top of each other — something only a live page would notice.
test("the notes wait for the tour to finish before announcing", () => {
  const source = read("lib/client.js");
  const gate = source.slice(source.indexOf("function NotesGate"), source.indexOf("// ── 关于"));
  assert.match(gate, /guideLayer\.open \|\| waiting/, "the announcement no longer steps aside for the tour");
  assert.match(gate, /!guideLayer\.settled/, "a tour that is still deciding is not waited for");
  assert.match(gate, /GUIDE_HANDOFF_MS/, "a settings read that never answers would silence the notes for good");
  assert.match(gate, /GUIDE_POLL_MS/, "the wait has to look again, not sleep until the deadline");

  const tourStart = source.indexOf("function GuideGate");
  assert.notEqual(tourStart, -1, "the tour gate is gone");
  const tour = source.slice(tourStart, tourStart + 4000);
  const flips = tour.match(/guideLayer\.settled = true;/g) ?? [];
  assert.ok(flips.length >= 3, "settled must flip on close, on 'nothing to ask', and on a failed read");
});
