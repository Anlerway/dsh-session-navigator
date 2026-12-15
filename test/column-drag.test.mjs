/**
 * Column resizing in a pane narrower than the stored widths: the separator follows the pointer
 * from the width actually drawn, and the automatic name squeeze does not cancel that movement.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({ expose: ["fittedColumnName", "columnResizeWidth"] });
const fit = api.fittedColumnName;
// full density: tags 116 + note 150 + updated 104 + size 74 + status 78
const OTHER = 522;
const STORED_NAME = 260;

test("a squeezed pane draws the name narrower without changing its stored width", () => {
  assert.equal(fit(STORED_NAME, 1000, OTHER, null, "full"), 260);
  assert.equal(fit(STORED_NAME, 800, OTHER, null, "full"), 202);
  assert.equal(fit(STORED_NAME, 660, OTHER, null, "full"), 110);
  assert.equal(fit(260, 0, OTHER, null, "full"), 260);
});

test("dragging another column starts from its drawn width and the name stays frozen", () => {
  const hold = { width: 202, pane: 800, mode: "full" };
  const startX = 100;
  const pointerX = startX + 30;
  const tags = api.columnResizeWidth("tags", 116, startX, pointerX);
  assert.equal(tags, 146);
  const othersNow = OTHER - 116 + tags;
  // Without the hold the automatic fit would take all 30px from the name, leaving the tag's
  // right separator stationary. The frozen name gives the pointer's 30px to that separator.
  assert.equal(fit(STORED_NAME, 800, othersNow, null, "full"), 172);
  assert.equal(fit(STORED_NAME, 800, othersNow, hold, "full"), 202);
  assert.equal(202 + tags - (202 + 116), pointerX - startX);
  assert.equal(fit(STORED_NAME, 800, othersNow, hold, "full"), 202, "releasing the pointer must not make the row jump back");
});

test("growing the pane grows the name from the frozen width; shrinking below the drag gives it back", () => {
  const hold = { width: 202, pane: 800, mode: "full" };
  const othersNow = OTHER + 30;
  assert.equal(fit(STORED_NAME, 810, othersNow, hold, "full"), 202);
  assert.equal(fit(STORED_NAME, 830, othersNow, hold, "full"), 202);
  assert.equal(fit(STORED_NAME, 850, othersNow, hold, "full"), 222);
  assert.equal(fit(STORED_NAME, 790, othersNow, hold, "full"), 192, "the frozen width gives back exactly what the pane lost");
  assert.equal(fit(STORED_NAME, 800, othersNow, hold, "full"), 202);
  assert.equal(fit(STORED_NAME, 720, othersNow, hold, "full"), 122);
  assert.equal(fit(STORED_NAME, 700, othersNow, hold, "full"), 110, "the name floor still holds");
  assert.equal(fit(STORED_NAME, 800, othersNow, hold, "mid"), 172, "another density never inherits the old hold");
  const roomy = { width: 260, pane: 1000, mode: "full" };
  assert.equal(fit(STORED_NAME, 850, OTHER, roomy, "full"), 252, "an unsqueezed drag still follows the normal fit when the pane shrinks");
});

test("dragging the name uses its rendered width, like every other separator", () => {
  // At pane 800 the stored 260px name is drawn at 202px. A 20px right drag must yield 222px,
  // not 280px computed from the stored value with 78px of dead travel.
  const width = api.columnResizeWidth("name", 202, 100, 120);
  assert.equal(width, 222);
  const hold = { width, pane: 800, mode: "full" };
  assert.equal(fit(width, 800, OTHER, hold, "full"), 222);
  // Even when the fitted width is capped by the pane, the held width keeps the separator under
  // the pointer until the normal pane squeeze takes over.
  assert.equal(fit(260, 800, OTHER, { width: 260, pane: 800, mode: "full" }, "full"), 260);
  assert.equal(api.columnResizeWidth("name", 202, 100, 0), 110);
  assert.equal(api.columnResizeWidth("name", 260, 100, 900), 480);
});

test("the other columns keep their own drag limits", () => {
  assert.equal(api.columnResizeWidth("size", 74, 100, 0), 54);
  assert.equal(api.columnResizeWidth("size", 74, 100, 900), 480);
  assert.equal(api.columnResizeWidth("status", 78, 100, 0), 64);
  assert.equal(api.columnResizeWidth("updated", 104, 100, 80), 84);
});
