/**
 * A crowded list scrolls; it never squeezes its rows, which would hide the rest past
 * the fold and change what a click means. `.listbody` alone scrolls (no height of its
 * own); rows are `flex:0 0 auto`; both `min-height:0` links stay or no scrollbar appears.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const lines = source.split("\n");

/** The declarations of one one-rule-per-line stylesheet: `selector + "{"` matches the rule, not a descendant. */
function declarations(selector) {
  const line = lines.find((text) => text.startsWith(selector + "{"));
  assert.ok(line, `the stylesheet declares ${selector}`);
  assert.ok(line.endsWith("}"), `${selector} is one full rule on one line`);
  const body = line.slice(selector.length + 1, -1);
  return new Set(
    body
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

const has = (set, declaration) => assert.ok(set.has(declaration), `missing declaration: ${declaration}`);
const lacksPrefix = (set, prefix) => {
  const found = [...set].filter((declaration) => declaration.startsWith(prefix));
  assert.deepEqual(found, [], `no ${prefix} declaration belongs here`);
};

test("the list body is the scroller and nothing else", () => {
  const body = declarations(".se-shell .listbody");
  has(body, "overflow:auto");
  has(body, "min-height:0");
  // A nested scroller keeps the wheel from reaching the page at the end of the list.
  has(body, "overscroll-behavior:contain");
  // Height comes from the pane, never the row count: overflow scrolls, it does not clip.
  lacksPrefix(body, "height:");
  lacksPrefix(body, "max-height:");
});

test("the flex chain can shrink, so the scrollbar appears", () => {
  // Both links are load-bearing: without min-height:0 the child keeps its content height.
  has(declarations(".se-shell .body"), "min-height:0");
  // The pane clips, the body scrolls: a long list must not push the command bar off.
  has(declarations(".se-shell .pane-list"), "overflow:hidden");
});

test("rows, tree rows and group headers keep their height under pressure", () => {
  for (const selector of [".se-shell .row", ".se-shell .trow", ".se-shell .grp"]) {
    has(declarations(selector), "flex:0 0 auto");
  }
});

test("row heights stay fixed literals", () => {
  // Not the row count, not a calc() over the viewport: crowded rows stay 32px, not 20px.
  has(declarations(".se-shell .row"), "height:32px");
  has(declarations(".se-shell .trow"), "height:26px");
  has(declarations(".se-shell .grp"), "height:30px");
});
