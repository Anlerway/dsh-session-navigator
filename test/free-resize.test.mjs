/**
 * The free rectangle is arithmetic: a border resize moves only the edges the border names, the floor stops that
 * pair, and a rectangle is stored as a share of the window. Pinned here is where it stops, how it reads back under
 * either rule, the CSS, and when it is drawn.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { MODAL_FREE_MIN } from "../src/domain/settings.js";
import { loadClientBundle } from "./support/client-bundle.mjs";

const EXPOSE = [
  "freeMin",
  "clampedFree",
  "centeredFreeBox",
  "restoredFree",
  "resizedFree",
  "encodeRect",
  "rectPx",
  "adaptRect",
  "FREE_HANDLES",
  "freeHandleClass",
  "placementReady",
];

/** Loaded per test: the bundle touches globalThis.window as it boots (1280×800 here). */
const api = () => loadClientBundle({ expose: EXPOSE }).test;

/** A 900×600 card at 100,100; every case below moves one thing about it. */
const CARD = { left: 100, top: 100, width: 900, height: 600 };

test("the floor is the domain's floor", () => {
  const { freeMin } = api();
  assert.deepEqual({ width: freeMin.width, height: freeMin.height }, MODAL_FREE_MIN);
});

test("a side moves its own edge and leaves the opposite one where it is", () => {
  const { resizedFree } = api();
  // East: the left edge is the anchor, so a wider card ends further right.
  assert.deepEqual(resizedFree(CARD, 50, 0, "e"), { left: 100, top: 100, width: 950, height: 600 });
  // West: the right edge is, so the card starts further left instead.
  assert.deepEqual(resizedFree(CARD, 50, 0, "w"), { left: 150, top: 100, width: 850, height: 600 });
  assert.deepEqual(resizedFree(CARD, -50, 0, "w"), { left: 50, top: 100, width: 950, height: 600 });
  // North: the bottom edge is; a card pulled up keeps its feet on the floor.
  assert.deepEqual(resizedFree(CARD, 0, -40, "n"), { left: 100, top: 60, width: 900, height: 640 });
  assert.deepEqual(resizedFree(CARD, 0, 40, "s"), { left: 100, top: 100, width: 900, height: 640 });
});

test("a side ignores the axis it does not name", () => {
  const { resizedFree } = api();
  // A pointer that wanders sideways while pulling a vertical border must not slide
  // the card: the horizontal edges were never in play.
  assert.deepEqual(resizedFree(CARD, 240, -40, "n"), { left: 100, top: 60, width: 900, height: 640 });
  assert.deepEqual(resizedFree(CARD, -240, 40, "s"), { left: 100, top: 100, width: 900, height: 640 });
  assert.deepEqual(resizedFree(CARD, 50, 240, "e"), { left: 100, top: 100, width: 950, height: 600 });
});

test("a corner moves both of its edges", () => {
  const { resizedFree } = api();
  assert.deepEqual(resizedFree(CARD, -30, -20, "nw"), { left: 70, top: 80, width: 930, height: 620 });
  assert.deepEqual(resizedFree(CARD, 30, -20, "ne"), { left: 100, top: 80, width: 930, height: 620 });
  assert.deepEqual(resizedFree(CARD, -30, 20, "sw"), { left: 70, top: 100, width: 930, height: 620 });
  assert.deepEqual(resizedFree(CARD, 30, 20, "se"), { left: 100, top: 100, width: 930, height: 620 });
});

test("the floor stops the pair, not the card", () => {
  const { resizedFree } = api();
  // Pulling west inward past the floor parks the left edge at right-560. The right
  // edge is the anchor; dragging it along is what would make the card jump.
  assert.deepEqual(resizedFree(CARD, 500, 0, "w"), { left: 440, top: 100, width: 560, height: 600 });
  assert.deepEqual(resizedFree(CARD, -900, 0, "e"), { left: 100, top: 100, width: 560, height: 600 });
  assert.deepEqual(resizedFree(CARD, 0, 500, "n"), { left: 100, top: 340, width: 900, height: 360 });
  assert.deepEqual(resizedFree(CARD, 0, -600, "s"), { left: 100, top: 100, width: 900, height: 360 });
});

test("the viewport caps a resize and the screen edge the other side", () => {
  const { resizedFree } = api();
  // 1280×800 with the 8px shadow gutter: the card may touch 1272 / 792.
  assert.deepEqual(resizedFree(CARD, 1000, 0, "e"), { left: 100, top: 100, width: 1172, height: 600 });
  assert.deepEqual(resizedFree(CARD, 0, 1000, "s"), { left: 100, top: 100, width: 900, height: 692 });
  assert.deepEqual(resizedFree(CARD, -500, 0, "w"), { left: 0, top: 100, width: 1000, height: 600 });
  assert.deepEqual(resizedFree(CARD, 0, -500, "n"), { left: 100, top: 0, width: 900, height: 700 });
});

test("a dragged card is pushed back on screen", () => {
  const { clampedFree } = api();
  assert.deepEqual(clampedFree({ left: -40, top: -30, width: 900, height: 600 }), {
    left: 0,
    top: 0,
    width: 900,
    height: 600,
  });
  // A rectangle remembered on a wide screen still fits a narrow one.
  assert.deepEqual(clampedFree({ left: 0, top: 0, width: 2000, height: 1000 }), {
    left: 0,
    top: 0,
    width: 1272,
    height: 792,
  });
  // Below the floor in both directions: the floor wins, the spot is kept.
  assert.deepEqual(clampedFree({ left: 10, top: 10, width: 100, height: 100 }), {
    left: 10,
    top: 10,
    width: 560,
    height: 360,
  });
});

test("a card with no stored rectangle restores to the stylesheet's centred box", () => {
  const { centeredFreeBox } = api();
  // 1280×800: min(1100px, 94vw) = 1100 wide, min(720px, 90vh) = 720 high, centred in the workspace.
  assert.deepEqual(centeredFreeBox({ width: 1280, height: 800 }), { left: 90, top: 40, width: 1100, height: 720 });
  // With the app chrome clearing the top, the box is centred below that edge, not in the whole window.
  assert.deepEqual(centeredFreeBox({ width: 1280, height: 800, top: 64 }), {
    left: 90,
    top: 72,
    width: 1100,
    height: 720,
  });
  // A short window loses the 8px shadow gutter from the box and keeps its top on the safe edge.
  assert.deepEqual(centeredFreeBox({ width: 700, height: 500, top: 64 }), {
    left: 21,
    top: 64,
    width: 658,
    height: 428,
  });
});

test("dragging a maximised titlebar restores the card under the pointer", () => {
  const { restoredFree } = api();
  const box = { left: 100, top: 100, width: 900, height: 600 };
  // Grabbed a quarter of the way across: the restored card puts the same quarter of its own width
  // under the pointer, so the titlebar does not jump away from the hand.
  assert.deepEqual(restoredFree(box, 320, { width: 1280, height: 800 }), {
    left: 95,
    top: 0,
    width: 900,
    height: 600,
  });
  assert.deepEqual(restoredFree(box, 960, { width: 1280, height: 800 }), {
    left: 285,
    top: 0,
    width: 900,
    height: 600,
  });
  // The restored card still obeys the screen edges and the shared chrome clearance.
  assert.deepEqual(restoredFree(box, 5000, { width: 1280, height: 800 }), {
    left: 380,
    top: 0,
    width: 900,
    height: 600,
  });
  assert.deepEqual(restoredFree(box, -100, { width: 1280, height: 800, top: 64 }), {
    left: 0,
    top: 64,
    width: 900,
    height: 600,
  });
});

test("a rectangle is stored as a share of the window and read back at this window's size", () => {
  const { encodeRect, rectPx } = api();
  // 1280×800, a 900×600 card at 100,100: the position becomes a share of the window, the size stays pixels.
  const fixed = encodeRect(CARD, "fixed", { width: 1280, height: 800 });
  assert.deepEqual(fixed, { unit: "fixed", left: 0.0781, top: 0.125, width: 900, height: 600 });
  assert.deepEqual(rectPx(fixed, { width: 1280, height: 800 }), CARD);
  // A window 320 wider: the card keeps its pixels and travels with its share, so it moves with the window
  // instead of staying on a pixel column that no longer means anything.
  assert.deepEqual(rectPx(fixed, { width: 1600, height: 800 }), { left: 125, top: 100, width: 900, height: 600 });
});

test("percent keeps the share of the window, so the card grows with it", () => {
  const { encodeRect, rectPx } = api();
  const percent = encodeRect(CARD, "percent", { width: 1280, height: 800 });
  assert.deepEqual(percent, { unit: "percent", left: 0.0781, top: 0.125, width: 0.7031, height: 0.75 });
  assert.deepEqual(rectPx(percent, { width: 1280, height: 800 }), CARD);
  // The same rectangle in a 1600×1000 window: every edge is that share of the larger window.
  assert.deepEqual(rectPx(percent, { width: 1600, height: 1000 }), {
    left: 125,
    top: 125,
    width: 1125,
    height: 750,
  });
});

test("a switch of mode keeps the pixels and only changes the rule", () => {
  const { adaptRect, rectPx } = api();
  const view = { width: 1280, height: 800 };
  const fixed = { unit: "fixed", left: 0.0781, top: 0.125, width: 900, height: 600 };
  const percent = adaptRect(fixed, "percent", view);
  assert.equal(percent.unit, "percent");
  assert.deepEqual(rectPx(percent, view), rectPx(fixed, view), "the card does not move");
  assert.deepEqual(adaptRect(percent, "fixed", view), fixed);
  // Already the rule in force: the same object, so a render that changes nothing costs nothing.
  assert.equal(adaptRect(fixed, "fixed", view), fixed);
});

test("a rectangle too big for the window is folded back inside", () => {
  const { rectPx } = api();
  // 700×500 cannot hold a 900×600 card: the viewport wins over the stored size, and the card sits as far
  // inside as it can rather than hanging half off-screen where no border can be grabbed.
  assert.deepEqual(
    rectPx({ unit: "fixed", left: 0.5, top: 0.5, width: 900, height: 600 }, { width: 700, height: 500 }),
    { left: 8, top: 8, width: 692, height: 492 },
  );
  // A share of nothing is nothing: with no measured window a percent rectangle is not placed at all, rather
  // than guessed at and corrected on the first real frame.
  assert.equal(rectPx({ unit: "percent", left: 0.5, top: 0.5, width: 0.5, height: 0.5 }, { width: 0, height: 0 }), null);
});

test("a card with nowhere to be is not drawn until it knows where", () => {
  const { placementReady } = api();
  // Nothing yet: a frame here is the stylesheet's default box, and the answer arriving on top of it is the
  // jump. Across a DSH restart nothing can be known, because the port — and so localStorage — is new.
  assert.equal(placementReady({ docked: false, phase: "loading", rect: null }), false);
  // The rectangle this run's last open painted is enough to land straight away, jump-free.
  assert.equal(placementReady({ docked: false, phase: "loading", rect: CARD }), true);
  assert.equal(placementReady({ docked: false, phase: "ready", rect: null }), true);
  // A failed first answer is still drawn: an error needs a surface to appear on.
  assert.equal(placementReady({ docked: false, phase: "error", rect: null }), true);
  // The side rail is sized by the host's pane, so a column never waits for a rectangle.
  assert.equal(placementReady({ docked: true, phase: "loading", rect: null }), true);
});

test("dragging, resizing and the centred box stay below DSH's upper chrome", () => {
  const previous = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ paddingTop: "64px" });
  try {
    const { clampedFree, resizedFree, rectPx, adaptRect } = api();
    assert.deepEqual(clampedFree({ left: -40, top: -30, width: 900, height: 600 }), {
      left: 0,
      top: 64,
      width: 900,
      height: 600,
    });
    // The top inset is taken out of the available height as well as the top position.
    assert.deepEqual(clampedFree({ left: 0, top: 0, width: 2000, height: 1000 }), {
      left: 0,
      top: 64,
      width: 1272,
      height: 728,
    });
    assert.equal(clampedFree({ left: 100, top: 1000, width: 900, height: 600 }).top, 200, "the bottom edge still bounds a move");
    assert.deepEqual(resizedFree(CARD, 0, -500, "n"), { left: 100, top: 64, width: 900, height: 636 });
    assert.deepEqual(resizedFree(CARD, 0, 1000, "s"), { left: 100, top: 100, width: 900, height: 692 });
    const view = { width: 700, height: 500, top: 64 };
    assert.deepEqual(rectPx({ unit: "fixed", left: 0.5, top: 0.5, width: 900, height: 600 }, view), {
      left: 8,
      top: 72,
      width: 692,
      height: 428,
    });
    const percent = { unit: "percent", left: 0.5, top: 0, width: 0.5, height: 0.5 };
    assert.deepEqual(rectPx(percent, { width: 1280, height: 800, top: 64 }), { left: 640, top: 64, width: 640, height: 400 });
    const fixed = adaptRect(percent, "fixed", { width: 1280, height: 800, top: 64 });
    assert.deepEqual(rectPx(fixed, { width: 1280, height: 800, top: 64 }), rectPx(percent, { width: 1280, height: 800, top: 64 }));
  } finally {
    if (previous === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = previous;
  }
});

test("centred, dragged and maximized cards share the chrome clearance safe top", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const shell = [...css.matchAll(/\.se-shell\{([^}]*)\}/g)].map((match) => match[1]).find((body) => body.includes("--se-safe-top")) ?? "";
  assert.match(shell, /--se-safe-top:\s*var\(--dsh-frame-top-clearance, max\(24px, var\(--dsh-frame-overlay-top, 24px\)\)\)/);
  assert.match(shell, /inset:\s*var\(--se-safe-top\) 0 0/);
  assert.match(shell, /max-height:\s*calc\(100vh - var\(--se-safe-top\) - 8px\)/);
  const free = /\.se-shell\[data-placed="free"\]\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(free, /max-height:\s*calc\(100vh - var\(--se-safe-top\) - 8px\)/);
  const src = readFileSync(new URL("../src/client/18-panel-mount-and-sidebar.js", import.meta.url), "utf8");
  assert.ok(src.includes("padding-top:var(--dsh-frame-top-clearance, max(24px, var(--dsh-frame-overlay-top, 24px)))"), "the probe measures the same safe top");
});

test("a maximised card starts at the shared safe top, and detach leads the window buttons", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const rule = /\.se-shell\[data-maximized="true"\]\{([^}]*)\}/.exec(css)?.[1] ?? "";
  // Maximized uses the same clearance edge as the centred and dragged cards; the overlay
  // breathing room is only its fallback, and JS never reads a length out of computed style.
  assert.match(rule, /inset:\s*var\(--se-safe-top\) 0 0/);
  assert.match(rule, /margin:\s*0/);
  // The 8px shadow gutter a dragged card keeps is what would hold it off the right and bottom edges;
  // a card against three edges has no corner left to round.
  assert.match(rule, /max-width:\s*none/);
  assert.match(rule, /max-height:\s*none/);
  assert.match(rule, /border-radius:\s*0/);
  const src = readFileSync(new URL("../src/client/18-panel-mount-and-sidebar.js", import.meta.url), "utf8");
  const detach = src.indexOf('key: "detach"');
  const maximize = src.indexOf('key: "maximize"');
  assert.ok(detach > 0 && maximize > detach, "detach leads the window buttons");
  assert.ok(!src.includes("maximizedPx") && !src.includes("chromeInset"), "the stylesheet places the maximised card");
});

test("eight handles, corners over edges", () => {
  const { FREE_HANDLES, freeHandleClass } = api();
  assert.deepEqual([...FREE_HANDLES].sort(), ["e", "n", "ne", "nw", "s", "se", "sw", "w"]);
  // Corners come after the sides so they win the overlap at the panel's corners.
  const lastSide = Math.max(...["n", "e", "s", "w"].map((dir) => FREE_HANDLES.indexOf(dir)));
  const firstCorner = Math.min(...["nw", "ne", "sw", "se"].map((dir) => FREE_HANDLES.indexOf(dir)));
  assert.ok(firstCorner > lastSide, "corners are drawn after the edges");
  assert.equal(freeHandleClass("se"), "se-corner se-corner-se");
  assert.equal(freeHandleClass("nw"), "se-corner se-corner-nw");
  assert.equal(freeHandleClass("w"), "se-edge se-edge-w");
});

test("the stylesheet gives every emitted handle a cursor", () => {
  const { FREE_HANDLES, freeHandleClass } = api();
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  for (const dir of FREE_HANDLES) {
    const selector = ".se-shell ." + freeHandleClass(dir).split(" ").pop();
    assert.ok(css.includes(selector + "{"), "panel.css describes " + selector);
  }
  // A side that names its axis is the only way a pointer learns which way to pull.
  assert.ok(/.se-shell .se-edge-n\{[^}]*cursor: ns-resize/.test(css));
  assert.ok(/\.se-shell \.se-edge-w\{[^}]*cursor: ew-resize/.test(css));
});

test("the frame outranks the status bar and paints nothing", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const statusZ = Number(/\.se-shell \.status\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  const frameZ = Number(/\.se-shell \.se-edge,[\s\S]{0,40}\.se-shell \.se-corner\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  // The status bar owns the panel's last 28px. A frame underneath it is a bottom edge
  // that cannot be grabbed, which is exactly how this shipped once.
  assert.ok(statusZ > 0 && frameZ > statusZ, "the handles must outrank the status bar");
  // Nothing is painted: a wash on a 5px strip reads as a bar lying across the panel, and
  // it is only visible because the pointer happens to be near the frame anyway.
  assert.doesNotMatch(css, /\.se-shell \.se-(edge|corner)[^{]*\{[^}]*background/, "the frame paints nothing");
  // 12px is the corner size *and* where each strip stops, so no pixel of the frame is dead.
  assert.ok(/\.se-shell \.se-corner\{ width: 12px; height: 12px; \}/.test(css));
  assert.ok(/\.se-shell \.se-edge-n\{ top: 0; left: 12px; right: 12px;/.test(css));
  assert.ok(/\.se-shell \.se-edge-w\{ left: 0; top: 12px; bottom: 12px;/.test(css));
  assert.ok(!css.includes("se-grip"), "nothing on the frame is drawn");
});
