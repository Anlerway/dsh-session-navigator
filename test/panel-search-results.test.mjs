/**
 * Floating-panel search: one row per enabled piece of evidence, with the official match intact.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: ["panelContentHitOf", "listSearchEvidenceOf", "DEFAULT_SEARCH_SCOPES"],
});

const session = {
  id: "s-1",
  title: "Release notes",
  displayTitle: "Release notes",
  workspaceTitle: "Library",
  tags: ["release", "notes"],
  note: "Release checklist",
  activityAt: 9_000,
  archived: false,
};
const official = {
  sessionId: "s-1",
  title: "Release notes",
  match: {
    field: "response",
    seq: 17,
    time: 12_345,
    snippet: "The release is ready",
    highlights: [{ start: 4, end: 11 }],
  },
};
const scopes = { place: "all", name: true, tags: true, note: true, content: true };

test("the official hit keeps its excerpt, highlight ranges and durable position", () => {
  const entry = api.panelContentHitOf(official);
  assert.deepEqual(entry, {
    id: "s-1",
    sessionId: "s-1",
    snippet: "The release is ready",
    field: "response",
    match: {
      field: "response",
      seq: 17,
      time: 12_345,
      snippet: "The release is ready",
      highlights: [{ start: 4, end: 11 }],
    },
  });
  assert.notEqual(entry.match.highlights, official.match.highlights);
  assert.equal(api.panelContentHitOf({ match: official.match }), null);
  assert.equal(api.panelContentHitOf(null), null);
  assert.deepEqual(api.panelContentHitOf({ sessionId: "s-1", match: null }).match.highlights, []);
});

test("a session expands into separately keyed title, tag, note and content rows", () => {
  const rows = api.listSearchEvidenceOf(session, "release", scopes, official);
  assert.deepEqual(rows.map((row) => row.field), [undefined, "tags", "note", "response"]);
  assert.deepEqual(rows.map((row) => row.snippet), [undefined, "release", "Release checklist", "The release is ready"]);
  assert.equal(new Set(rows.map((row) => row.rowKey)).size, 4);
  assert.ok(rows.every((row) => row.id === "s-1" && row.title === "Release notes"));
  assert.equal(rows.filter((row) => row.source === "content").length, 1);
  const content = rows[3];
  assert.equal(content.source, "content");
  assert.equal(content.contentMatch, true);
  assert.deepEqual(content.highlights, [{ start: 4, end: 11 }]);
  assert.deepEqual(content.jump, { seq: 17, field: "response" });
  assert.ok(rows.slice(0, 3).every((row) => row.source === undefined && row.contentMatch === undefined && row.jump === undefined));
  assert.equal(rows[1].highlights[0].start, 0);
  assert.equal(rows[1].highlights[0].end, 7);
  assert.ok(rows[2].highlights.some((range) => range.start === 0 && range.end === 7));
});

test("only enabled fields contribute evidence rows", () => {
  const titleOnly = api.listSearchEvidenceOf(session, "release", { ...scopes, tags: false, note: false, content: false }, official);
  assert.deepEqual(titleOnly.map((row) => row.rowKey), ["search:s-1:title"]);
  assert.equal(titleOnly[0].snippet, undefined);
  const metadata = api.listSearchEvidenceOf(session, "release", { ...scopes, name: false, content: false }, official);
  assert.deepEqual(metadata.map((row) => row.field), ["tags", "note"]);
  const contentOnly = api.listSearchEvidenceOf(session, "release", { ...scopes, name: false, tags: false, note: false }, official);
  assert.deepEqual(contentOnly.map((row) => row.rowKey), ["search:s-1:content"]);
  assert.equal(contentOnly[0].source, "content");
  // Content evidence must not appear when the official index has nothing for this session.
  const noEvidence = api.listSearchEvidenceOf(session, "missing", { ...scopes, name: false, tags: false, note: false }, null);
  assert.deepEqual(noEvidence.map((row) => row.rowKey), ["search:s-1:name"]);
  assert.equal(noEvidence[0].source, undefined);
});

test("identifier-only matches keep a plain row; several tags each get a row", () => {
  const plain = api.listSearchEvidenceOf(session, "s-1", scopes, null);
  assert.equal(plain.length, 1);
  assert.equal(plain[0].rowKey, "search:s-1:name");
  assert.equal(plain[0].source, undefined);
  assert.equal(plain[0].field, undefined);
  const tags = api.listSearchEvidenceOf({ ...session, tags: ["preview", "review", "release"] }, "re", { ...scopes, content: false }, null);
  assert.deepEqual(tags.filter((row) => row.field === "tags").map((row) => row.snippet), ["preview", "review", "release"]);
});
