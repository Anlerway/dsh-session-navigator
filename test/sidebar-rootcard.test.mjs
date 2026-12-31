/**
 * The root drop card is fixed outside the scrolling rail. Its vertical anchor is the middle
 * of the sidebar itself, not the top of the list or the middle of the viewport.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: client } = loadClientBundle({ expose: ["sidebarRootCardPlacement"] });
const place = client.sidebarRootCardPlacement;
const card = { width: 224, height: 78 };

test("the root card's center follows the sidebar rail's vertical midpoint", () => {
  const tall = place({ left: 16, right: 288, top: 48, width: 272, height: 900 }, card, { width: 1440, height: 1000 });
  assert.deepEqual(tall, { left: 298, top: 459 }, "top = 48 + 900 / 2 - 78 / 2, beside the rail");

  // Measured in the desktop host: the slot continues below the window and is clipped there.
  // Hidden overflow must not pull the card below the visible rail's midpoint.
  const clippedRail = place({ left: 8, right: 272, top: 326, width: 264, height: 832, bottom: 1158 }, card, { width: 1707, height: 1019 });
  assert.deepEqual(clippedRail, { left: 282, top: 634 }, "center of the visible intersection [326, 1019], not hidden overflow");


  const lowerRail = place({ left: 16, right: 288, top: 120, width: 272, height: 400 }, card, { width: 1440, height: 1000 });
  assert.deepEqual(lowerRail, { left: 298, top: 281 }, "a rail that is not full-height still centers on its own box");
});

test("the root card stays visible when the rail runs past a viewport edge", () => {
  const above = place({ left: 16, right: 288, top: -40, width: 272, height: 100 }, card, { width: 1440, height: 800 });
  assert.equal(above.top, 8, "clamped to the top viewport margin");
  const below = place({ left: 16, right: 288, top: 900, width: 272, height: 200 }, card, { width: 1440, height: 800 });
  assert.equal(below.top, 714, "clamped to the bottom viewport margin");
  const noRail = place(null, card, { width: 1024, height: 768 });
  assert.deepEqual(noRail, { left: 8, top: 345 }, "without a measured rail, falls back to the viewport center");
});

test("horizontal placement keeps its beside-the-rail preference and flips or clamps if needed", () => {
  const rail = { left: 300, right: 560, top: 100, height: 500 };
  assert.equal(place(rail, card, { width: 800, height: 800 }).left, 66, "flips to the rail's left when the right side cannot fit");
  const narrow = place({ left: 16, right: 288, top: 100, height: 500 }, card, { width: 300, height: 800 });
  assert.equal(narrow.left, 8, "never leaves the viewport on a narrow window");
});
