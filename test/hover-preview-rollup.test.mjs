/**
 * Sidebar aggregate statuses, workspace and folder rollups, shortcut presentation, and shared spinner alignment.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { ROOT, api, byClass, clipboard, collect, mountCard, textOf, tick } from "./support/hover-preview-harness.mjs";

test("aggregate statuses count every effective non-idle state and choose one icon by priority", () => {
  const T = api.T;
  const preview = (dsh, extra = {}) => api.sidebarHoverPreviewOfSession({ id: "s", title: "Session", ...extra, dsh });
  const idle = preview({ pending: null, running: false, completed: false, subagents: 0 });
  const archived = preview({ pending: null, running: false, completed: true, subagents: 0 }, { archived: true });
  const approval = preview({ pending: "approval", running: true, completed: true, subagents: 2 });
  const approvalAgain = preview({ pending: "approval", running: true, completed: false, subagents: 0 });
  assert.deepEqual(api.sidebarAggregateStatusesOf([approval, approvalAgain]), [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 2 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 2 }), count: 1, subagents: 2 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 1 },
  ], "pending sessions still report their effective subagent and unread states; the shared pending state counts two sessions");

  const rolled = api.sidebarAggregateStatusesOf([
    idle, archived, approval,
    preview({ pending: "question", running: true, completed: true, subagents: 1 }),
    preview({ pending: "plan-review", running: false, completed: false, subagents: 0 }),
    preview({ pending: null, running: true, completed: true, subagents: 0 }),
    preview({ pending: null, running: false, completed: true, subagents: 3 }),
  ]);
  assert.deepEqual(rolled, [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 1 },
    { key: "pending:plan-review", kind: "warn", label: T("presentation.planAwaitingReview"), count: 1 },
    { key: "pending:question", kind: "warn", label: T("presentation.waitingAnswer"), count: 1 },
    { key: "running", kind: "run", label: T("presentation.running"), count: 1 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 6 }), count: 3, subagents: 6 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 4 },
  ]);
  assert.deepEqual(api.sidebarAggregateStatusesOf([]), []);
  assert.deepEqual(api.sidebarAggregateStatusesOf([idle, archived]), [], "idle and archived-unread sessions add no line");
  assert.deepEqual(rolled.map((status) => status.label).includes(T("presentation.idle")), false);

  const kind = (previews) => api.sidebarRollupKindOf(api.sidebarAggregateStatusesOf(previews));
  const running = preview({ pending: null, running: true, completed: false, subagents: 0 });
  const done = preview({ pending: null, running: false, completed: true, subagents: 0 });
  assert.equal(kind([idle, archived]), "");
  assert.equal(kind([running]), "run");
  assert.equal(kind([preview({ pending: null, running: false, completed: false, subagents: 2 })]), "run", "only subagents running still spins");
  assert.equal(kind([api.sidebarHoverPreviewOfSession({ id: "legacy", title: "Legacy", running: true })]), "run", "the legacy running flag still works when no live status is attached");
  assert.equal(kind([preview({ pending: null, running: false, completed: false, subagents: 0 }, { running: true })]), "", "the live status map takes priority over the stale legacy flag");
  assert.equal(kind([running, done]), "done", "green beats the spinning ring");
  assert.equal(kind([done, approval]), "warn", "orange pending beats green");
  for (const pending of ["approval", "plan-review", "question"]) {
    assert.equal(kind([preview({ pending, running: false, completed: false, subagents: 0 })]), "warn");
  }
});

function rollupFixture() {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const nodes = {
    [ROOT]: { id: ROOT, parent: "" },
    "w-ws": { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} },
    "w-empty": { id: "w-empty", type: "workspace", kind: "workspace", name: "Empty", path: "C:\\empty", workspaceId: "empty", homeWorkspaceId: "empty", parent: ROOT, accepts: {} },
    "f-1": { id: "f-1", kind: "folder", name: "Release", parent: "w-ws", createdAt: 123 },
    "g-1": { id: "g-1", kind: "folder", name: "Nested", parent: "f-1", createdAt: 456 },
    "fixed-f": { id: "fixed-f", type: "folder", kind: "favorites", name: "Fixed view", parent: ROOT, fixed: true },
    // The host stores a workspace target's raw registry id; only its tree node is prefixed with w-.
    "sc-1": { id: "sc-1", type: "shortcut", kind: "shortcut", name: "", parent: ROOT, ref: "w-ws", shortcutKind: "workspace", targetId: "ws" },
  };
  const session = (id, home, extra = {}) => ({
    id, title: id, displayTitle: id, workspaceId: "ws", cwd: "C:\\work\\demo", home,
    createdAt: now - 90000, activityAt: now - 60000, blank: false, archived: false, isSubagent: false, ...extra,
  });
  const sessions = [
    session("s-wait", "f-1"),
    session("s-work", "f-1"),
    session("s-answer", "g-1"),
    session("s-plan", "g-1"),
    session("s-done", "g-1"),
    session("s-idle", "f-1"),
    session("s-old", "g-1", { archived: true }),
    session("s-blank", "f-1", { blank: true }),
    session("sub-hidden", "f-1", { isSubagent: true, parentSession: "s-work" }),
    session("sub-wait", "f-1", { isSubagent: true, parentSession: "s-wait" }),
  ];
  const dshStatuses = new Map([
    ["s-wait", { running: true, pendingInteraction: "approval", completionUnread: false }],
    ["s-work", { running: true, pendingInteraction: null, completionUnread: false }],
    ["s-answer", { running: false, pendingInteraction: { kind: "question" }, completionUnread: true }],
    ["s-plan", { running: false, pendingInteraction: "plan-review", completionUnread: false }],
    ["s-done", { running: false, pendingInteraction: null, completionUnread: true }],
    ["s-idle", { running: false, pendingInteraction: null, completionUnread: false }],
    ["s-old", { running: false, pendingInteraction: null, completionUnread: true }],
    ["s-blank", { running: true, pendingInteraction: "approval", completionUnread: true }],
    ["sub-hidden", { running: true, pendingInteraction: null, completionUnread: true }],
    ["sub-wait", { running: true, pendingInteraction: null, completionUnread: false }],
  ]);
  const data = {
    tree: {
      nodes,
      children: {
        [ROOT]: ["w-ws", "w-empty", "fixed-f", "sc-1"], "w-ws": ["f-1"], "f-1": ["g-1"], "g-1": [], "w-empty": [], "fixed-f": [], "sc-1": [],
      },
    },
    sessions,
    workspaces: [
      { id: "ws", title: "Work", path: "C:\\work\\demo", createdAt: "2026-12-01T04:05:06.000Z" },
      { id: "empty", title: "Empty", path: "C:\\empty", createdAt: "2026-12-02T04:05:06.000Z" },
    ],
  };
  return { data, dshStatuses, now };
}

function rollupRows(options = {}) {
  const fixture = rollupFixture();
  return api.sidebarRowsOf({
    data: fixture.data, dshStatuses: fixture.dshStatuses, now: fixture.now,
    query: "", layout: "tree", archive: "all", openIds: new Set(["w-ws", "f-1", "g-1"]), ...options,
  });
}

test("workspace and folder rows aggregate their visible descendants bottom-up, even while collapsed", () => {
  const T = api.T;
  const rows = rollupRows();
  const rowOf = (id, list = rows) => list.find((row) => row.id === id);
  const full = [
    { key: "pending:approval", kind: "warn", label: T("presentation.waitingApproval"), count: 1 },
    { key: "pending:plan-review", kind: "warn", label: T("presentation.planAwaitingReview"), count: 1 },
    { key: "pending:question", kind: "warn", label: T("presentation.waitingAnswer"), count: 1 },
    { key: "running", kind: "run", label: T("presentation.running"), count: 1 },
    { key: "subagents", kind: "run", label: T("presentation.subagentsRunning", { n: 2 }), count: 2, subagents: 2 },
    { key: "done", kind: "done", label: T("hover.unread"), count: 2 },
  ];
  for (const id of ["w-ws", "f-1"]) {
    assert.deepEqual(rowOf(id).preview.statuses, full, id + " includes direct, nested, and subagent activity");
    assert.equal(rowOf(id).status, "warn", "pending approval outranks green and running");
  }
  assert.deepEqual(rowOf("g-1").preview.statuses, [full[1], full[2], full[5]], "a nested folder only reports its own subtree");
  assert.equal(rowOf("g-1").status, "warn");
  assert.equal(rowOf("s-wait").dot, "warn", "the child session keeps its own StateDot");
  assert.equal(rowOf("s-idle").dot, "", "idle children add neither line nor icon");
  assert.equal(rows.some((row) => row.id === "s-blank"), false);
  assert.equal(rows.some((row) => row.id === "sub-hidden"), false);

  assert.equal(rowOf("w-empty").status, undefined);
  assert.deepEqual(rowOf("w-empty").preview.statuses, []);
  assert.equal(rowOf("fixed-f").status, undefined);
  assert.deepEqual(rowOf("fixed-f").preview, { kind: "folder", title: "Fixed view", count: 0, at: null, statuses: [] }, "a fixed folder still has a folder card, with no invented sessions");
  assert.equal(rowOf("sc-1").status, "warn", "a shortcut mirrors the target's aggregate instead of collecting a second status itself");
  assert.deepEqual(rowOf("sc-1").preview, {
    kind: "workspace", title: "Work", cwd: "C:\\work\\demo", createdAt: Date.parse("2026-12-01T04:05:06.000Z"), statuses: full,
  }, "its card describes the real workspace, never a shortcut-kind pseudo folder");

  const collapsed = rollupRows({ openIds: new Set(["w-ws"]) });
  assert.equal(rowOf("g-1", collapsed), undefined, "the nested folder is not drawn while its parent is closed");
  assert.deepEqual(rowOf("w-ws", collapsed).preview.statuses, full);
  assert.deepEqual(rowOf("f-1", collapsed).preview.statuses, full, "a closed folder still summarizes every descendant");

  const hiddenArchive = rollupRows({ archive: "hide" });
  assert.deepEqual(rowOf("w-ws", hiddenArchive).preview.statuses, full);
  const archivedOnly = rollupRows({ archive: "only" });
  for (const id of ["w-ws", "f-1", "g-1"]) {
    assert.equal(rowOf(id, archivedOnly).status, undefined, "an archived unread reminder does not color its container");
    assert.deepEqual(rowOf(id, archivedOnly).preview.statuses, []);
  }

  const only = (id, entry) => rowOf("w-ws", rollupRows({ dshStatuses: new Map([[id, entry]]) }));
  assert.equal(only("s-done", { running: false, pendingInteraction: null, completionUnread: true }).status, "done", "completed alone turns the container icon green");
  assert.equal(only("s-work", { running: true, pendingInteraction: null, completionUnread: false }).status, "run", "live work alone shows the spinning ring");
  const idleRows = rollupRows({ dshStatuses: new Map() });
  assert.equal(rowOf("w-ws", idleRows).status, undefined);
  assert.deepEqual(rowOf("w-ws", idleRows).preview.statuses, []);
});

test("workspace and folder hover cards list all aggregated non-idle statuses with their counts", async (t) => {
  const previews = new Map(rollupRows().map((row) => [row.id, row.preview]));
  const labels = [
    api.T("presentation.waitingApproval"), api.T("presentation.planAwaitingReview"), api.T("presentation.waitingAnswer"),
    api.T("presentation.running"), api.T("presentation.subagentsRunning", { n: 2 }), api.T("hover.unread"),
  ];
  for (const id of ["w-ws", "f-1"]) {
    const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const page = mountCard(t, previews.get(id), { now });
    page.enter();
    page.clock.advance(800);
    await tick();
    const card = page.card();
    assert.ok(card);
    const statusRows = byClass(card, "se-sbhover-status");
    assert.equal(statusRows.length, 6, id + " shows all six aggregated statuses");
    assert.deepEqual(statusRows.map((row) => row.props["data-status"]), ["pending:approval", "pending:plan-review", "pending:question", "running", "subagents", "done"]);
    assert.deepEqual(byClass(card, "se-sbhover-status-label").map(textOf), labels);
    assert.deepEqual(statusRows.map((row) => byClass(row, "se-sbhover-dot")[0].props.className), [
      "se-sbhover-dot is-warn", "se-sbhover-dot is-warn", "se-sbhover-dot is-warn",
      "se-sbhover-dot is-run", "se-sbhover-dot is-run", "se-sbhover-dot is-done",
    ]);
    assert.deepEqual(byClass(card, "se-sbhover-status-count").map(textOf), ["2"], "only a repeated state needs a right-aligned session count; subagents already shows its total");
    assert.equal(textOf(statusRows[5]), api.T("hover.unread") + "2");
    assert.equal(byClass(card, "se-sbhover-spinner-rotor").length, 2, "both running and the subagent line spin");
  assert.equal(textOf(card).includes(api.T("presentation.idle")), false);
    page.mounted.unmount();
  }

  const idle = rollupRows({ dshStatuses: new Map() }).find((row) => row.id === "w-ws").preview;
  const page = mountCard(t, idle, { now: new Date(2026, 11, 18, 12, 0, 0).getTime() });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  assert.equal(byClass(card, "se-sbhover-title").length, 1);
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "an idle container card has no status lines, not even an idle line");
});

const nodeChildren = (node) => (node?.children ?? []).flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false);
const classesIn = (node) => collect(node, (el) => typeof el.props?.className === "string").map((el) => el.props.className);
const spinnerShape = (dot) => classesIn(dot);
const RUNNING_SPINNER_SHAPE = [
  "se-sbhover-dot is-run", "se-sbhover-spinner-track", "se-sbhover-spinner-rotor",
  "se-sbhover-spinner-clip", "se-sbhover-spinner-arc", "se-sbhover-spinner-clip", "se-sbhover-spinner-arc",
];
const runningOnly = () => new Map([["s-work", { running: true, pendingInteraction: null, completionUnread: false }]]);
const renderTreeRow = (row) => api.SidebarRow({ row, depth: 0, open: true, activeId: "", onToggle() {}, onOpen() {}, trigger: () => null });

test("container status hugs the title after its glyph and before the trailing count and time", () => {
  const rows = rollupRows({ dshStatuses: runningOnly() });
  const rowOf = (id) => rows.find((row) => row.id === id);
  for (const [id, kind, title] of [["w-ws", "run", "Work"], ["f-1", "run", "Release"]]) {
    const row = rowOf(id);
    assert.equal(row.status, kind);
    const view = renderTreeRow(row);
    const [label] = byClass(view, "se-sbtree-label");
    assert.ok(label, id + " groups its title and status");
    const children = nodeChildren(label);
    assert.deepEqual(children.map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-" + kind]);
    assert.equal(textOf(children[0]), title);
    assert.equal(byClass(children[1], "se-sbhover-dot").length, 1, "the rollup reuses the shared StateDot primitive");
    const classes = classesIn(view);
    const at = (name) => classes.findIndex((value) => value.split(/\s+/).includes(name));
    assert.ok(at("se-sbtree-glyph") < at("se-sbtree-label"), "the leading status slot is gone: glyph comes first");
    assert.ok(at("se-sbtree-label") < at("se-sbtree-name") && at("se-sbtree-name") < at("se-sbtree-rollup"), "the status follows the title");
    assert.ok(at("se-sbtree-rollup") < at("se-sbtree-count") && at("se-sbtree-count") < at("se-sbtree-time"), "count and time stay trailing");
    assert.equal(byClass(view, "se-sbtree-rollup")[0].props["aria-label"], row.preview.statuses.map((status) => status.label).join(" · "));
  }
  for (const status of ["warn", "done"]) {
    const view = renderTreeRow({ ...rowOf("w-empty"), status, preview: { ...rowOf("w-empty").preview, statuses: [{ kind: status, label: status }] } });
    assert.deepEqual(nodeChildren(byClass(view, "se-sbtree-label")[0]).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-" + status]);
    assert.equal(byClass(byClass(view, "se-sbtree-rollup")[0], "se-sbhover-dot")[0].props.className, "se-sbhover-dot is-" + status);
  }
  const empty = renderTreeRow(rowOf("w-empty"));
  assert.equal(byClass(empty, "se-sbtree-label").length, 0, "an idle or empty container keeps its plain name without a status slot");
  assert.equal(nodeChildren(empty).some((child) => child.props.className === "se-sbtree-name"), true);
});

test("sidebar sessions, container rollups and hover cards share one running spinner and one document-timeline phase", async (t) => {
  const rows = rollupRows({ dshStatuses: runningOnly() });
  const rowOf = (id) => rows.find((row) => row.id === id);
  const sessionDot = byClass(renderTreeRow(rowOf("s-work")), "se-sbhover-dot")[0];
  const workspaceRollup = byClass(renderTreeRow(rowOf("w-ws")), "se-sbtree-rollup")[0];
  const folderRollup = byClass(renderTreeRow(rowOf("f-1")), "se-sbtree-rollup")[0];
  const workspaceDot = byClass(workspaceRollup, "se-sbhover-dot")[0];
  const folderDot = byClass(folderRollup, "se-sbhover-dot")[0];
  for (const dot of [sessionDot, workspaceDot, folderDot]) {
    assert.ok(dot);
    assert.deepEqual(spinnerShape(dot), RUNNING_SPINNER_SHAPE, "the track, rotor and two clipped breathing arcs are the only spinner DOM");
    assert.equal(dot.props["data-state"], "ongoing");
    assert.equal(dot.props.ref, api.alignSidebarSpinner, "every run dot mounts the same stable clock ref");
  }
  assert.equal(workspaceDot, nodeChildren(workspaceRollup)[0], "the workspace dot is inside its title group");
  assert.equal(folderDot, nodeChildren(folderRollup)[0], "the folder dot is inside its title group");
  const warn = byClass(renderTreeRow(rollupRows().find((row) => row.id === "s-wait")), "se-sbhover-dot")[0];
  assert.equal(warn.props.className, "se-sbhover-dot is-warn", "solid row dots also come from the shared primitive");

  const preview = rowOf("w-ws").preview;
  const page = mountCard(t, preview, { now: new Date(2026, 11, 18, 12, 0, 0).getTime() });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card);
  const cardDots = byClass(card, "se-sbhover-dot");
  assert.equal(cardDots.length, 1);
  assert.deepEqual(spinnerShape(cardDots[0]), RUNNING_SPINNER_SHAPE, "the card renders exactly the row spinner markup");
  assert.equal(cardDots[0].props.ref, sessionDot.props.ref, "card, session and rollup share the same clock entry point");
});

test("spinner alignment pins each running animation to timeline zero, with a negative shared-phase fallback", () => {
  const animations = [{ startTime: 97.5 }, { startTime: null }, { startTime: 42 }];
  const calls = [];
  let styleWrites = 0;
  api.alignSidebarSpinner({ getAnimations(options) { calls.push(options); return animations; }, style: { setProperty() { styleWrites += 1; } } });
  assert.deepEqual(calls, [{ subtree: true }]);
  assert.deepEqual(animations.map((animation) => animation.startTime), [0, 0, 0], "rotor and both arcs start at document time zero, regardless of mount time");
  assert.equal(styleWrites, 0, "the fallback delay must not be layered on top of an aligned start time");

  let lockedWrites = 0;
  const partlyLocked = [{ get startTime() { return 10; }, set startTime(_value) { throw new Error("not ready"); } }, { startTime: 6 }];
  assert.doesNotThrow(() => api.alignSidebarSpinner({ getAnimations: () => partlyLocked, style: { setProperty() { lockedWrites += 1; } } }));
  assert.equal(partlyLocked[1].startTime, 0, "one locked animation does not prevent the others from aligning");
  assert.equal(lockedWrites, 0);

  for (const root of [
    { style: { setProperty(name, value) { calls.push([name, value]); } } },
    { getAnimations: () => [], style: { setProperty(name, value) { calls.push([name, value]); } } },
  ]) {
    calls.length = 0;
    api.alignSidebarSpinner(root);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "--se-sbhover-phase");
    const match = /^-([\d.]+)ms$/.exec(calls[0][1]);
    assert.ok(match, "the fallback delay is expressed in milliseconds: " + calls[0][1]);
    assert.ok(Number(match[1]) >= 0 && Number(match[1]) < 1500, "the negative delay lies inside the 1.5s cycle");
  }
  assert.doesNotThrow(() => api.alignSidebarSpinner(null));
  assert.doesNotThrow(() => api.alignSidebarSpinner({ getAnimations() { throw new Error("not styled yet"); }, style: { setProperty() { throw new Error("read only"); } } }));
});


test("fixed folder views use the same folder-card facts with their localised label", () => {
  const node = { id: "f-favorites", type: "folder", kind: "folder", fixed: true, name: "收藏" };
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, { title: "Favorites", count: 3.9, at: 987654 }),
    { kind: "folder", title: "Favorites", count: 3, at: 987654 });
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, { title: "Favorites", count: -1, at: Infinity }),
    { kind: "folder", title: "Favorites", count: 0, at: null });
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder(node, {}), { kind: "folder", title: "", count: 0, at: null });
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, fixed: false }, { title: "Favorites" }), null, "ordinary folders go through the folder helper");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, shortcut: true }, { title: "Favorites" }), null, "a shortcut must be described from its target, not as a fixed folder");
  assert.deepEqual(api.sidebarHoverPreviewOfSpecialFolder({ ...node, kind: "favorites" }, { title: "Favorites" }), { kind: "folder", title: "Favorites", count: 0, at: null }, "real fixed views name their role in kind, not the word folder");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder({ ...node, type: "workspace", kind: "workspace" }, { title: "Favorites" }), null, "a Workspace is never described as a folder view");
  assert.equal(api.sidebarHoverPreviewOfSpecialFolder(null, { title: "Favorites" }), null);
});

function shortcutFixture() {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const folder = (id, kind, name, parent, extra = {}) => ({ id, type: "folder", kind, name, parent, fixed: false, ...extra });
  const shortcut = (id, shortcutKind, targetId, ref = "", parent = "f-ungrouped") => ({ id, type: "shortcut", kind: "shortcut", name: "", parent, shortcutKind, targetId, ...(ref ? { ref } : {}) });
  const nodes = {
    [ROOT]: { id: ROOT, type: "folder", kind: "root", fixed: true, parent: "", name: "根目录" },
    "w-ws": { id: "w-ws", type: "workspace", kind: "workspace", name: "Work", path: "C:\\tree\\work", workspaceId: "ws", homeWorkspaceId: "ws", parent: ROOT, accepts: {} },
    "w-idle": { id: "w-idle", type: "workspace", kind: "workspace", name: "Empty", path: "C:\\tree\\empty", workspaceId: "idle", homeWorkspaceId: "idle", parent: ROOT, accepts: {} },
    "f-1": { id: "f-1", type: "folder", kind: "folder", name: "Release", parent: "w-ws", homeWorkspaceId: "ws", accepts: { session: true, folder: true, workspace: true, shortcut: true } },
    "f-ungrouped": { id: "f-ungrouped", type: "folder", kind: "ungrouped", name: "未分组", fixed: true, parent: ROOT, accepts: { session: true, folder: true, workspace: true, shortcut: true } },
    "f-favorites": { id: "f-favorites", type: "folder", kind: "favorites", name: "收藏", fixed: true, parent: ROOT, accepts: { shortcut: true } },
    "f-todos": { id: "f-todos", type: "folder", kind: "todos", name: "待办", fixed: true, parent: ROOT, accepts: { shortcut: true } },
    "f-all": { id: "f-all", type: "folder", kind: "all", name: "所有会话", fixed: true, parent: ROOT, accepts: {} },
    "f-trash": { id: "f-trash", type: "folder", kind: "trash", name: "回收站", fixed: true, parent: ROOT, accepts: {} },
    "sc-ws": shortcut("sc-ws", "workspace", "ws", "w-ws"),
    "sc-folder": shortcut("sc-folder", "folder", "f-1", "f-1"),
    "sc-fav": shortcut("sc-fav", "folder", "f-favorites", "f-favorites"),
    // Real fixed containers hold the membership pointers: the session itself keeps its workspace home.
    "sc-s1": shortcut("sc-s1", "session", "s1", "", "f-favorites"),
    "sc-s2": shortcut("sc-s2", "session", "s2", "", "f-todos"),
    "sc-gone": shortcut("sc-gone", "folder", "missing"),
  };
  const children = {
    [ROOT]: ["f-ungrouped", "f-favorites", "f-todos", "w-ws", "w-idle"],
    "f-ungrouped": ["sc-ws", "sc-folder", "sc-fav", "sc-gone"],
    "w-ws": ["f-1"], "f-1": [], "w-idle": [], "f-favorites": ["sc-s1"], "f-todos": ["sc-s2"], "f-all": [], "f-trash": [],
    "sc-ws": [], "sc-folder": [], "sc-fav": [], "sc-s1": [], "sc-s2": [], "sc-gone": [],
  };
  const data = {
    tree: { nodes, children },
    sessions: [
      { id: "s1", displayTitle: "修复预览", title: "fallback", workspaceId: "ws", cwd: "C:\\work\\demo", home: "f-1", createdAt: now - 180000, activityAt: now - 60000, blank: false, archived: false, isSubagent: false },
      { id: "s2", displayTitle: "空闲会话", workspaceId: null, cwd: "C:\\loose", home: "f-ungrouped", createdAt: now - 70000, activityAt: now - 30000, blank: false, archived: false, isSubagent: false },
    ],
    workspaces: [
      { id: "ws", title: "Work raw", path: "C:\\registry\\work", createdAt: "2026-12-01T04:05:06.000Z" },
      { id: "idle", title: "Empty raw", path: "C:\\registry\\empty", createdAt: "2026-12-02T04:05:06.000Z" },
    ],
  };
  const dshStatuses = new Map([["s1", { running: true, pendingInteraction: null, completionUnread: true }]]);
  return { now, data, dshStatuses };
}

function shortcutRows() {
  const fixture = shortcutFixture();
  return {
    ...fixture,
    rows: api.sidebarRowsOf({
      data: fixture.data, dshStatuses: fixture.dshStatuses, now: fixture.now,
      query: "", layout: "tree", archive: "all", openIds: new Set([ROOT, "f-ungrouped", "f-favorites", "f-todos", "w-ws", "f-1"]),
    }),
  };
}

test("a session shortcut wears the live target's complete normal session face, never a container tag", () => {
  const { now, rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const normal = rowOf("s1");
  const pointer = rowOf("sc-s1");
  assert.equal(normal.type, "session");
  assert.equal(pointer.type, "node", "identity remains the shortcut so it never becomes a second session row");
  assert.equal(pointer.kind, "shortcut");
  assert.equal(pointer.id, "sc-s1");
  assert.deepEqual(pointer.preview, normal.preview, "the card is built from the target's live facts and status");
  for (const key of ["title", "dot", "at", "time", "pinned", "archived"]) assert.deepEqual(pointer[key], normal[key], key + " mirrors the real session");
  assert.equal(pointer.status, undefined, "a session keeps its own dot rather than a container rollup");
  assert.equal(pointer.dot, "run");
  assert.equal(pointer.time, api.T("sidebar.min", { 0: 1 }), "the compact row label is the normal relative time, like its live target");

  const calls = [];
  const render = (row, extra = {}) => api.SidebarRow({
    row, depth: row.depth, open: false, activeId: "s1", onOpen: (id) => calls.push(["open", id]),
    onArchive: (r) => calls.push(["archive", r.id, r.targetId]), onPin: (r) => calls.push(["pin", r.id, r.targetId]), ...extra,
  });
  const real = render(normal);
  const face = render(pointer);
  assert.equal(face.props.role, "treeitem");
  assert.equal(face.props["aria-selected"], "true", "the shortcut marks the open target session exactly like the real row");
  assert.equal(face.props["aria-current"], "true");
  assert.equal(face.props.title, undefined, "its hover card replaces the duplicate browser tooltip");
  assert.equal(real.props.className, face.props.className, "same row class, active mark and height as a real open session");
  assert.deepEqual(nodeChildren(face).map((child) => child.props.className), nodeChildren(real).map((child) => child.props.className), "dot, name, time and hover actions occupy the same cells");
  assert.equal(textOf(byClass(face, "se-sbtree-name")[0]), "修复预览");
  assert.equal(byClass(face, "se-sbtree-tag").length, 0);
  assert.equal(byClass(face, "se-sbtree-jump").length, 0, "session shortcuts are normal sessions, with no container jump mark");
  assert.equal(byClass(face, "se-sbtree-glyph").length, 0);
  face.props.onClick();
  assert.deepEqual(calls.pop(), ["open", "s1"], "the press opens the target session, never the s-… reference id");
  const actions = byClass(face, "se-sbtree-act");
  assert.equal(actions.length, 2);
  const archive = actions.find((button) => button.props.title === api.T("common.archive"));
  const pin = actions.find((button) => button.props.title === api.T("common.pin"));
  archive.props.onClick();
  pin.props.onClick();
  assert.deepEqual(calls.splice(0), [["archive", "sc-s1", "s1"], ["pin", "sc-s1", "s1"]], "row verbs are forwarded with their real target for the host action handler");
});

test("workspace and folder shortcuts wear normal container faces, a jump mark, and reveal their actual target", () => {
  const { rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const calls = [];
  const render = (row, extra = {}) => api.SidebarRow({
    row, depth: row.depth, open: false, activeId: "", onOpen: (id) => calls.push(["open", id]), onToggle: (id) => calls.push(["toggle", id]),
    onReveal: (id) => calls.push(["reveal", id]), onArchive() {}, onPin() {}, onNewSession() {}, trigger: () => null, ...extra,
  });

  for (const [id, targetId, kind, title] of [["sc-ws", "w-ws", "workspace", "Work"], ["sc-folder", "f-1", "folder", "Release"]]) {
    const normal = rowOf(targetId);
    const pointer = rowOf(id);
    assert.equal(pointer.kind, "shortcut");
    assert.equal(pointer.type, "node");
    assert.equal(pointer.shortcut, true);
    assert.equal(pointer.presentationKind, kind, id + " is drawn as its target's kind");
    assert.equal(pointer.revealId, targetId, "a raw workspace registry id is resolved to the real w- row");
    assert.equal(pointer.title, title, "no 快捷方式 label replaces or prefixes the target title");
    assert.equal(pointer.status, normal.status, "it mirrors the target's single rollup icon");
    assert.equal(pointer.status, "done");
    assert.equal(pointer.count, normal.count);
    assert.equal(pointer.time, normal.time);
    assert.deepEqual(pointer.preview, normal.preview, "its hover card is the normal target card with the same aggregate statuses");
    const real = render(normal);
    const face = render(pointer);
    assert.equal(face.props.title, undefined, "the hover card, not the browser tooltip, explains the pointer");
    const classes = face.props.className.split(/\s+/);
    assert.ok(classes.includes("se-sbtree-node"));
    assert.ok(classes.includes("is-shortcut"));
    assert.equal(classes.includes("is-workspace"), kind === "workspace", "a workspace pointer keeps the workspace accent, a folder stays quiet");
    assert.equal(byClass(face, "se-sbtree-tag").length, 0, "the old 快捷方式 text tag is gone");
    assert.equal(textOf(face).includes(api.T("common.shortcut")), false, "no extra word competes with a normal container title");
    assert.deepEqual(byClass(face, "se-sbtree-glyph")[0].children[0].props, byClass(real, "se-sbtree-glyph")[0].children[0].props, "same target glyph as the normal row");
    assert.equal(textOf(byClass(face, "se-sbtree-name")[0]), textOf(byClass(real, "se-sbtree-name")[0]));
    assert.deepEqual(byClass(face, "se-sbtree-count").map(textOf), byClass(real, "se-sbtree-count").map(textOf));
    assert.deepEqual(byClass(face, "se-sbtree-time").map(textOf), byClass(real, "se-sbtree-time").map(textOf));
    const [label] = byClass(face, "se-sbtree-label");
    assert.deepEqual(nodeChildren(label).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-dot se-sbtree-rollup is-done", "se-sbtree-jump"], "the jump arrow follows the title and its rollup, before trailing facts");
    assert.equal(byClass(real, "se-sbtree-jump").length, 0, "only the pointer carries the extra mark");
    const [jump] = byClass(face, "se-sbtree-jump");
    assert.equal(jump.props.role, "img");
    assert.equal(jump.props["aria-label"], api.T("common.shortcut"));
    assert.equal(jump.children[0].props.name, "external");
    assert.equal(jump.children[0].props.size, 11);
    face.props.onClick();
    assert.deepEqual(calls.splice(0), [["reveal", targetId]], id + " jumps to and unfolds the real target row only; it neither toggles itself nor opens a session");
  }

  const idle = rowOf("w-idle");
  assert.equal(idle.status, undefined);
  assert.deepEqual(idle.preview, { kind: "workspace", title: "Empty", cwd: "C:\\registry\\empty", createdAt: Date.parse("2026-12-02T04:05:06.000Z"), statuses: [] });
  const noRollup = render({ ...rowOf("sc-ws"), status: undefined, preview: idle.preview });
  assert.deepEqual(nodeChildren(byClass(noRollup, "se-sbtree-label")[0]).map((child) => child.props.className), ["se-sbtree-name", "se-sbtree-jump"], "an idle container still groups its title with the jump mark, without inventing a status dot");
});

test("fixed folders and shortcuts to them get real folder cards, including a shortcut's target facts", async (t) => {
  const { now, rows } = shortcutRows();
  const rowOf = (id) => rows.find((row) => row.id === id);
  const labels = { "f-ungrouped": api.T("common.ungrouped"), "f-favorites": api.T("common.favorites"), "f-todos": api.T("common.toDo") };
  for (const [id, title] of Object.entries(labels)) {
    const row = rowOf(id);
    assert.equal(row.preview.kind, "folder", id + " is still a special folder, now with a card");
    assert.equal(row.preview.title, title);
    assert.equal(row.title, title);
    assert.equal(row.status ?? "", api.sidebarRollupKindOf(row.preview.statuses), id + " draws the rollup its card explains");
    const view = renderTreeRow(row);
    assert.equal(view.props.title, undefined, "its card replaces the duplicate browser tooltip");
    assert.equal(byClass(view, "se-sbtree-jump").length, 0, "the real special folder is not itself a pointer");
    assert.equal(byClass(view, "se-sbtree-tooltip").length, 0);
  }
  const liveStatuses = [{ key: "running", kind: "run", label: api.T("presentation.running"), count: 1 }, { key: "done", kind: "done", label: api.T("hover.unread"), count: 1 }];
  // Unfiled has one home session and four visible pointer rows. Pointers count as rows, never as
  // their targets' whole session lists. The session pointer contributes its live target facts.
  assert.deepEqual(rowOf("f-ungrouped").preview, { kind: "folder", title: api.T("common.ungrouped"), count: 5, at: now - 30000, statuses: [] }, "a special folder carries the same live facts as an ordinary folder card; pointers to other containers do not borrow their targets' session rollups");
  assert.equal(rowOf("f-ungrouped").count, 5);
  assert.equal(rowOf("f-ungrouped").status, undefined, "its only home session is idle, so no rollup is invented from folder pointers");
  // Favorites and To-dos are not homes. Their sessions arrive only as references; the fixed
  // folder and its pointer must count and summarize them from those actual visible rows.
  assert.deepEqual(rowOf("f-favorites").preview, { kind: "folder", title: api.T("common.favorites"), count: 1, at: now - 60000, statuses: liveStatuses });
  assert.equal(rowOf("f-favorites").status, "done");
  assert.equal(rowOf("f-favorites").time, api.T("sidebar.min", { 0: 1 }));
  assert.deepEqual(rowOf("f-todos").preview, { kind: "folder", title: api.T("common.toDo"), count: 1, at: now - 30000, statuses: [] }, "a todo with only an idle session has a count and activity, but no invented rollup");
  assert.equal(rowOf("f-todos").status, undefined);
  const todoPointer = rowOf("sc-s2");
  assert.equal(todoPointer.targetId, "s2");
  assert.deepEqual(todoPointer.preview, rowOf("s2").preview, "a todo pointer still presents its live target session, not the todo folder");
  assert.equal(todoPointer.count, undefined, "a session face has no container count");

  const pointer = rowOf("sc-fav");
  assert.equal(pointer.presentationKind, "folder");
  assert.equal(pointer.revealId, "f-favorites");
  assert.equal(pointer.title, api.T("common.favorites"));
  assert.deepEqual(pointer.preview, rowOf("f-favorites").preview, "a pointer to a fixed folder shows that folder's normal card, not a workspace or a broken-shortcut card");
  const normalGlyph = byClass(renderTreeRow(rowOf("f-favorites")), "se-sbtree-glyph")[0].children[0].props;
  const face = api.SidebarRow({ row: pointer, depth: pointer.depth, open: false, onReveal: (id) => { pointer.jumped = id; }, onToggle() {}, onOpen() {} });
  assert.deepEqual(byClass(face, "se-sbtree-glyph")[0].children[0].props, normalGlyph, "the pointer keeps the star icon of Favorites");
  assert.equal(byClass(face, "se-sbtree-jump").length, 1);
  face.props.onClick();
  assert.equal(pointer.jumped, "f-favorites");

  const missing = rowOf("sc-gone");
  assert.equal(missing.preview, undefined);
  assert.equal(missing.revealId, "");
  assert.equal(missing.title, api.T("presentation.brokenShortcut"));

  // The real card component renders the ordinary folder preview produced for a fixed folder and
  // for its pointer. Its title is also the copy payload in both cases.
  clipboard.length = 0;
  const page = mountCard(t, rowOf("f-ungrouped").preview, { now });
  page.enter();
  page.clock.advance(800);
  await tick();
  const card = page.card();
  assert.ok(card, "hovering a special folder opens a card");
  assert.equal(textOf(byClass(card, "se-sbhover-title")[0]), api.T("common.ungrouped"));
  assert.equal(textOf(byClass(card, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "5" }));
  assert.equal(textOf(byClass(card, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 30000, now));
  assert.equal(byClass(card, "se-sbhover-path").length, 0);
  assert.equal(byClass(card, "se-sbhover-status").length, 0, "the unfiled view has no live sessions: its pointers to containers do not copy their targets' rollups");
  card.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, [api.T("common.ungrouped")]);
  page.mounted.unmount();

  clipboard.length = 0;
  const pointerPage = mountCard(t, rowOf("sc-fav").preview, { now });
  pointerPage.enter();
  pointerPage.clock.advance(800);
  await tick();
  const pointerCard = pointerPage.card();
  assert.ok(pointerCard, "a pointer to Favorites gets the folder card too");
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-title")[0]), api.T("common.favorites"));
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-meta")[0]), api.T("rows.sessions", { 0: "1" }));
  assert.equal(textOf(byClass(pointerCard, "se-sbhover-time")[0]), api.sidebarHoverRelativeTime(now - 60000, now));
  assert.deepEqual(byClass(pointerCard, "se-sbhover-status").map((status) => status.props["data-status"]), ["running", "done"], "a pointer to a populated special folder shows the same live summary as that folder");
  assert.equal(byClass(pointerCard, "se-sbhover-path").length, 0, "the folder preview has no invented directory");
  pointerCard.props.onClick({ currentTarget: null });
  await tick();
  assert.deepEqual(clipboard, [api.T("common.favorites")]);
  pointerPage.mounted.unmount();
});

test("panel CSS keeps one rotating spinner implementation and lets a long title ellipsize before its status", () => {
  const css = readFileSync(new URL("../assets/panel.css", import.meta.url), "utf8");
  assert.equal(css.includes("se-sbtree-spin"), false, "the separate pseudo-element spinner is gone");
  assert.equal(/\.se-sbtree-dot(?:\.[\w-]+)*::(?:before|after)/.test(css), false, "the status cell draws no pseudo-element dot or ring of its own");
  assert.equal(css.match(/animation:se-sbhover-(?:rotate|breathe-left|breathe-right) /g)?.length, 3, "only the shared rotor and two arcs rotate or breathe");
  assert.equal(css.match(/animation-delay:var\(--se-sbhover-phase,0ms\)/g)?.length, 3, "all three animations honor the same fallback phase");
  assert.ok(css.includes(".se-sbtree-label{flex:1;min-width:0;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,8px);margin-right:12px}"));
  assert.ok(css.includes(".se-sbtree-label .se-sbtree-name{flex:0 1 auto;margin-right:0}"), "the name shrinks with ellipsis while the non-shrinking status cell stays visible");
  assert.match(css, /\.se-sbhover-spinner-track,\.se-sbhover-spinner-arc\{[^}]*border-radius:50%;corner-shape:round\}/, "the ring opts out of DSH's squircle corners");
  assert.match(css, /\.se-sbhover-dot:not\(\.is-run\)::after\{[^}]*border-radius:50%;corner-shape:round/, "solid status dots stay circular too");
});
