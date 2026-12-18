/**
 * The swapped sidebar's compact hover previews: session, workspace and folder facts; status rows;
 * dwell and warm hand-offs; pointer grace; viewport placement; and click / keyboard title copy.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ROOT, api, byClass, clipboard, createClock, mountCard, textOf, tick } from "./support/hover-preview-harness.mjs";

test("previews read the session and raw workspace facts without inventing missing values", () => {
  const dsh = { pending: "question", running: true, completed: false, subagents: 0 };
  const session = api.sidebarHoverPreviewOfSession({
    id: "s1", title: "fallback", displayTitle: "修复预览", cwd: "  C:\\work\\demo  ", createdAt: 100, lastPromptAt: 200, activityAt: 300,
    blank: false, archived: true, running: true, dsh,
  });
  assert.deepEqual(session, { kind: "session", title: "修复预览", cwd: "  C:\\work\\demo  ", at: 300, blank: false, archived: true, running: true, dsh });
  assert.equal(session.dsh, dsh);
  assert.deepEqual(api.sidebarHoverPreviewOfSession({ id: "s2", title: "只有标题", cwd: "   ", lastPromptAt: 200, createdAt: 100 }), {
    kind: "session", title: "只有标题", cwd: undefined, at: 200, blank: false, archived: false, running: false, dsh: null,
  });
  assert.equal(api.sidebarHoverPreviewOfSession({ title: "no id" }), null);
  assert.equal(api.sidebarHoverPreviewOfSession(null), null);

  const node = { kind: "workspace", name: "工作区", path: "C:\\tree\\demo", workspaceId: "ws", fixed: false };
  const raw = { id: "ws", title: "raw", path: "C:\\registry\\demo", createdAt: "2026-12-01T04:05:06.000Z" };
  assert.deepEqual(api.sidebarHoverPreviewOfWorkspace(node, raw), { kind: "workspace", title: "工作区", cwd: "C:\\registry\\demo", createdAt: Date.parse(raw.createdAt) });
  assert.deepEqual(api.sidebarHoverPreviewOfWorkspace(node, { path: "C:\\fallback" }), { kind: "workspace", title: "工作区", cwd: "C:\\fallback", createdAt: null });
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, fixed: true }, raw), null);
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, kind: "shortcut", shortcut: true }, raw), null);
  assert.equal(api.sidebarHoverPreviewOfWorkspace({ ...node, kind: "folder" }, raw), null);

  const folder = { id: "f1", kind: "folder", name: "发布资料", parent: "w-ws", fixed: false };
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder, { count: 3, at: 987654 }), { kind: "folder", title: "发布资料", count: 3, at: 987654 });
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder), { kind: "folder", title: "发布资料", count: 0, at: null });
  assert.deepEqual(api.sidebarHoverPreviewOfFolder(folder, { count: -2, at: NaN }), { kind: "folder", title: "发布资料", count: 0, at: null });
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, fixed: true }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, kind: "shortcut", shortcut: true }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder({ ...folder, kind: "workspace" }, { count: 3, at: 987654 }), null);
  assert.equal(api.sidebarHoverPreviewOfFolder(null, { count: 3, at: 987654 }), null);
});

test("status rows follow DSH priority: interaction, live work, subagents, unread, then idle", () => {
  const T = api.T;
  const idle = { kind: "idle", label: T("presentation.idle") };
  assert.deepEqual(api.sidebarHoverStatusesOf({}), [idle]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ running: true }), [{ kind: "run", label: T("presentation.running") }]);
  const pending = { kind: "warn", label: T("presentation.waitingApproval") };
  const subagents = { kind: "run", label: T("presentation.subagentsRunning", { n: 2 }) };
  const unread = { kind: "done", label: T("hover.unread") };
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "approval", running: true, completed: true, subagents: 2 } }), [pending, subagents, unread]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "plan-review", running: true, completed: false, subagents: 0 } }), [
    { kind: "warn", label: T("presentation.planAwaitingReview") },
  ], "pending interaction is the only status shown when no subagent or unread row follows it");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: "question", running: false, completed: false, subagents: 0 } }), [
    { kind: "warn", label: T("presentation.waitingAnswer") },
  ], "a pending question supersedes idle too");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: null, running: true, completed: true, subagents: 0 } }), [
    { kind: "run", label: T("presentation.running") }, unread,
  ]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ running: true, dsh: { pending: null, running: false, completed: false, subagents: 0 } }), [idle],
    "an authoritative false from DSH wins over the plugin's own running flag");
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { pending: null, running: undefined, completed: false, subagents: 1 } }), [
    { kind: "run", label: T("presentation.subagentsRunning", { n: 1 }) },
  ]);
  assert.deepEqual(api.sidebarHoverStatusesOf({ archived: true, running: true, dsh: { pending: null, running: false, completed: true, subagents: 0 } }), []);
  assert.deepEqual(api.sidebarHoverStatusesOf({ dsh: { completed: true } }), [unread]);
});

test("relative and creation time labels cover the native intervals", () => {
  const T = api.T;
  const ago = (value, unit, n) => T("hover.ago", { t: T(unit, { n }) });
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  assert.equal(api.sidebarHoverRelativeTime(now - 59_999, now), T("hover.justNow"));
  assert.equal(api.sidebarHoverRelativeTime(now - 60_000, now), ago(1, "hover.minute", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 59 * 60_000, now), ago(59, "hover.minute", 59));
  assert.equal(api.sidebarHoverRelativeTime(now - 60 * 60_000, now), ago(1, "hover.hour", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 24 * 3600_000, now), ago(1, "hover.day", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 30 * 86400_000, now), ago(1, "hover.month", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 364 * 86400_000, now), ago(12, "hover.month", 12));
  assert.equal(api.sidebarHoverRelativeTime(now - 365 * 86400_000, now), ago(1, "hover.year", 1));
  assert.equal(api.sidebarHoverRelativeTime(now - 800 * 86400_000, now), ago(2, "hover.year", 2));
  assert.equal(api.sidebarHoverRelativeTime(null, now), "");
  assert.equal(api.sidebarHoverRelativeTime(0, now), "");
  const created = new Date(2026, 11, 5, 7, 3).getTime();
  assert.equal(api.sidebarHoverCreatedTime(created), T("hover.created", { time: "2026-12-05 07:03" }));
  assert.equal(api.sidebarHoverCreatedTime(null), "");
});

test("compact placement sits beside the row, then flips, stacks, and clamps inside the viewport", () => {
  const vw = 1280, vh = 800, rect = { left: 24, top: 120, right: 264, bottom: 152 };
  assert.deepEqual(api.sidebarCompactHoverPosition(rect, 104, { width: vw, height: vh }), { left: 272, top: 120, placement: "right" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 24, top: 794, right: 264, bottom: 826 }, 104, { width: vw, height: 900 }), { left: 272, top: 788, placement: "right" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 300, top: 120, right: 500, bottom: 152 }, 104, { width: 500, height: vh }), { left: 48, top: 120, placement: "left" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 200, top: 100, right: 300, bottom: 132 }, 104, { width: 500, height: vh }), { left: 200, top: 140, placement: "below" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 300, right: 300, bottom: 332 }, 104, { width: 500, height: 400 }), { left: 100, top: 188, placement: "above" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 100, right: 200, bottom: 132 }, 150, { width: 300, height: 200 }), { left: 48, top: 42, placement: "held" });
  assert.deepEqual(api.sidebarCompactHoverPosition({ left: 100, top: 100, right: 200, bottom: 132 }, 150, { width: 100, height: 100 }), { left: 8, top: 8, placement: "held" });
});

test("one dwell timer, mouse-only opening, cancellation on leave, and cancellation on destroy", () => {
  const clock = createClock();
  const rect = { left: 24, top: 120, right: 264, bottom: 152 };
  let changes = 0;
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes += 1; } });
  const enter = (pointerType = "mouse", box = rect) => controller.enterAnchor({ pointerType, currentTarget: { getBoundingClientRect: () => box } });
  globalThis.window.matchMedia = () => ({ matches: false });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => rect } });
  assert.equal(clock.size, 0, "a mouse on a device without hover waits for nothing");
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "touch", currentTarget: { getBoundingClientRect: () => rect } });
  assert.equal(clock.size, 0, "touch never opens the preview");
  enter("pen");
  assert.equal(clock.size, 1, "pen hovers like a mouse");
  clock.advance(799);
  assert.equal(controller.state.phase, "closed");
  clock.advance(1);
  assert.equal(controller.state.phase, "open");
  assert.deepEqual(controller.state, { phase: "open", copied: false, left: 272, top: 120, placement: "right" });
  assert.equal(changes, 1);

  controller.leave();
  assert.equal(controller.state.phase, "open");
  clock.advance(199);
  assert.equal(controller.state.phase, "open");
  clock.advance(1);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);

  enter();
  clock.advance(500);
  controller.leave();
  assert.equal(clock.size, 0, "leaving before the dwell cancels the timer");
  clock.advance(1000);
  assert.equal(controller.state.phase, "closed");
  const emitted = changes;
  enter();
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  controller.destroy();
  assert.equal(clock.size, 0);
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => rect } });
  clock.advance(2000);
  assert.equal(controller.state.phase, "closed");
  assert.equal(changes, emitted + 1);
});

test("a cold row restarts its dwell on re-entry while an open preview keeps hovering", () => {
  const clock = createClock();
  let changes = 0;
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes += 1; } });
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = () => controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  enter();
  clock.advance(500);
  enter();
  assert.equal(clock.size, 1, "only one dwell survives repeated entry");
  clock.advance(300);
  assert.equal(controller.state.phase, "closed");
  clock.advance(500);
  assert.equal(controller.state.phase, "open");
  enter();
  assert.equal(clock.size, 0, "re-entering an already open preview arms nothing");
  assert.equal(changes, 1);
  controller.leave();
  assert.equal(clock.size, 1);
  enter();
  assert.equal(clock.size, 0, "returning to the anchor cancels the grace timer");
  clock.advance(300);
  assert.equal(controller.state.phase, "open");
});

test("the grace window lets the pointer cross the gap to the card; a click outside dismisses it", () => {
  const clock = createClock();
  const controller = api.createSidebarHoverController({ timers: clock, getViewport: () => ({ width: 1280, height: 800 }) });
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = () => controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  enter();
  clock.advance(800);
  controller.leave();
  clock.advance(100);
  controller.enterCard();
  assert.equal(clock.size, 0, "entering the card cancels the close grace");
  clock.advance(500);
  assert.equal(controller.state.phase, "open");
  controller.leave();
  clock.advance(199);
  assert.equal(controller.state.phase, "open");
  clock.advance(1);
  assert.equal(controller.state.phase, "closed");

  enter();
  clock.advance(800);
  const child = { inside: true };
  const portalCard = { contains: (target) => target === child };
  controller.dismissFromAnchor({ target: child }, portalCard);
  assert.equal(controller.state.phase, "open", "events from the portalled card do not dismiss it as a row press");
  controller.enterCard();
  controller.dismissFromAnchor({ target: { row: true } }, portalCard);
  assert.equal(controller.state.phase, "closed");
  controller.enterCard();
  clock.advance(200);
  assert.equal(controller.state.phase, "closed");
});

test("the group is warm only while a preview is shown; the next row opens at once and closes after grace", () => {
  const clock = createClock();
  const group = api.createSidebarHoverGroup();
  const changes = [0, 0];
  const opts = (index) => ({ timers: clock, group, getViewport: () => ({ width: 1280, height: 800 }), onChange: () => { changes[index] += 1; } });
  const a = api.createSidebarHoverController(opts(0));
  const b = api.createSidebarHoverController(opts(1));
  globalThis.window.matchMedia = () => ({ matches: true });
  const enter = (ctrl) => ctrl.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  assert.equal(group.isWarm(), false);
  enter(a);
  assert.equal(group.isWarm(), false, "hovering, without a shown preview, does not warm neighbours");
  clock.advance(800);
  assert.equal(a.state.phase, "open");
  assert.equal(group.isWarm(), true);
  a.leave();
  clock.advance(100);
  enter(b);
  assert.equal(b.state.phase, "open", "the neighbouring row skips its dwell while the group is warm");
  assert.equal(a.state.phase, "closed", "only one compact preview stays shown");
  b.leave();
  clock.advance(199);
  assert.equal(b.state.phase, "open");
  clock.advance(1);
  assert.equal(b.state.phase, "closed");
  assert.equal(group.isWarm(), false);
  const c = api.createSidebarHoverController(opts(1));
  enter(c);
  assert.equal(c.state.phase, "closed");
  clock.advance(799);
  assert.equal(c.state.phase, "closed");
  clock.advance(1);
  assert.equal(c.state.phase, "open");
  assert.equal(changes[0], 2, "A emits for opening and for yielding to B");
  assert.equal(changes[1], 3, "B emits for opening and closing; C emits for opening");
});

test("disabled previews never open; enabling waits out the dwell and disabling closes immediately", () => {
  const clock = createClock();
  const controller = api.createSidebarHoverController({ timers: clock, disabled: true, getViewport: () => ({ width: 1280, height: 800 }) });
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(2000);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);
  controller.setDisabled(false);
  assert.equal(clock.size, 1, "the still-hovered row arms its dwell once enabled");
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  controller.setDisabled(true);
  assert.equal(controller.state.phase, "closed");
  assert.equal(clock.size, 0);
  controller.setDisabled(false);
  clock.advance(799);
  assert.equal(controller.state.phase, "closed");
  clock.advance(1);
  assert.equal(controller.state.phase, "open");
  controller.leave();
  controller.setDisabled(true);
  controller.setDisabled(false);
  clock.advance(1000);
  assert.equal(controller.state.phase, "closed", "a row the pointer already left does not reopen");
});

test("copy is single-flight, keeps the card's height for feedback, and forgets a result after closing", async () => {
  const clock = createClock();
  const calls = [];
  const writes = [];
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  let changes = 0;
  const controller = api.createSidebarHoverController({
    timers: clock,
    getViewport: () => ({ width: 1280, height: 800 }),
    onChange: () => { changes += 1; },
    writeText: (text) => { calls.push(text); const next = deferred(); writes.push(next); return next.promise; },
    cardElement: () => ({ offsetHeight: 92 }),
  });
  globalThis.window.matchMedia = () => ({ matches: true });
  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(800);
  assert.equal(controller.state.phase, "open");
  const initialChanges = changes;
  const first = controller.copy("标题甲");
  const duplicate = controller.copy("标题甲");
  assert.equal(await duplicate, false);
  assert.deepEqual(calls, ["标题甲"], "a second trigger while the clipboard call is pending writes nothing");
  assert.equal(controller.getMinHeight(), null);
  writes[0].resolve(true);
  assert.equal(await first, true);
  assert.equal(controller.state.copied, true);
  assert.equal(controller.getMinHeight(), 92);
  assert.equal(changes, initialChanges + 1);
  assert.equal(await controller.copy("标题乙"), false, "pressing again while Copied is shown is ignored");
  assert.deepEqual(calls, ["标题甲"]);
  clock.advance(999);
  assert.equal(controller.state.copied, true);
  clock.advance(1);
  assert.equal(controller.state.copied, false);
  assert.equal(controller.getMinHeight(), null);
  assert.equal(changes, initialChanges + 2);

  const second = controller.copy("标题乙");
  assert.deepEqual(calls, ["标题甲", "标题乙"]);
  writes[1].resolve(false);
  assert.equal(await second, false, "a refused clipboard write shows no success state");
  assert.equal(controller.state.copied, false);
  assert.equal(controller.getMinHeight(), null);

  const third = controller.copy("标题丙");
  assert.deepEqual(calls, ["标题甲", "标题乙", "标题丙"]);
  controller.dismiss();
  writes[2].resolve(true);
  assert.equal(await third, false, "closing the card while the write is pending cancels its feedback");
  assert.equal(controller.state.phase, "closed");
  assert.equal(controller.state.copied, false);
  assert.equal(clock.size, 0);

  controller.enterAnchor({ pointerType: "mouse", currentTarget: { getBoundingClientRect: () => ({ left: 24, top: 120, right: 264, bottom: 152 }) } });
  clock.advance(800);
  const failed = controller.copy("失败的复制");
  writes[3].resolve(true);
  controller.destroy();
  assert.equal(await failed, false);
  assert.equal(clock.size, 0);
});

test("SidebarHoverCard portals a real preview, cancels grace on the card, and closes on card leave", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const session = {
    id: "s1", title: "旧标题", displayTitle: "修复悬停预览", cwd: "C:\\work\\demo", activityAt: now - 5 * 60_000, blank: false, archived: false, running: true,
    dsh: { pending: "approval", running: true, completed: true, subagents: 2 },
  };
  const preview = api.sidebarHoverPreviewOfSession(session);
  const page = mountCard(t, preview, { now });
  assert.equal(page.card(), null);
  assert.equal(textOf(page.mounted.tree()), "row content");
  page.enter();
  page.clock.advance(799);
  await tick();
  assert.equal(page.card(), null);
  page.clock.advance(1);
  await tick();
  const card = page.card();
  assert.ok(card, "the docked preview is portalled as part of the anchor subtree");
  assert.equal(card.props.role, "button");
  assert.equal(card.props.tabIndex, 0);
  assert.equal(card.props["aria-label"], api.T("common.copy") + ": 修复悬停预览");
  assert.equal(card.props["data-placement"], "right");
  assert.equal(card.props.style.left, "272px");
  assert.equal(card.props.style.top, "120px");
  assert.equal(card.props.style.minHeight, undefined);
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "修复悬停预览");
  assert.equal(textOf(byClass(card, "se-sbhover-path")[0]), "C:\\work\\demo");
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(session.activityAt, now));
  assert.deepEqual(byClass(card, "se-sbhover-status").map(textOf), api.sidebarHoverStatusesOf(preview).map((status) => status.label));
  assert.equal(byClass(card, "se-sbhover-dot").length, 3);
  assert.equal(byClass(card, "is-run").length, 1, "the subagent row carries the running mark while pending supersedes the parent running row");
  assert.equal(byClass(card, "se-sbhover-spinner-track").length, 1);
  assert.equal(byClass(card, "se-sbhover-spinner-rotor").length, 1);
  assert.equal(byClass(card, "se-sbhover-spinner-clip").length, 2);
  assert.equal(byClass(card, "se-sbhover-spinner-arc").length, 2);
  assert.equal(page.listeners.get("scroll")?.length, 1);
  assert.equal(page.listeners.get("resize")?.length, 1);

  page.mounted.tree().props.onPointerLeave();
  page.clock.advance(100);
  page.card().props.onPointerEnter();
  page.clock.advance(500);
  await tick();
  assert.ok(page.card(), "entering the card cancels the close grace");
  page.card().props.onPointerLeave();
  page.clock.advance(199);
  await tick();
  assert.ok(page.card());
  page.clock.advance(1);
  await tick();
  assert.equal(page.card(), null);
  assert.equal(page.listeners.get("scroll")?.length ?? 0, 0);
  assert.equal(page.listeners.get("resize")?.length ?? 0, 0);
});

test("SidebarHoverCard copies with click and keyboard, reports Copied, and preserves its measured height", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const preview = api.sidebarHoverPreviewOfSession({ id: "s1", displayTitle: "复制这个标题", cwd: "C:\\work\\demo", activityAt: now - 60_000 });
  const page = mountCard(t, preview, { now, cardHeight: 108 });
  page.enter();
  page.clock.advance(800);
  await tick();
  assert.equal(page.card().props.style.top, "120px");
  page.card().props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题"]);
  let card = page.card();
  assert.ok(card.props.className.split(" ").includes("is-copied"));
  assert.equal(card.props.style.minHeight, "108px");
  assert.equal(textOf(byClass(card, "se-sbhover-copied")[0]), api.T("hover.copied"));
  assert.equal(byClass(card, "se-sbhover-title").length, 0, "the confirmation replaces the card body");
  assert.equal(textOf(byClass(page.mounted.tree(), "se-sbhover-live")[0]), api.T("hover.copied"));
  page.clock.advance(999);
  await tick();
  assert.equal(byClass(page.card(), "se-sbhover-copied").length, 1);
  page.clock.advance(1);
  await tick();
  card = page.card();
  assert.ok(card);
  assert.equal(card.props.className.split(" ").includes("is-copied"), false);
  assert.equal(card.props.style.minHeight, undefined);
  assert.equal(byClass(card, "se-sbhover-title").length, 1);

  let prevented = 0;
  card.props.onKeyDown({ key: " ", preventDefault() { prevented += 1; } });
  await tick();
  assert.equal(prevented, 1);
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题"]);
  page.clock.advance(1000);
  await tick();
  globalThis.window.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) });
  page.card().props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题"], "a selected range on the card suppresses the copy activation");
  delete globalThis.window.getSelection;
  page.card().props.onKeyDown({ key: "Enter", preventDefault() {} });
  await tick();
  assert.deepEqual(clipboard, ["复制这个标题", "复制这个标题", "复制这个标题"]);
  page.mounted.unmount();
  assert.equal(page.clock.size, 0, "unmounting clears pending copy and pointer timers");
});

test("a real workspace preview shows its directory and creation stamp; a blank session is informational only", async (t) => {
  const created = new Date(2026, 11, 1, 9, 5).getTime();
  const workspace = api.sidebarHoverPreviewOfWorkspace(
    { kind: "workspace", name: "发布工作区", path: "C:\\tree", fixed: false },
    { id: "ws", path: "C:\\work\\release", createdAt: new Date(created).toISOString() },
  );
  clipboard.length = 0;
  const page = mountCard(t, workspace, { now: created + 60_000, rect: { left: 24, top: 794, right: 264, bottom: 826 } });
  page.clock.advance(800);
  await tick();
  assert.equal(page.card(), null, "nothing opens before the pointer enters");
  page.enter();
  page.clock.advance(800);
  await tick();
  let card = page.card();
  assert.equal(card.props.style.left, "272px");
  assert.equal(card.props.style.top, "688px", "a low row pulls the preview up to the bottom viewport margin");
  assert.equal(card.props["data-placement"], "right");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "发布工作区");
  assert.equal(textOf(byClass(card, "se-sbhover-path")[0]), "C:\\work\\release");
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverCreatedTime(created));
  assert.equal(byClass(card, "se-sbhover-status").length, 0);
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["C:\\work\\release"]);
  page.mounted.unmount();
  assert.equal(page.clock.size, 0);

  const blank = api.sidebarHoverPreviewOfSession({ id: "new", title: "新会话", createdAt: created, blank: true });
  const blankPage = mountCard(t, blank, { now: created });
  blankPage.enter();
  blankPage.clock.advance(800);
  await tick();
  const info = blankPage.card();
  assert.ok(info);
  assert.equal(info.props.role, undefined);
  assert.equal(info.props.tabIndex, undefined);
  assert.equal(info.props.className.split(" ").includes("is-copyable"), false);
  assert.equal(byClass(info, "se-sbhover-time").length, 0);
  assert.equal(byClass(info, "se-sbhover-path").length, 0);
  assert.equal(byClass(info, "se-sbhover-status").length, 1);
  assert.equal(textOf(byClass(info, "se-sbhover-status")[0]), api.T("presentation.idle"));
  blankPage.mounted.unmount();
});

test("a folder preview shows its full name, visible session count and newest activity, and copies its name", async (t) => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const folder = api.sidebarHoverPreviewOfFolder({ id: "f1", kind: "folder", name: "发布资料与历史会话归档", parent: "w-ws" }, { count: 3, at: now - 300000 });
  const page = mountCard(t, folder, { now });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  assert.equal(card.props.role, "button");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), "发布资料与历史会话归档");
  assert.equal(textOf(byClass(card, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "3" }));
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 300000, now));
  assert.equal(byClass(card, "se-sbhover-path").length, 0, "a plugin folder is not a directory on disk");
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "a folder does not inherit a child's status");
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, ["发布资料与历史会话归档"]);
  assert.equal(textOf(byClass(page.mounted.tree(), "se-sbhover-copied")[0]), api.T("hover.copied"));
  page.mounted.unmount();
  assert.equal(page.clock.size, 0);

  const empty = api.sidebarHoverPreviewOfFolder({ kind: "folder", name: "空文件夹" }, {});
  const emptyPage = mountCard(t, empty, { now });
  emptyPage.enter();
  emptyPage.clock.advance(800);
  await tick();
  const emptyCard = emptyPage.card();
  assert.ok(emptyCard);
  assert.equal(textOf(byClass(emptyCard, "se-sbhover-title")[0]), "空文件夹");
  assert.equal(textOf(byClass(emptyCard, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "0" }));
  assert.equal(byClass(emptyCard, "se-sbhover-time").length, 0, "no session activity means no invented timestamp");
  assert.equal(emptyCard.props.role, "button", "the folder name remains useful even while the folder is empty");
});

test("sidebar rows preview sessions, real workspaces and plugin folders from their existing facts, dropping only the duplicate title tooltip", () => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const workspaceNode = { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} };
  const folderNode = { id: "f-1", kind: "folder", name: "Folder", parent: "w-ws", createdAt: 123 };
  const nodes = {
    [ROOT]: { id: ROOT, parent: "" }, "w-ws": workspaceNode, "f-1": folderNode,
    f2: { id: "f2", kind: "folder", name: "Empty", parent: "w-ws" },
  };
  const data = {
    tree: { nodes, children: { [ROOT]: ["w-ws"], "w-ws": ["f-1", "f2"], "f-1": [], f2: [] } },
    sessions: [{ id: "sess-1", workspaceId: "ws", title: "回退标题", displayTitle: "会话标题", cwd: "C:\\work\\demo", home: "f-1", createdAt: now - 90000, activityAt: now - 300000, blank: false, archived: false, isSubagent: false }],
    workspaces: { workspaces: [{ id: "ws", title: "Work", path: "C:\\work\\release", createdAt: "2026-12-01T04:05:06.000Z" }] },
  };
  const dshStatuses = new Map([["sess-1", { running: true, pendingInteraction: null, completionUnread: true }]]);
  const rows = api.sidebarRowsOf({ data, dshStatuses, query: "", layout: "tree", archive: "all", openIds: new Set(["w-ws", "f-1"]), now });
  const workspace = rows.find((row) => row.id === "w-ws");
  const folder = rows.find((row) => row.id === "f-1");
  const emptyFolder = rows.find((row) => row.id === "f2");
  const session = rows.find((row) => row.id === "sess-1");
  const run = { key: "running", kind: "run", label: api.T("presentation.running"), count: 1 };
  const done = { key: "done", kind: "done", label: api.T("hover.unread"), count: 1 };
  assert.deepEqual(workspace.preview, { kind: "workspace", title: "Work", cwd: "C:\\work\\release", createdAt: Date.parse("2026-12-01T04:05:06.000Z"), statuses: [run, done] });
  assert.deepEqual(folder.preview, { kind: "folder", title: "Folder", count: 1, at: now - 300000, statuses: [run, done] });
  assert.deepEqual(emptyFolder.preview, { kind: "folder", title: "Empty", count: 0, at: null, statuses: [] });
  assert.equal(workspace.status, "done", "green completed outranks the running ring on the single container icon");
  assert.equal(folder.status, "done");
  assert.equal(emptyFolder.status, undefined, "an idle container has no status icon");
  assert.equal(session.status, undefined, "a session keeps its own single StateDot");
  assert.equal(session.preview.kind, "session");
  assert.equal(session.preview.title, "会话标题");
  assert.equal(session.preview.cwd, "C:\\work\\demo");
  assert.equal(session.preview.at, now - 300000);
  assert.equal(session.preview.dsh.running, true);
  assert.equal(session.preview.dsh.completed, true);

  const render = (row) => api.SidebarRow({ row, depth: 0, open: true, activeId: "", onToggle() {}, onOpen() {}, trigger: () => null });
  assert.equal(render(session).props.title, undefined, "the custom card replaces the browser's duplicate title bubble");
  assert.equal(render(workspace).props.title, undefined);
  assert.equal(render(folder).props.title, undefined, "a folder with a preview also drops the browser title bubble");
  assert.equal(render(emptyFolder).props.title, undefined, "even an empty folder still explains itself on hover");
  const plain = { ...session, id: "plain", preview: undefined };
  assert.equal(render(plain).props.title, "会话标题");
  const rollup = (row) => byClass(render(row), "se-sbtree-rollup");
  assert.equal(rollup(workspace).length, 1);
  assert.equal(rollup(workspace)[0].props.className, "se-sbtree-dot se-sbtree-rollup is-done");
  assert.equal(rollup(workspace)[0].props.role, "img");
  assert.equal(rollup(workspace)[0].props["aria-label"], api.T("presentation.running") + " · " + api.T("hover.unread"));
  assert.equal(rollup(folder)[0].props.className, "se-sbtree-dot se-sbtree-rollup is-done");
  assert.equal(rollup(emptyFolder).length, 0);
  assert.equal(rollup(session).length, 0);
  assert.equal(rollup({ ...workspace, status: "warn" })[0].props.className, "se-sbtree-dot se-sbtree-rollup is-warn");
  assert.equal(rollup({ ...workspace, status: "run" })[0].props.className, "se-sbtree-dot se-sbtree-rollup is-run");
});
