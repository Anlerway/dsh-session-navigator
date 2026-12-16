/**
 * The tour's step list and where a returning user lands: a fresh install walks every question from the welcome
 * card, and a document that already finished an older tour is shown only the question this build added. The
 * strip ships off, so without that one step nobody would ever hear it exists.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: internals } = loadClientBundle({
  expose: ["GUIDE_STEPS", "GUIDE_VERSION", "guideDecision", "guideStartStep", "GuideStripArt"],
});

test("the tour asks the strip first among the new steps and closes on a summary", () => {
  assert.deepEqual(internals.GUIDE_STEPS, [
    "welcome",
    "open",
    "entry",
    "sidebar",
    "switch",
    "dim",
    "strip",
    "wallpaper",
    "done",
  ]);
});

test("the closing page is the last one and follows the wallpaper question directly", () => {
  const steps = internals.GUIDE_STEPS;
  assert.equal(steps.at(-1), "done");
  assert.equal(steps.at(-2), "wallpaper");
});

test("a fresh document opens at the welcome card", () => {
  assert.equal(internals.guideDecision(""), "offer");
  assert.equal(internals.guideStartStep(""), 0);
});

test("a document older than the 1.3.0 tour is walked from the top", () => {
  assert.equal(internals.guideDecision("1.2.9"), "offer");
  assert.equal(internals.guideStartStep("1.2.9"), 0);
});

test("a document that finished 1.3.0 lands on the strip step", () => {
  const index = internals.GUIDE_STEPS.indexOf("strip");
  assert.ok(index > 0);
  assert.equal(internals.guideDecision("1.3.0"), "offer");
  assert.equal(internals.guideStartStep("1.3.0"), index);
});

test("a document from the internal 1.3.1 build still starts at the strip step", () => {
  const index = internals.GUIDE_STEPS.indexOf("strip");
  assert.ok(index > 0);
  assert.equal(internals.guideDecision("1.3.1"), "offer");
  assert.equal(internals.guideStartStep("1.3.1"), index);
});

test("a name this build does not know is a tour this build has not shown", () => {
  // a build from another branch, or a rollback onto an older one: the recorded name proves some tour was
  // finished, not this one. Comparing order instead would stand this tour down for good on that machine.
  const index = internals.GUIDE_STEPS.indexOf("wallpaper");
  assert.equal(internals.guideDecision("1.9.9"), "offer");
  assert.equal(internals.guideStartStep("1.9.9"), index);
});

test("a document that finished this tour is not offered one at all", () => {
  assert.equal(internals.guideDecision(internals.GUIDE_VERSION), "idle");
  assert.equal(internals.guideStartStep(internals.GUIDE_VERSION), 0);
});

test("the drawn strip is a row of three tabs over the conversation's title bar", () => {
  const art = internals.GuideStripArt();
  // the band and the title bar under it: the row lands above the title, and the picture has to show that line
  const band = art.children[0];
  assert.equal(band.props.className, "se-guide-strip");
  assert.match(band.children[1].props.className, /^se-guide-strip-head\b/);
  const tabs = band.children[0].children;
  assert.equal(tabs.length, 3);
  for (const tab of tabs) {
    assert.match(tab.props.className, /^se-guide-tab\b/);
    const marks = tab.children.filter((child) => child?.props?.className === "se-guide-tab-x");
    assert.equal(marks.length, 1);
    assert.equal(marks[0].children[0], "×");
  }
  const classes = tabs.map((tab) => tab.props.className);
  assert.equal(classes.filter((name) => name.includes("is-current")).length, 1);
  assert.equal(classes.filter((name) => name.includes("is-done")).length, 1);
});
