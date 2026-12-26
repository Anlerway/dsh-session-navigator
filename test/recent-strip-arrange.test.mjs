/**
 * Opened-mode tab organization: pure reordering, menu and bulk-close rules; then pointer drag,
 * animated landing, edge scrolling and the accessible context menu through the shipped strip component.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertGestureFinished, event, ghostNode, itemNodes, loadClassic, loadInteractive, menuItems, menuNode, mountOpened, movePointer, openInOrder, pressTab, releasePointer, rightClick, session, stripClass, tabNodes, tick, titlesOf, wait } from "./support/recent-strip-harness.mjs";

test("dragging places a tab on either half of a target without mutating the stored order", () => {
  const { api } = loadClassic();
  const ids = ["a", "b", "c", "d"];
  const original = ids.slice();
  assert.deepEqual(api.moveStripTabIds(ids, "d", "b", false), ["a", "d", "b", "c"], "left half inserts before");
  assert.deepEqual(api.moveStripTabIds(ids, "a", "c", true), ["b", "c", "a", "d"], "right half inserts after");
  assert.deepEqual(api.moveStripTabIds(ids, "b", "d", false), ["a", "c", "b", "d"], "moving rightwards goes before the target");
  assert.deepEqual(ids, original, "the preview never edits the caller's row");
  for (const [id, target, after] of [["b", "a", true], ["c", "d", false], ["d", "c", true], ["a", "b", false]]) {
    assert.equal(api.moveStripTabIds(ids, id, target, after), null, "the half already occupied is not a move: " + id + " on " + target);
  }
  assert.equal(api.moveStripTabIds(ids, "a", "a", true), null, "self drop");
  assert.equal(api.moveStripTabIds(ids, "missing", "a", true), null, "unknown source");
  assert.equal(api.moveStripTabIds(ids, "a", "missing", true), null, "unknown target");
  assert.equal(api.moveStripTabIds([], "a", "b", true), null, "empty row");
});

test("moving an opened tab changes only its place: the current session does not switch or append again", () => {
  const { api, opened } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b", "c", "d"], "d");
  const before = api.openedTabs.version;
  assert.equal(api.moveOpenedTab("a", "d", true), true);
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.current, "d", "rearranging is not navigation");
  assert.equal(api.openedTabs.version, before + 1);
  assert.deepEqual(opened, [], "no session was opened");
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"]);
  for (const id of ["b", "c", "d", "a"]) list.byId[id].retainedBy = { mainView: id === "b" ? 1 : 0 };
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"], "the current tab stays where it was put instead of joining on the right");
  for (const id of ["b", "c", "d", "a"]) list.byId[id].retainedBy = { mainView: id === "a" ? 1 : 0 };
  assert.deepEqual(api.stripRows(list, {}, api.stripPrefs.snapshot()).rows.map((row) => row.id), ["b", "c", "d", "a"], "returning to a moved tab does not duplicate it");
  const stable = api.openedTabs.version;
  assert.equal(api.moveOpenedTab("a", "d", true), false, "already immediately after d");
  assert.equal(api.openedTabs.version, stable, "a no-op does not redraw or touch the row");
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
});

// ── pure bulk close rules ──────────────────────────────────────────────────────────────────────────────────

test("menu targets follow row order and never include the anchor", () => {
  const { api } = loadClassic();
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(api.stripCloseTargets("b", "others", ids), ["a", "c", "d"]);
  assert.deepEqual(api.stripCloseTargets("b", "left", ids), ["a"]);
  assert.deepEqual(api.stripCloseTargets("b", "right", ids), ["c", "d"]);
  assert.deepEqual(api.stripCloseTargets("a", "left", ids), [], "leftmost has nothing on its left");
  assert.deepEqual(api.stripCloseTargets("d", "right", ids), [], "rightmost has nothing on its right");
  assert.deepEqual(api.stripCloseTargets("a", "others", ids), ["b", "c", "d"]);
  assert.deepEqual(api.stripCloseTargets("x", "others", ids), [], "a vanished tab has no targets");
  assert.deepEqual(api.stripCloseTargets("b", "all", ids), [], "unknown command");
  assert.deepEqual(api.stripCloseTargets(undefined, "left", ids), []);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
});

test("closing other tabs on a background anchor keeps the tab on screen", () => {
  const { api, opened } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b", "c", "d"], "b");
  const before = api.openedTabs.version;
  const targets = api.closeOpenedTabs("b", "others", "b");
  assert.deepEqual(targets, ["a", "c", "d"]);
  assert.deepEqual(api.openedTabs.ids, ["b"]);
  assert.equal(api.openedTabs.version, before + 1, "one redraw for the whole bulk command");
  assert.deepEqual(opened, [], "the current tab was the anchor, so nothing needed opening");
  assert.deepEqual(Object.keys(list.byId), ["a", "b", "c", "d"], "the sessions themselves are untouched");
});

test("closing tabs to a side walks to the anchor when the current session lies among them", () => {
  const { api, opened } = loadInteractive();
  openInOrder(api, ["a", "b", "c", "d"], "b");
  assert.deepEqual(api.closeOpenedTabs("c", "left", "b"), ["a", "b"]);
  assert.deepEqual(api.openedTabs.ids, ["c", "d"], "c survives, d was on the other side");
  assert.deepEqual(opened, ["c"], "the anchor takes the screen before c's left neighbours leave");
  const before = api.openedTabs.version;
  assert.deepEqual(api.closeOpenedTabs("c", "left", "c"), [], "now nothing is on its left");
  assert.deepEqual(api.openedTabs.ids, ["c", "d"]);
  assert.equal(api.openedTabs.version, before, "an already-empty command does not publish a change");
  assert.deepEqual(api.closeOpenedTabs("c", "right", "c"), ["d"]);
  assert.deepEqual(api.openedTabs.ids, ["c"]);
  assert.deepEqual(opened, ["c"], "closing the right side while c is on screen does not navigate");
  assert.deepEqual(api.closeOpenedTabs("c", "others", "c"), []);
  assert.deepEqual(api.openedTabs.ids, ["c"], "the anchor is always kept");
});

test("a refused switch makes a bulk close atomic", () => {
  const { api, opened } = loadInteractive({ openSession: false });
  openInOrder(api, ["a", "b", "c", "d"], "d");
  const before = api.openedTabs.version;
  assert.deepEqual(api.closeOpenedTabs("b", "others", "d"), [], "d is on screen and would be closed, but b cannot open");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "not even a stays closed after the refusal");
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);
  assert.deepEqual(api.closeOpenedTabs("d", "right", "d"), [], "nothing to close anyway");
});

test("the popup opens beside the pointer, flips before an edge, and clamps to the viewport margin", () => {
  const { api } = loadClassic();
  const viewport = { width: 1280, height: 800 };
  const size = { width: 188, height: 98 };
  assert.deepEqual(api.stripMenuPosition(100, 100, viewport, size), { left: 100, top: 100 });
  assert.deepEqual(api.stripMenuPosition(1200, 300, viewport, size), { left: 1012, top: 300 }, "no room on the right, so flip left of the pointer");
  assert.deepEqual(api.stripMenuPosition(300, 750, viewport, size), { left: 300, top: 652 }, "no room below, so flip above the pointer");
  assert.deepEqual(api.stripMenuPosition(1279, 799, viewport, size), { left: 1084, top: 694 }, "a pointer on the last pixel still leaves an 8px margin");
  assert.deepEqual(api.stripMenuPosition(1200, 750, viewport, { width: 220, height: 110 }), { left: 980, top: 640 }, "the measured box decides the flip");
  assert.deepEqual(api.stripMenuPosition(2, 2, viewport, size), { left: 8, top: 8 }, "cannot hang off the top or left");
  assert.deepEqual(api.stripMenuPosition(undefined, NaN, viewport, size), { left: 8, top: 8 }, "missing coordinates fall back to the margin");
});

// ── rendered bindings ──────────────────────────────────────────────────────────────────────────────────────

test("only an opened row of several tabs arms the press gesture; the chip and its close button stay ordinary buttons", () => {
  const { api } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b"], "b");
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const opened = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const items = itemNodes(opened);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(typeof item.props.onContextMenu, "function");
    assert.match(item.props["data-se-tab-id"], /^[ab]$/);
    assert.equal(item.props.onPointerDown, undefined, "the gesture belongs to the tab button, not the wider item wrapper");
    assert.equal(typeof item.children[0].props.onPointerDown, "function");
    assert.equal(item.children[0].props.draggable, undefined, "no native HTML drag ghost is exposed");
    assert.equal(typeof item.children[0].props.onAuxClick, "function", "a middle click on the tab closes it");
    assert.equal(item.children[1].props.draggable, undefined, "the close button is never a drag handle");
    assert.equal(item.children[1].props.onPointerDown, undefined);
    assert.equal(typeof item.children[1].props.onClick, "function", "a plain press on × still closes the tab");
    assert.equal(item.children[1].props.onContextMenu, undefined, "it does not own the menu either");
    assert.equal(item.children[1].props.onAuxClick, undefined, "the × only needs its ordinary click");
  }

  api.stripPrefs.set({ enabled: true, mode: "recent" });
  const recent = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  for (const item of itemNodes(recent)) {
    assert.equal(item.props.onContextMenu, undefined, "recent mode is a ranking, not a curated row");
    assert.equal(item.props["data-se-tab-id"], undefined);
    assert.equal(item.children[0].props.draggable, undefined);
    assert.equal(item.children[0].props.onPointerDown, undefined, "recent mode is a ranking and cannot be rearranged");
    assert.equal(item.children[0].props.onAuxClick, undefined, "recent mode is read-only, so a middle click does nothing");
    assert.equal(item.children.length, 1, "and it still has no close button");
  }
});

test("a lone opened tab has neither a drag gesture nor close button, but still opens its disabled-safe menu", () => {
  const { api } = loadInteractive();
  const { list } = openInOrder(api, ["a"], "a");
  api.stripPrefs.set({ enabled: true, mode: "opened" });
  const tree = api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) });
  const [item] = itemNodes(tree);
  assert.equal(item.children[0].props.draggable, undefined);
  assert.equal(item.children[0].props.onDragStart, undefined);
  assert.equal(item.children[0].props.onPointerDown, undefined);
  assert.equal(item.children[0].props.onAuxClick, undefined, "a lone tab has no close action for the middle button");
  assert.equal(typeof item.props.onContextMenu, "function", "right-click still opens the popup so all three unavailable commands can be discovered");
});

test("a middle click closes an opened tab through its close handler and opens the left neighbour first for the current one", () => {
  const { api, opened } = loadInteractive();
  const { list } = openInOrder(api, ["a", "b", "c", "d"], "c");
  const render = () => tabNodes(api.RecentStrip({ t: (key) => key, useSessions: () => list, useWorkspaces: () => ({}) }));
  const sessions = Object.keys(list.byId);
  const [first] = render();
  for (const button of [0, 2]) {
    const press = event({ button, currentTarget: first, target: first });
    first.props.onAuxClick(press);
    assert.equal(press.defaultPrevented, false, `button ${button} is not a middle click`);
  }
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "only the middle button closes a tab");
  assert.deepEqual(opened, [], "a primary click would have navigated, but the middle button does not activate the tab");

  const background = event({ button: 1, currentTarget: first, target: first });
  first.props.onAuxClick(background);
  assert.equal(background.defaultPrevented, true, "the middle press must not start autoscroll");
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d"], "the background tab leaves the strip");
  assert.deepEqual(opened, [], "closing a background tab leaves the current session alone");
  assert.deepEqual(Object.keys(list.byId), sessions, "closing a tab never deletes its session");

  const current = render().find((tab) => tab.props["aria-current"] === "true");
  assert.ok(current, "the current session still has its tab marked");
  const onCurrent = event({ button: 1, currentTarget: current, target: current });
  current.props.onAuxClick(onCurrent);
  assert.equal(onCurrent.defaultPrevented, true);
  assert.deepEqual(api.openedTabs.ids, ["b", "d"], "the current tab closes after its neighbour has taken over");
  assert.deepEqual(opened, ["b"], "the left neighbour is opened first so the screen is never blank");
  assert.deepEqual(Object.keys(list.byId), sessions, "even the current session survives in the list");

  const rightward = loadInteractive();
  const { list: otherList } = openInOrder(rightward.api, ["w", "x"], "w");
  const [leftmost] = tabNodes(rightward.api.RecentStrip({ t: (key) => key, useSessions: () => otherList, useWorkspaces: () => ({}) }));
  assert.equal(leftmost.props["aria-current"], "true");
  leftmost.props.onAuxClick(event({ button: 1, currentTarget: leftmost, target: leftmost }));
  assert.deepEqual(rightward.opened, ["x"], "with nothing on the left the right neighbour takes over");
  assert.deepEqual(rightward.api.openedTabs.ids, ["x"]);
});

// ── stateful strip driver ──────────────────────────────────────────────────────────────────────────────────

test("a mouse drag lifts one ghost under the pointer, previews travelling neighbours, then lands once without navigating", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B", "C", "D"]);
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;

  pressTab(surface, mounted.tree(), 0, 174, 20);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1);
  assert.equal(surface.listenerCount(doc, "pointerup"), 1);
  assert.equal(surface.listenerCount(doc, "pointercancel"), 1);
  assert.equal(surface.listenerCount(doc, "keydown"), 1);
  assert.equal(surface.listenerCount(surface.windowListeners, "blur"), 1);
  assert.equal(ghostNode(mounted.tree()), null, "pressing a tab only arms a possible gesture");
  assert.equal(surface.bodyClasses.size, 0);

  const small = movePointer(surface, 176, 22);
  assert.equal(small.defaultPrevented, false);
  await tick(3);
  assert.equal(ghostNode(mounted.tree()), null, "below five pixels nothing is lifted or painted");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip");
  assert.equal(surface.bodyClasses.size, 0);

  const lifted = movePointer(surface, 180, 23);
  assert.equal(lifted.defaultPrevented, true, "once the threshold is crossed the page stops selecting text");
  await tick();
  let items = itemNodes(mounted.tree());
  let ghost = ghostNode(mounted.tree());
  assert.ok(ghost, "the portalled ghost now exists");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
  assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true, "the grabbing cursor stays held beyond the tab itself");
  assert.match(items[0].props.className, / is-dragging$/);
  assert.equal(items[0].children[0].props.style, undefined, "the original button is hidden by the drag state, not moved");
  assert.ok(items.slice(1).every((item) => item.props.style === undefined), "at the origin no neighbour needs to make room");
  assert.match(ghost.props.className, /^se-recent-tab se-recent-ghost has-close$/);
  assert.equal(ghost.props["aria-hidden"], "true");
  assert.equal(ghost.children[1].children[0], "A");
  assert.equal(ghost.children.length, 3, "dot, title and the visual-only close glyph");
  for (const key of ["position", "left", "top", "width", "height"]) assert.ok(ghost.props.style[key], "ghost carries its own " + key);
  assert.equal(ghost.props.style.position, "fixed");
  assert.equal(ghost.props.style.left, "100px");
  assert.equal(ghost.props.style.top, "10px");
  assert.equal(ghost.props.style.width, "148px");
  assert.equal(ghost.props.style.height, "32px");
  assert.equal(ghost.props.style.transition, "none");
  assert.equal(ghost.props.style.transform, "translate3d(6px, 3px, 0) scale(1.025)");
  assert.equal(ghost.style.transform, ghost.props.style.transform);

  movePointer(surface, 190, 28);
  assert.equal(ghost.style.transform, "translate3d(16px, 8px, 0) scale(1.025)", "an in-slot move updates the live ghost without waiting for a redraw");
  assert.equal(ghost.props.style.transform, "translate3d(6px, 3px, 0) scale(1.025)", "the old rendered position is only a snapshot");
  await tick(3);
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(16px, 8px, 0) scale(1.025)", "the redrawn ghost keeps the latest pointer offset");
  assert.notEqual(ghostNode(mounted.tree()), ghost, "the harness rebuilds nodes on redraw; the position, not node identity, is the observable");
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
  assert.equal(api.openedTabs.version, before, "nothing in the store changed while dragging");

  movePointer(surface, 330, 25);
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(156px, 5px, 0) scale(1.025)", "the state snapshot catches up to the pointer");
  assert.deepEqual(items[1].props.style, { transform: "translate3d(-148px, 0, 0)" }, "B slides into the empty first slot");
  assert.equal(items[2].props.style, undefined);
  assert.equal(items[3].props.style, undefined);
  assert.match(items[0].props.className, / is-dragging$/, "the source still owns the gesture after a redraw");
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B", "C", "D"], "preview order is not DOM or store order");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);

  movePointer(surface, 680, 24);
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(506px, 4px, 0) scale(1.025)");
  for (const index of [1, 2, 3]) assert.deepEqual(items[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "B, C and D each step left one column");
  assert.equal(api.openedTabs.version, before, "hovering still only previews");

  const up = releasePointer(surface, 680, 24);
  assert.equal(up.defaultPrevented, true);
  // The browser's click tail fires in the same task as mouseup. Even the tab now under the pointer must ignore it.
  tabNodes(mounted.tree())[3].props.onClick(event({}));
  assert.deepEqual(opened, [], "the click synthesized by releasing a drag never navigates");
  await tick();
  items = itemNodes(mounted.tree());
  ghost = ghostNode(mounted.tree());
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering", "the mode stays exclusive while the ghost travels");
  assert.match(ghost.props.style.transition, /^transform 180ms cubic-bezier\(\.2,\.8,\.2,1\), box-shadow 180ms ease, opacity 180ms ease$/);
  assert.equal(ghost.props.style.transform, "translate3d(444px, 0px, 0)", "scale is released and the ghost aims at A's landing column");
  assert.equal(ghost.style.transition, ghost.props.style.transition);
  assert.match(items[0].props.className, / is-dragging$/, "the source remains the placeholder until arrival");
  for (const index of [1, 2, 3]) assert.deepEqual(items[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "neighbours hold the preview while the ghost lands");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "no early publication");
  assert.equal(api.openedTabs.version, before, "the store is still untouched before the animation ends");
  assert.deepEqual(opened, []);
  assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1, "the gesture guard is still held during the landing animation");

  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.version, before + 1, "one arrival, one publication");
  assert.equal(api.openedTabs.current, "d", "reordering did not switch sessions");
  assert.deepEqual(opened, []);
  assert.deepEqual(titlesOf(mounted.tree()), ["B", "C", "D", "A"], "the DOM follows the committed order only after the ghost has landed");
  assertGestureFinished(surface, mounted);

  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, ["b"], "ordinary clicks work again once the gesture and its click tail are over");
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "a"]);
  assert.equal(api.openedTabs.version, before + 1);
});

test("a mouse press under the threshold stays a normal click; other buttons and pointers never arm a drag", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;
  for (const init of [{ button: 2 }, { pointerType: "touch" }, { pointerType: "pen" }, { isPrimary: false }, { clientX: NaN }]) {
    const x = Number.isFinite(init.clientX) ? init.clientX : 174;
    pressTab(surface, mounted.tree(), 0, x, 20, init);
    assert.equal(surface.listenerCount(doc, "pointermove"), 0, "ignored press: " + JSON.stringify(init));
  }

  pressTab(surface, mounted.tree(), 0, 174, 20);
  const move = movePointer(surface, 176, 22);
  assert.equal(move.defaultPrevented, false);
  await tick(3);
  const up = releasePointer(surface, 176, 22);
  assert.equal(up.defaultPrevented, false, "a press that never became a drag does not swallow its click");
  await tick();
  assert.equal(ghostNode(mounted.tree()), null);
  assert.equal(surface.bodyClasses.size, 0);
  assert.equal(stripClass(mounted.tree()), "se-recent-strip");
  assertGestureFinished(surface, mounted);
  assert.deepEqual(opened, []);

  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, ["a"], "the ordinary click reaches the tab");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);
});

test("releasing on the slot a tab already occupies flies home, commits nothing and swallows only the drag's click", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened({}, ["a", "b"], "b");
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 260, 20);
  await tick();
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(86px, 0px, 0) scale(1.025)");
  assert.equal(itemNodes(mounted.tree())[1].props.style, undefined, "the neighbour already on the right has nowhere to move");
  releasePointer(surface, 260, 20);
  tabNodes(mounted.tree())[0].props.onClick(event({}));
  await tick();
  const settling = ghostNode(mounted.tree());
  assert.equal(settling.props.style.transform, "translate3d(0px, 0px, 0)");
  assert.match(settling.props.style.transition, /^transform 180ms /);
  assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
  assert.equal(api.openedTabs.version, before);
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
  assert.equal(api.openedTabs.version, before, "a no-op drop does not bump or redraw the store");
  assert.deepEqual(opened, [], "the drag's trailing click was consumed");
  assert.deepEqual(titlesOf(mounted.tree()), ["A", "B"]);
  assertGestureFinished(surface, mounted);
});

test("only one gesture owns the row: Escape animates back, blocks presses while landing, then unlocks a fresh drag", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  const doc = surface.documentListeners;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 680, 20);
  await tick();
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A");
  assert.deepEqual(itemNodes(mounted.tree())[1].props.style, { transform: "translate3d(-148px, 0, 0)" });

  pressTab(surface, mounted.tree(), 1, 322, 20);
  for (const type of ["pointermove", "pointerup", "pointercancel", "keydown"]) assert.equal(surface.listenerCount(doc, type), 1, "a second tab cannot open another gesture: " + type);
  await tick(3);
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A", "the first drag still owns the only ghost");
  assert.deepEqual(itemNodes(mounted.tree()).map((item) => / is-dragging$/.test(item.props.className)), [true, false, false, false]);

  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true, "cancelling a drag does not also dismiss host UI behind it");
  await tick();
  let ghost = ghostNode(mounted.tree());
  assert.equal(ghost.props.style.transform, "translate3d(0px, 0px, 0)", "Escape sends the ghost back to its own origin");
  assert.match(ghost.props.style.transition, /^transform 180ms /);
  let items = itemNodes(mounted.tree());
  assert.ok(items.slice(1).every((item) => item.props.style === undefined), "the previewed neighbours travel back as the ghost does");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before);

  pressTab(surface, mounted.tree(), 1, 322, 20);
  assert.equal(surface.listenerCount(doc, "pointermove"), 1, "a press during the return animation is ignored");
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, before, "a cancelled drag never publishes");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);

  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 330, 20);
  await tick();
  items = itemNodes(mounted.tree());
  assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering", "after the guard is released, another drag can begin");
  assert.equal(ghostNode(mounted.tree()).children[1].children[0], "A");
  assert.deepEqual(items[1].props.style, { transform: "translate3d(-148px, 0, 0)" });
  releasePointer(surface, 330, 20);
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "a", "c", "d"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.equal(api.openedTabs.current, "d");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("pointercancel and window blur cancel the active drag back home; another pointer's cancel does not", async (t) => {
  for (const kind of ["pointercancel", "blur"]) {
    const { api, opened, surface, mounted } = await mountOpened({}, ["a", "b"], "b");
    try {
      const before = api.openedTabs.version;
      pressTab(surface, mounted.tree(), 0, 174, 20);
      movePointer(surface, 330, 20);
      await tick();
      assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(156px, 0px, 0) scale(1.025)");
      assert.deepEqual(itemNodes(mounted.tree())[1].props.style, { transform: "translate3d(-148px, 0, 0)" });
      if (kind === "pointercancel") {
        surface.emitDocument("pointercancel", event({ pointerId: 2 }));
        await tick(3);
        assert.equal(ghostNode(mounted.tree()).props.style.transition, "none", "a different pointer cannot abort this one");
        assert.equal(stripClass(mounted.tree()), "se-recent-strip is-reordering");
        surface.emitDocument("pointercancel", event({ pointerId: 1 }));
      } else {
        surface.emitWindow("blur", event({}));
      }
      await tick();
      const ghost = ghostNode(mounted.tree());
      assert.equal(ghost.props.style.transform, "translate3d(0px, 0px, 0)", kind + " returns to the origin");
      assert.match(ghost.props.style.transition, /^transform 180ms /, kind + " uses the same landing transition");
      assert.equal(itemNodes(mounted.tree())[1].props.style, undefined, kind + " removes the preview shift");
      assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
      assert.equal(api.openedTabs.version, before);
      assert.equal(surface.bodyClasses.has("se-rtab-dragging"), true, "the mode remains held until the return animation finishes");
      await wait(240);
      await tick();
      assert.deepEqual(api.openedTabs.ids, ["a", "b"]);
      assert.equal(api.openedTabs.version, before, kind + " never publishes");
      assert.deepEqual(opened, []);
      assertGestureFinished(surface, mounted);
    } finally {
      mounted.unmount();
    }
  }
});

test("with reduced motion requested, landing commits without an animated wait or transition", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  const previous = globalThis.window.matchMedia;
  globalThis.window.matchMedia = (query) => ({ matches: query.includes("prefers-reduced-motion") });
  t.after(() => {
    mounted.unmount();
    if (previous === undefined) delete globalThis.window.matchMedia;
    else globalThis.window.matchMedia = previous;
  });
  const before = api.openedTabs.version;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 330, 20);
  await tick();
  releasePointer(surface, 330, 20);
  await Promise.resolve();
  const ghost = ghostNode(mounted.tree());
  assert.ok(ghost, "the zero-duration landing frame still exists");
  assert.match(ghost.props.style.transition, /^transform 0ms /);
  assert.equal(ghost.props.style.transform, "translate3d(148px, 0px, 0)");
  await wait(20);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "a", "c", "d"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.equal(api.openedTabs.current, "d");
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("holding a dragged tab near the row edge scrolls it, lets the preview follow the scroll, then drops into the scrolled slot", async (t) => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { api, opened, surface, mounted } = await mountOpened({}, ids, "f");
  t.after(() => mounted.unmount());
  const before = api.openedTabs.version;
  surface.stripScrollWidth = 1040;
  pressTab(surface, mounted.tree(), 0, 174, 20);
  movePointer(surface, 690, 20);
  await tick();
  assert.equal(surface.stripScrollLeft, 0);
  assert.equal(surface.rafQueue.size, 1, "the right edge armed one animation loop");
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(516px, 0px, 0) scale(1.025)");
  for (const index of [1, 2, 3]) assert.deepEqual(itemNodes(mounted.tree())[index].props.style, { transform: "translate3d(-148px, 0, 0)" });
  assert.equal(itemNodes(mounted.tree())[4].props.style, undefined, "E is still to the right of the pointer at scroll zero");

  let frames = 0;
  while (surface.stripScrollLeft < 90 && frames < 30) {
    surface.flushRaf();
    frames += 1;
  }
  assert.ok(surface.stripScrollLeft >= 90 && surface.stripScrollLeft <= 1040 - 620, "the row advanced by its own clamped frames: " + surface.stripScrollLeft);
  await tick();
  assert.equal(ghostNode(mounted.tree()).props.style.transform, "translate3d(516px, 0px, 0) scale(1.025)", "the ghost remains fixed under the unmoving pointer while the row scrolls beneath it");
  for (const index of [1, 2, 3, 4]) assert.deepEqual(itemNodes(mounted.tree())[index].props.style, { transform: "translate3d(-148px, 0, 0)" }, "E has now crossed the pointer as well");
  assert.equal(itemNodes(mounted.tree())[5].props.style, undefined);
  assert.equal(api.openedTabs.version, before);
  assert.deepEqual(opened, []);

  releasePointer(surface, 690, 20);
  await tick();
  const ghost = ghostNode(mounted.tree());
  assert.match(ghost.props.style.transition, /^transform 180ms /);
  assert.equal(surface.stripScrollLeft, 90, "at ten pixels inside the hot zone each frame advances by five pixels");
  assert.equal(ghost.props.style.transform, "translate3d(502px, 0px, 0)", "the landing column is measured after the row's scroll: 692 - 90 - 100");
  assert.equal(surface.rafQueue.size, 0, "the edge loop stops at release");
  await wait(240);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["b", "c", "d", "e", "a", "f"]);
  assert.equal(api.openedTabs.version, before + 1);
  assert.deepEqual(opened, []);
  assertGestureFinished(surface, mounted);
});

test("right-click opens an accessible menu, walks enabled commands, and Escape returns focus to the tab", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  const docPointers = surface.listenerCount(surface.documentListeners, "pointerdown");
  const version = api.openedTabs.version;
  const anchor = itemNodes(mounted.tree())[1];

  const open = rightClick(anchor, 400, 300);
  assert.equal(open.defaultPrevented, true, "the host does not paint its own menu over ours");
  assert.equal(open.propagationStopped, true);
  await tick();
  let menu = menuNode(mounted.tree());
  assert.ok(menu, "the popup is rendered");
  assert.equal(menu.props.role, "menu");
  assert.deepEqual(menu.props.style, { left: "400px", top: "300px" });
  let commands = menuItems(menu);
  assert.deepEqual(commands.map((command) => command.children[0]), ["stripCloseOthers", "stripCloseLeft", "stripCloseRight"]);
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, false, false], "on B all three directions have work");
  assert.ok(commands.every((command) => command.props.type === "button" && command.props.className === "se-recent-menu-item"));
  assert.equal(surface.document.activeElement, commands[0], "opening moves focus to the first available command");
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1);
  assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers + 1);

  surface.emitDocument("pointerdown", event({ target: commands[1] }));
  await tick();
  assert.ok(menuNode(mounted.tree()), "a press inside the popup does not dismiss it");

  const down = event({ key: "ArrowDown" });
  surface.emitDocument("keydown", down);
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.propagationStopped, true);
  assert.equal(surface.document.activeElement, commands[1], "ArrowDown moves to the next command");
  surface.emitDocument("keydown", event({ key: "End" }));
  assert.equal(surface.document.activeElement, commands[2]);
  surface.emitDocument("keydown", event({ key: "ArrowDown" }));
  assert.equal(surface.document.activeElement, commands[0], "ArrowDown wraps");
  surface.emitDocument("keydown", event({ key: "ArrowUp" }));
  assert.equal(surface.document.activeElement, commands[2], "ArrowUp wraps too");
  surface.emitDocument("keydown", event({ key: "Home" }));
  assert.equal(surface.document.activeElement, commands[0]);

  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true);
  assert.equal(surface.document.activeElement.type, "button", "focus goes to the button inside the anchor item, not the wrapper");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "B");
  await tick();
  assert.equal(menuNode(mounted.tree()), null, "Escape closes the popup");
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys, "document key listener is removed");
  assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers);
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"]);
  assert.equal(api.openedTabs.version, version, "opening and dismissing never edit tabs");
  assert.deepEqual(opened, []);
});

test("closing left from the menu keeps its anchor, then closing right walks to it; a lone tab still offers the menu", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");

  // D is on screen. C's menu closes A and B behind it and must not navigate.
  rightClick(itemNodes(mounted.tree())[2], 450, 200);
  await tick();
  let commands = menuItems(menuNode(mounted.tree()));
  const version = api.openedTabs.version;
  const anchorButton = itemNodes(mounted.tree())[2].children[0];
  const clickLeft = event({});
  commands[1].props.onClick(clickLeft);
  assert.equal(clickLeft.defaultPrevented, true);
  assert.equal(clickLeft.propagationStopped, true);
  assert.equal(surface.document.activeElement, anchorButton, "the chosen command returns focus before the row shrinks");
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["c", "d"]);
  assert.equal(api.openedTabs.version, version + 1);
  assert.deepEqual(opened, [], "D stayed on screen because it was not closed");
  assert.equal(menuNode(mounted.tree()), null);
  let tree = mounted.tree();
  assert.deepEqual(tabNodes(tree).map((tab) => tab.children[1].children[0]), ["C", "D"]);
  assert.equal(surface.document.activeElement.type, "button");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "C");

  // C now has nothing on its left, so that one command is disabled. D is on screen and lies on the right.
  rightClick(itemNodes(tree)[0], 300, 180);
  await tick();
  commands = menuItems(menuNode(mounted.tree()));
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, true, false]);
  assert.equal(surface.document.activeElement, commands[0], "disabled commands are skipped when choosing initial focus");
  const clickRight = event({});
  commands[2].props.onClick(clickRight);
  await tick();
  assert.deepEqual(api.openedTabs.ids, ["c"]);
  assert.deepEqual(opened, ["c"], "the current session was among the targets, so the anchor opened first");
  assert.equal(api.openedTabs.version, version + 2, "one bump for each effective command");
  tree = mounted.tree();
  const [sole] = itemNodes(tree);
  assert.equal(itemNodes(tree).length, 1);
  assert.equal(sole.children[0].props.draggable, undefined, "a lone chip no longer carries the draggable attribute");
  assert.equal(typeof sole.props.onContextMenu, "function");
  assert.equal(sole.children.length, 1);

  // Right-click remains available on that last tab, with every direction visibly unavailable.
  rightClick(sole, 280, 160);
  await tick();
  const loneMenu = menuNode(mounted.tree());
  assert.ok(loneMenu);
  assert.deepEqual(menuItems(loneMenu).map((command) => command.props.disabled), [true, true, true]);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1, "the menu can still be dismissed with the keyboard");
  const escape = event({ key: "Escape" });
  surface.emitDocument("keydown", escape);
  assert.equal(surface.document.activeElement.type, "button");
  assert.ok(surface.document.activeElement.props.className.split(" ").includes("se-recent-tab"));
  assert.equal(surface.document.activeElement.props.title, "C");
  await tick();
  assert.equal(menuNode(mounted.tree()), null);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
  assert.deepEqual(api.openedTabs.ids, ["c"]);
});

test("closing other tabs opens a background anchor first and leaves exactly that tab", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  rightClick(itemNodes(mounted.tree())[1], 320, 250);
  await tick();
  const commands = menuItems(menuNode(mounted.tree()));
  const anchorButton = itemNodes(mounted.tree())[1].children[0];
  const version = api.openedTabs.version;
  const click = event({});
  commands[0].props.onClick(click);
  assert.equal(surface.document.activeElement, anchorButton);
  await tick();
  assert.deepEqual(opened, ["b"], "the background anchor became the next session");
  assert.deepEqual(api.openedTabs.ids, ["b"]);
  assert.equal(api.openedTabs.version, version + 1, "the whole other side disappears in one publication");
  assert.equal(menuNode(mounted.tree()), null);
  assert.deepEqual(tabNodes(mounted.tree()).map((tab) => tab.children[1].children[0]), ["B"]);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
});

test("when the host refuses to open the anchor, closing other tabs changes neither the row nor its version", async (t) => {
  const { api, opened, surface, mounted } = await mountOpened({ openSession: false });
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  rightClick(itemNodes(mounted.tree())[1], 320, 250);
  await tick();
  const menu = menuNode(mounted.tree());
  const commands = menuItems(menu);
  assert.deepEqual(commands.map((command) => command.props.disabled), [false, false, false], "the command is available; the host decides whether the switch succeeds");
  const version = api.openedTabs.version;
  commands[0].props.onClick(event({}));
  await tick();
  assert.deepEqual(opened, [], "the host refused");
  assert.deepEqual(api.openedTabs.ids, ["a", "b", "c", "d"], "not one background tab was closed");
  assert.equal(api.openedTabs.version, version, "no publication at all");
  assert.deepEqual(tabNodes(mounted.tree()).map((tab) => tab.children[1].children[0]), ["A", "B", "C", "D"]);
  assert.equal(menuNode(mounted.tree()), null);
  assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys, "listeners are cleaned even when the command is refused");
});

test("the popup measures itself, flips at the lower-right edge, and dismisses on outside input, scroll, resize, blur or Tab", async (t) => {
  const { surface, mounted } = await mountOpened();
  t.after(() => mounted.unmount());
  const docKeys = surface.listenerCount(surface.documentListeners, "keydown");
  const docPointers = surface.listenerCount(surface.documentListeners, "pointerdown");
  const docScrolls = surface.listenerCount(surface.documentListeners, "scroll");
  const winResize = surface.listenerCount(surface.windowListeners, "resize");
  const winBlur = surface.listenerCount(surface.windowListeners, "blur");
  surface.menuRect = { left: 0, top: 0, width: 220, height: 110, right: 220, bottom: 110 };
  const reopen = async (x = 1200, y = 750) => {
    rightClick(itemNodes(mounted.tree())[0], x, y);
    await tick(12);
    const menu = menuNode(mounted.tree());
    assert.ok(menu, "menu should be open");
    assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys + 1);
    assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers + 1);
    assert.equal(surface.listenerCount(surface.documentListeners, "scroll"), docScrolls + 1);
    assert.equal(surface.listenerCount(surface.windowListeners, "resize"), winResize + 1);
    assert.equal(surface.listenerCount(surface.windowListeners, "blur"), winBlur + 1);
    return menu;
  };
  const expectClosed = async () => {
    await tick();
    assert.equal(menuNode(mounted.tree()), null);
    assert.equal(surface.listenerCount(surface.documentListeners, "keydown"), docKeys);
    assert.equal(surface.listenerCount(surface.documentListeners, "pointerdown"), docPointers);
    assert.equal(surface.listenerCount(surface.documentListeners, "scroll"), docScrolls);
    assert.equal(surface.listenerCount(surface.windowListeners, "resize"), winResize);
    assert.equal(surface.listenerCount(surface.windowListeners, "blur"), winBlur);
  };

  let menu = await reopen();
  assert.deepEqual(menu.props.style, { left: "980px", top: "640px" }, "the real 220x110 box flips above and left of the pointer");
  surface.emitDocument("pointerdown", event({ target: { outside: true } }));
  await expectClosed();

  await reopen();
  surface.emitDocument("scroll", event({ target: {} }));
  await expectClosed();

  menu = await reopen();
  surface.emitWindow("resize", event({}));
  await expectClosed();

  await reopen();
  surface.emitWindow("blur", event({}));
  await expectClosed();

  menu = await reopen();
  menu.props.onKeyDown(event({ key: "Tab" }));
  await expectClosed();
});

test("tabs keep the ordinary pointer until reordering begins, then ship a fixed grabbing ghost and reduced-motion rules; all dictionaries name the menu commands", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  const tabRule = css.match(/\.se-recent-tab\{([^}]*)\}/)?.[1] ?? "";
  assert.match(tabRule, /cursor:pointer/, "an idle tab keeps the pointer, never the grab hand");
  assert.match(tabRule, /user-select:none;-webkit-user-select:none/, "presses on tabs never select their label");
  assert.doesNotMatch(tabRule, /cursor:grab|draggable|user-drag/);
  assert.doesNotMatch(css, /\.se-recent-tab\[draggable|\.se-recent-item\.is-drop-(?:before|after)/, "no native HTML drag-and-drop or insertion-line styling survives on recent tabs");
  assert.match(css, /\.se-recent-item\.is-dragging \.se-recent-tab,\.se-recent-item\.is-dragging \.se-recent-close\{opacity:0\}/, "the whole source, including its close glyph, is hidden behind the ghost");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-item\{pointer-events:none\}/, "tabs and close targets beneath the moving ghost cannot be clicked while reordering");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-tab,\.se-recent-strip\.is-reordering \.se-recent-close\{cursor:grabbing\}/, "grabbing appears only inside the exclusive reordering mode");
  assert.match(css, /\.se-recent-strip\.is-reordering \.se-recent-item:not\(\.is-dragging\)\{transition:transform 180ms cubic-bezier\(\.2,\.8,\.2,1\);will-change:transform\}/, "neighbours make room with the landing animation");
  const ghostRule = css.match(/\.se-recent-ghost\{([^}]*)\}/)?.[1] ?? "";
  assert.match(ghostRule, /position:fixed/);
  assert.match(ghostRule, /z-index:130/);
  assert.match(ghostRule, /pointer-events:none/);
  assert.match(ghostRule, /cursor:grabbing/);
  assert.match(ghostRule, /box-shadow:/, "the lifted tab reads as a separate surface");
  assert.match(ghostRule, /will-change:transform/);
  assert.match(css, /body\.se-rtab-dragging,body\.se-rtab-dragging \*\{cursor:grabbing!important;user-select:none!important;-webkit-user-select:none!important\}/, "the grabbing cursor and selection lock cover the whole page during a drag");
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\s*\.se-recent-strip\.is-reordering \.se-recent-item:not\(\.is-dragging\)\{transition:none;will-change:auto\}\s*\.se-recent-ghost\{transition:none!important\}\s*\}/, "reduced motion removes both the neighbour glide and the ghost landing transition");
  assert.match(css, /\.se-recent-menu\{[^}]*position:fixed;[^}]*pointer-events:auto\}/);
  assert.match(css, /\.se-recent-menu-item:disabled\{[^}]*cursor:default\}/);
  const expected = {
    en: ["Close tabs to the left", "Close other tabs", "Close tabs to the right"],
    zh: ["关闭左侧标签页", "关闭其他标签页", "关闭右侧标签页"],
  };
  for (const lang of ["de", "en", "es", "fr", "ja", "ko", "pt", "ru", "zh", "zh-hant"]) {
    const dictionary = JSON.parse(readFileSync(new URL("../assets/i18n/" + lang + ".json", import.meta.url), "utf8")).settings;
    for (const key of ["stripCloseLeft", "stripCloseOthers", "stripCloseRight"]) {
      assert.equal(typeof dictionary[key], "string", lang + " " + key);
      assert.ok(dictionary[key].trim().length > 0, lang + " " + key + " is not blank");
      assert.notEqual(dictionary[key], key);
    }
    if (expected[lang]) assert.deepEqual(expected[lang], [dictionary.stripCloseLeft, dictionary.stripCloseOthers, dictionary.stripCloseRight]);
  }
});
