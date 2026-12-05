/**
 * 快捷键 on the settings page: the group draws every command with the chord it
 * actually answers, and the two buttons do what they say — one records a new
 * chord, the other drops every override.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { collect, textOf, byClass, renderSettings, page } from "./support/settings-harness.mjs";

/** The keymap group, found by its heading rather than by its position. */
const keymapGroup = (tree) =>
  collect(tree, byClass("se-set-grp")).find((group) => textOf(collect(group, byClass("se-set-h"))[0]).startsWith("setGroupKeys"));

const chipsOf = (tree) => collect(keymapGroup(tree), byClass("se-key-chip"));
const headsOf = (tree) => collect(keymapGroup(tree), byClass("se-key-head"));

/**
 * The two groups ship folded: a settings page that opens with twelve chips on it
 * reads as a spreadsheet, so the rows wait for a heading click. Every assertion
 * about a chip therefore has to open the groups first.
 */
const expandAll = async (tree, driver, api, t) => {
  for (const head of headsOf(tree)) {
    if (head.props["aria-expanded"] !== true) head.props.onClick();
  }
  return driver.settle(() => page(driver, api, t));
};

test("快捷键 lists every command with the chord it answers", async () => {
  const { tree, driver, api, t } = await renderSettings();
  assert.ok(keymapGroup(tree), "the page draws the group");
  // Folded by default: two headings, no chips.
  assert.deepEqual(headsOf(tree).map((head) => head.props["aria-expanded"]), [false, false]);
  assert.equal(chipsOf(tree).length, 0, "nothing is drawn until a group opens");

  const expanded = await expandAll(tree, driver, api, t);
  const chips = chipsOf(expanded);
  assert.equal(chips.length, 12, "four panel commands and eight actions");
  // 打开面板 comes first, so the panel group opens with the way in.
  assert.equal(textOf(chips[0]), "Ctrl+Shift+E");
  assert.equal(textOf(chips[1]), "Esc");
  assert.equal(textOf(chips[3]), "Shift+D", "在独立窗口中打开 is a panel command");
  assert.equal(textOf(chips[4]), "Ctrl+Shift+N", "新建文件夹 is the first action");
  // Every chip names its command for a screen reader, so the row is not a wall
  // of bare chord text.
  assert.match(chips[0].props["aria-label"], /setKeysActPanelOpen/);
  assert.match(chips[1].props["aria-label"], /setKeysActPanelClose/);
});

test("每个分组自己折起来，点标题才展开那一组", async () => {
  const { tree, driver, api, t } = await renderSettings();
  // Only 面板功能 is opened here: its four commands appear, the eight actions stay
  // folded, so the heading — not the page — decides how tall the group is.
  headsOf(tree)[0].props.onClick();
  const opened = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(headsOf(opened).map((head) => head.props["aria-expanded"]), [true, false]);
  assert.equal(chipsOf(opened).length, 4, "打开 / 关闭 / 搜索框聚焦 / 在独立窗口中打开");
  assert.match(textOf(headsOf(opened)[0]), /setKeysGroupPanel/);
  assert.match(textOf(headsOf(opened)[0]), /4/, "the heading counts its commands");
});

test("a recorded chord shows in place of the default", async () => {
  const { tree, driver, api, t } = await renderSettings({ keys: { "list.copy": "mod+shift+c" } });
  const chips = chipsOf(await expandAll(tree, driver, api, t));
  const labels = chips.map(textOf);
  assert.ok(labels.includes("Ctrl+Shift+C"), "the custom chord is drawn");
  assert.ok(!labels.includes("Ctrl+C"), "the default it replaced is gone");
});

test("a chord that collides with an earlier command is shown as lost, not as bound", async () => {
  const { tree, driver, api, t } = await renderSettings({ keys: { "session.rename": "mod+e" }, interpolate: true });
  const chips = chipsOf(await expandAll(tree, driver, api, t));
  // 面板 keeps Ctrl+E because it comes first in the catalog…
  assert.ok(chips.map(textOf).includes("Ctrl+E"));
  // …and 重命名 goes dark with the reason on its title.
  const rename = chips.find((chip) => chip.props["aria-label"].startsWith("setKeysActSessionRename"));
  assert.ok(rename, "the row is still drawn");
  assert.equal(textOf(rename), "setKeysUnbound");
  assert.match(rename.props.title, /setKeysConflict/);
  assert.match(rename.props.title, /setKeysActPanelSearch/);
});

test("恢复默认 is disabled until there is something to restore", async () => {
  const { tree } = await renderSettings();
  const reset = collect(keymapGroup(tree), byClass("se-set-chip"))[0];
  assert.equal(textOf(reset), "setKeysResetBtn");
  assert.equal(reset.props.disabled, true, "no overrides, nothing to restore");
});

test("恢复默认 writes an empty override map and the page goes back to the defaults", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({ keys: { "list.copy": "mod+shift+c" } });
  const opened = await expandAll(tree, driver, api, t);
  const reset = collect(keymapGroup(opened), byClass("se-set-chip"))[0];
  assert.equal(reset.props.disabled, false);

  reset.props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write, "the click writes immediately");
  // The whole map, not one key: a per-key merge could unbind but never restore
  // a default the user never touched.
  assert.deepEqual(write.body, { keys: { bindings: {} } });

  const after = await driver.settle(() => page(driver, api, t));
  assert.ok(chipsOf(after).map(textOf).includes("Ctrl+C"), "the default is drawn again");
});
