/**
 * The data-directory group: where the folder lives, how big it is, and how the
 * size row catches up after something else on the page moved bytes around — a
 * clear pressed inside the group, or a component installed from the group below.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { collect, textOf, byClass, page, renderSettings } from "./support/settings-harness.mjs";

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

const chipLabelled = (tree, key) => collect(tree, byClass("se-set-chip")).find((chip) => textOf(chip) === key);

const componentGroup = (tree) =>
  collect(tree, byClass("se-set-grp")).find((group) => textOf(group).includes("setGroupComponent"));

const CANDIDATE = { root: "C:/Users/me/.dsh/dsh-orb/electron-runtime", electronVersion: "44.0.0", hasDefaultApp: true };

/** The data-directory group, wherever it sits on the page. */
const dataGroup = (tree) => collect(tree, byClass("se-set-grp")).find((group) => textOf(group).includes("setGroupData"));

test("数据目录 offers 还原至默认位置 only when there is a default to go back to", async () => {
  const away = await renderSettings({
    dataDirInfo: {
      current: "D:/se",
      recorded: "D:/se",
      defaultDir: "C:/Users/me/.dsh-session-navigator",
      atDefault: false,
      restorable: true,
      fromEnv: false,
      exists: true,
      sizeBytes: 2048,
      contents: [],
    },
  });
  // Order matters: restore sits in front of "change location", because it is the cheaper action and the one a user who moved the directory wants most.
  assert.deepEqual(collect(dataGroup(away.tree), byClass("se-set-chip")).map(textOf), [
    "setDataDirRestore",
    "setDataDirChange",
    "setCacheGo",
  ]);

  // Already home: nothing to restore.
  const home = await renderSettings({
    dataDirInfo: {
      current: "C:/Users/me/.dsh-session-navigator",
      recorded: "C:/Users/me/.dsh-session-navigator",
      defaultDir: "C:/Users/me/.dsh-session-navigator",
      atDefault: true,
      restorable: false,
      fromEnv: false,
      exists: true,
      sizeBytes: 2048,
      contents: [],
    },
  });
  assert.deepEqual(collect(dataGroup(home.tree), byClass("se-set-chip")).map(textOf), [
    "setDataDirChange",
    "setCacheGo",
  ]);

  // Pinned by the environment: the button would be undone on the next start.
  const pinned = await renderSettings({
    dataDirInfo: {
      current: "D:/se",
      recorded: "D:/se",
      defaultDir: "C:/Users/me/.dsh-session-navigator",
      atDefault: false,
      restorable: false,
      fromEnv: true,
      exists: true,
      sizeBytes: 2048,
      contents: [],
    },
  });
  assert.deepEqual(collect(dataGroup(pinned.tree), byClass("se-set-chip")).map(textOf), [
    "setDataDirChange",
    "setCacheGo",
  ]);
});

test("还原至默认位置 inspects the default folder and confirms it as a restore", async () => {
  const info = {
    current: "D:/se",
    recorded: "D:/se",
    defaultDir: "C:/Users/me/.dsh-session-navigator",
    atDefault: false,
    restorable: true,
    fromEnv: false,
    exists: true,
    sizeBytes: 2048,
    contents: [],
  };
  const { tree, calls, driver, api, t } = await renderSettings({ dataDirInfo: info });

  chipLabelled(tree, "setDataDirRestore").props.onClick();
  await tick();
  // The client never builds a home path of its own; it asks the host to inspect the one the host named.
  const inspect = calls.find((call) => call.method === "POST" && call.url.endsWith("/datadir/inspect"));
  assert.deepEqual(inspect.body, { target: info.defaultDir });

  const planned = await driver.settle(() => page(driver, api, t));
  const group = dataGroup(planned);
  assert.match(textOf(group), /setDataDirRestoreConfirm/, "coming home is a restore, not a migration");
  assert.ok(textOf(group).includes(info.defaultDir), "the confirmation names the folder");

  chipLabelled(group, "setDataDirRestoreGo").props.onClick();
  await tick();
  const migrate = calls.find((call) => call.method === "POST" && call.url.endsWith("/datadir/migrate"));
  assert.deepEqual(migrate.body, { target: info.defaultDir, mode: "move" });

  const done = await driver.settle(() => page(driver, api, t));
  assert.match(textOf(dataGroup(done)), /setDataDirRestored/, "the note says restored, not moved");
  // The row catches up with the host: the button is gone and the path is home.
  assert.equal(chipLabelled(dataGroup(done), "setDataDirRestore"), undefined);
});

test("位置确认位于占用空间上方", async () => {
  // Restoring shares the migration plan row; either way the confirmation sits directly above the usage it is about to change.
  const info = {
    current: "D:/se",
    recorded: "D:/se",
    defaultDir: "C:/Users/me/.dsh-session-navigator",
    atDefault: false,
    restorable: true,
    fromEnv: false,
    exists: true,
    sizeBytes: USAGE.reduce((sum, entry) => sum + entry.bytes, 0),
    usage: USAGE,
    contents: [],
  };
  const { tree, driver, api, t } = await renderSettings({ dataDirInfo: info });
  chipLabelled(tree, "setDataDirRestore").props.onClick();
  await tick();
  const group = dataGroup(await driver.settle(() => page(driver, api, t)));
  const rows = collect(group, byClass("se-set-row"));
  const confirmRow = rows.findIndex((row) => textOf(row).includes("setDataDirRestoreConfirm"));
  const usageRow = rows.findIndex(byClass("se-usage-row"));
  assert.ok(confirmRow >= 0 && usageRow >= 0, "both the confirmation and the usage row are shown");
  assert.ok(confirmRow < usageRow, "the confirmation comes before the usage row");
});

/** How many times the page has asked the host for the directory's size. */
const sizeReads = (calls) => calls.filter((call) => call.method === "GET" && /\/datadir$/.test(call.url)).length;

/** The number the size-on-disk row is printing right now. */
const sizeText = (tree) => textOf(collect(dataGroup(tree), byClass("se-set-path"))[1] ?? { children: "" });

test("占用大小 follows 清理缓存 instead of keeping the number from mount", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    dataDirInfo: {
      current: "D:/se",
      recorded: "D:/se",
      defaultDir: "D:/se",
      atDefault: true,
      restorable: false,
      fromEnv: false,
      exists: true,
      sizeBytes: 9_000_000,
      contents: [],
    },
    clear: {
      freedBytes: 4_000_000,
      caches: ["sessions"],
      tmp: { removed: 1, bytes: 4_000_000 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      manifest: { removed: 1, bytes: 0 },
      skipped: [],
      tookMs: 3,
    },
  });
  // One read on mount. The clear below the size row is what makes it read again: the button sits in this group, so the refresh is a plain call, not a token.
  assert.equal(sizeReads(calls), 1);
  const before = sizeText(tree);

  chipLabelled(tree, "setCacheGo").props.onClick();
  await tick();

  const after = await driver.settle(() => page(driver, api, t));
  assert.equal(sizeReads(calls), 2, "the clear is news to the size row, so it re-reads");
  assert.notEqual(sizeText(after), before, "and the row stops printing the pre-clear number");
});

test("安装 and 卸载组件 both refresh 占用大小", async () => {
  const info = {
    current: "D:/se",
    recorded: "D:/se",
    defaultDir: "D:/se",
    atDefault: true,
    restorable: false,
    fromEnv: false,
    exists: true,
    sizeBytes: 2048,
    contents: [],
  };
  const borrowed = await renderSettings({ component: "absent", dataDirInfo: info, scan: { candidates: [CANDIDATE] } });
  assert.equal(sizeReads(borrowed.calls), 1);
  // A runtime arriving (~150 MB) and one leaving are both news to the size row.
  // The arrival borrows because the stub leaves a plain install forever in
  // `downloading`, and a poll that never ends keeps this test file alive.
  collect(componentGroup(borrowed.tree), byClass("se-set-chip"))
    .find((chip) => textOf(chip) === "setCompScan")
    .props.onClick();
  await tick();
  const scanned = await borrowed.driver.settle(() => page(borrowed.driver, borrowed.api, borrowed.t));
  collect(componentGroup(scanned), byClass("se-set-chip"))
    .find((chip) => textOf(chip) === "setCompBorrow")
    .props.onClick();
  await tick();
  await borrowed.driver.settle(() => page(borrowed.driver, borrowed.api, borrowed.t));
  assert.equal(sizeReads(borrowed.calls), 2, "install");

  const ready = await renderSettings({
    componentInfo: { phase: "ready", version: "1.0.0", installed: true, sizeBytes: 150_000_000 },
    dataDirInfo: info,
  });
  collect(componentGroup(ready.tree), byClass("se-set-chip"))
    .find((chip) => textOf(chip) === "setCompRemove")
    .props.onClick();
  await tick();
  await ready.driver.settle(() => page(ready.driver, ready.api, ready.t));
  assert.equal(sizeReads(ready.calls), 2, "remove");
});

const MB = 1024 * 1024;
const USAGE = [
  { key: "runtime", bytes: 150 * MB },
  { key: "cache", bytes: 4 * MB },
  { key: "essential", bytes: MB },
  { key: "trash", bytes: 0 },
  { key: "wallpaper", bytes: 2 * MB },
  { key: "other", bytes: 0 },
];

test("占用空间 draws one colored segment and legend entry per non-empty storage type", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    dataDirInfo: {
      current: "D:/se",
      recorded: "D:/se",
      defaultDir: "D:/se",
      atDefault: true,
      restorable: false,
      fromEnv: false,
      exists: true,
      sizeBytes: USAGE.reduce((sum, entry) => sum + entry.bytes, 0),
      usage: USAGE,
      contents: [],
    },
    clear: {
      freedBytes: 4 * MB,
      caches: [],
      tmp: { removed: 0, bytes: 0 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      manifest: { removed: 0, bytes: 0 },
      skipped: [],
      tookMs: 3,
    },
  });
  const group = dataGroup(tree);
  assert.equal(sizeText(tree), "157 MB");
  const [bar] = collect(group, byClass("se-usage-bar"));
  assert.equal(bar.props.role, "img");
  assert.equal(
    bar.props["aria-label"],
    "setDataDirSize: setDataDirUsageRuntime 150 MB · setDataDirUsageCache 4.0 MB · setDataDirUsageEssential 1.0 MB · setDataDirUsageWallpaper 2.0 MB",
  );
  const segments = collect(bar, byClass("se-usage-seg"));
  assert.deepEqual(segments.map((node) => node.props.className), [
    "se-usage-seg se-usage-runtime",
    "se-usage-seg se-usage-cache",
    "se-usage-seg se-usage-essential",
    "se-usage-seg se-usage-wallpaper",
  ]);
  // Segment widths are proportional to bytes; the flex gap and minimum width are CSS's job.
  assert.deepEqual(segments.map((node) => node.props.style.flexGrow), [150 * MB, 4 * MB, MB, 2 * MB]);
  assert.equal(segments[0].props.title, "setDataDirUsageRuntime 150 MB");
  const items = collect(group, byClass("se-usage-item"));
  assert.deepEqual(items.map(textOf), [
    "setDataDirUsageRuntime150 MB",
    "setDataDirUsageCache4.0 MB",
    "setDataDirUsageEssential1.0 MB",
    "setDataDirUsageWallpaper2.0 MB",
  ]);
  assert.equal(collect(group, byClass("se-usage-dot")).length, 4);
  assert.ok(!textOf(group).includes("setDataDirUsageTrash"), "empty buckets have no legend entry");
  assert.ok(!textOf(group).includes("setDataDirUsageOther"), "empty buckets have no legend entry");

  chipLabelled(group, "setCacheGo").props.onClick();
  await tick();
  const after = await driver.settle(() => page(driver, api, t));
  assert.equal(sizeReads(calls), 2);
  assert.equal(sizeText(after), "153 MB");
  assert.deepEqual(
    collect(dataGroup(after), byClass("se-usage-seg")).map((node) => node.props.className),
    ["se-usage-seg se-usage-runtime", "se-usage-seg se-usage-essential", "se-usage-seg se-usage-wallpaper"],
  );
  assert.deepEqual(
    collect(dataGroup(after), byClass("se-usage-item")).map(textOf),
    ["setDataDirUsageRuntime150 MB", "setDataDirUsageEssential1.0 MB", "setDataDirUsageWallpaper2.0 MB"],
  );
});

test("占用空间 omits the bar and legend when every bucket is empty", async () => {
  const { tree } = await renderSettings({
    dataDirInfo: {
      current: "D:/se",
      recorded: "D:/se",
      defaultDir: "D:/se",
      atDefault: true,
      restorable: false,
      fromEnv: false,
      exists: true,
      sizeBytes: 0,
      usage: USAGE.map((entry) => ({ ...entry, bytes: 0 })),
      contents: [],
    },
  });
  const group = dataGroup(tree);
  assert.equal(sizeText(tree), "-");
  assert.equal(collect(group, byClass("se-usage-bar")).length, 0);
  assert.equal(collect(group, byClass("se-usage-legend")).length, 0);
});

test("清理缓存 reports what came back, and skips a download in flight", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    clear: {
      freedBytes: 1_500_000,
      caches: ["sessions", "log-facts"],
      tmp: { removed: 2, bytes: 1_500_000 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      skipped: ["component-busy"],
      tookMs: 4,
    },
  });
  chipLabelled(tree, "setCacheGo").props.onClick();
  await tick();

  const cleared = calls.find((call) => call.method === "POST" && call.url.endsWith("/cache/clear"));
  assert.ok(cleared);
// No revision is cited: a clear must not 409 because another window toggled a
// switch while this page was open.
  assert.equal(cleared.headers["if-match"], undefined);

  const after = await driver.settle(() => page(driver, api, t));
  const text = textOf(dataGroup(after));
  assert.match(text, /setCacheFreed/);
  assert.match(text, /setCacheSkipped/, "a busy component's download directory is skipped, not deleted");
});

test("清理缓存 says why the window's profile was left alone", async () => {
  const { tree, driver, api, t } = await renderSettings({
    clear: {
      freedBytes: 900,
      caches: ["sessions"],
      tmp: { removed: 1, bytes: 900 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      profile: { removed: 0, bytes: 0 },
      skipped: ["window-open"],
      tookMs: 3,
    },
  });
  chipLabelled(tree, "setCacheGo").props.onClick();
  await tick();

  const after = await driver.settle(() => page(driver, api, t));
  const text = textOf(dataGroup(after));
  assert.match(text, /setCacheWindowOpen/, "an open window is named, not silently left out");
  assert.ok(!/setCacheSkipped/.test(text), "and it is not reported as a component install");
});

test("清理缓存 offers to end Electron and then removes the profile it was holding", async () => {
  const answers = [
    {
      freedBytes: 512,
      caches: ["sessions"],
      tmp: { removed: 1, bytes: 512 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      profile: { removed: 0, bytes: 0 },
      skipped: ["window-open"],
      tookMs: 2,
    },
    {
      freedBytes: 2048,
      caches: ["sessions", "detached-profile"],
      tmp: { removed: 0, bytes: 0 },
      downloads: { removed: 0, bytes: 0 },
      staging: { removed: 0, bytes: 0 },
      profile: { removed: 1, bytes: 2048 },
      skipped: [],
      tookMs: 5,
    },
  ];
  const bodies = [];
  const { tree, calls, driver, api, t } = await renderSettings({
    clear(call) {
      bodies.push(call.body);
      return answers[bodies.length - 1];
    },
  });

  chipLabelled(tree, "setCacheGo").props.onClick();
  await tick();
  const afterFirst = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(bodies, [{}], "the ordinary clear does not ask to end Electron");
  assert.match(textOf(dataGroup(afterFirst)), /setCacheWindowOpen/);
  const endElectron = chipLabelled(afterFirst, "setCacheEndElectron");
  assert.ok(endElectron, "the skipped profile comes with an explicit action to end Electron and retry");

  endElectron.props.onClick();
  await tick();
  const afterSecond = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(bodies, [{}, { closeWindow: true }]);
  const clears = calls.filter((call) => call.method === "POST" && call.url.endsWith("/cache/clear"));
  assert.equal(clears.length, 2);
  assert.equal(clears[1].headers["if-match"], undefined, "ending Electron and clearing is still not a settings write");
  const secondText = textOf(dataGroup(afterSecond));
  assert.match(secondText, /setCacheFreed/);
  assert.ok(!/setCacheWindowOpen|setCacheEndElectron/.test(secondText), "once Electron is gone the hint and its action disappear");
});

test("清理缓存 shows it is busy while Electron is being ended", async () => {
  let release;
  let calls = 0;
  const { tree, driver, api, t } = await renderSettings({
    clear() {
      calls += 1;
      if (calls === 1) {
        return {
          freedBytes: 512, caches: ["sessions"], tmp: { removed: 1, bytes: 512 },
          downloads: { removed: 0, bytes: 0 }, staging: { removed: 0, bytes: 0 },
          profile: { removed: 0, bytes: 0 }, skipped: ["window-open"], tookMs: 2,
        };
      }
      return new Promise((resolve) => { release = resolve; });
    },
  });
  chipLabelled(tree, "setCacheGo").props.onClick();
  await tick();
  const waiting = await driver.settle(() => page(driver, api, t));
  chipLabelled(waiting, "setCacheEndElectron").props.onClick();
  await tick();
  const busy = await driver.settle(() => page(driver, api, t));
  const busyText = textOf(dataGroup(busy));
  assert.match(busyText, /setCacheClearing/);
  assert.ok(!/setCacheEndElectron/.test(busyText), "the action is not offered again while it is running");
  assert.equal(chipLabelled(busy, "setCacheClearing").props.disabled, true);
  release({
    freedBytes: 2048, caches: ["sessions", "detached-profile"], tmp: { removed: 0, bytes: 0 },
    downloads: { removed: 0, bytes: 0 }, staging: { removed: 0, bytes: 0 },
    profile: { removed: 1, bytes: 2048 }, skipped: [], tookMs: 5,
  });
  const done = await driver.settle(() => page(driver, api, t));
  assert.equal(chipLabelled(done, "setCacheGo").props.disabled, false);
  assert.ok(!/setCacheClearing/.test(textOf(dataGroup(done))));
});
