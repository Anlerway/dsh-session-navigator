/**
 * The feature-entries group owns this plugin's footprint in DSH's own chrome:
 * the strip above the conversation, its style, and the two session-menu rows.
 * `settings-page.test.mjs` walks every group; these cases are one group.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { collect, textOf, byClass, renderSettings, page } from "./support/settings-harness.mjs";

/** The group, found by its heading rather than by its position on the page. */
const headerGroup = (tree) =>
  collect(tree, byClass("se-set-grp")).find((group) => textOf(group).includes("setGroupHeader"));

/** The write is queued behind the page's promise chain; one tick is enough. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
test("功能入口 offers 自动 / 仅显示图标 / 关闭 and a checkbox per entry", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({ mode: "panel", component: "absent" });
  const header = headerGroup(tree);
  assert.ok(header, "the group is on the page");
  // The two cards name what they own; the page carries no prose of its own.
  assert.match(textOf(header), /setHeaderButtons/, "the header card names its buttons");
  assert.match(textOf(header), /setMenuRows/, "the menu card names its rows");

  const chips = collect(header, byClass("se-set-chip"));
  // The sidebar layout leads the group: it decides whose browser the rail draws, the largest choice here.
  assert.deepEqual(chips.map(textOf), ["setSidebarNative", "setSidebarTree", "setHeaderAuto", "setHeaderIcon", "setHeaderOff"]);
  assert.match(chips[0].props.className, /\bon\b/, "原生 is the default");
  assert.match(chips[2].props.className, /\bon\b/, "自动 is the default");
  // The tree-rail entry leads the switches — it sits with the chips it modifies, not with the buttons; then one switch per header button and per menu row.
  const switches = collect(header, byClass("se-set-switch"));
  assert.equal(switches.length, 9, "five buttons, two menu rows, 树状侧边栏入口 and the recent-sessions strip");
  assert.match(textOf(header), /setSidebarEntry/, "the entry row is in this group");
  assert.ok(switches.filter((_, index) => index !== 1).every((item) => /\bon\b/.test(item.props.className)), "everything DSH already had ships drawn");
  assert.match(switches[0].props.className, /\bon\b/, "the entry ships on");
  // The strip is the one addition that ships off: a header that grows a row is not what every user wants first.
  assert.doesNotMatch(switches[1].props.className, /\bon\b/, "the strip ships off");

  chips[3].props.onClick();
  await settle();
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write, "the click writes immediately");
  // The list travels with the style: switching to icons-only must not un-hide a button somebody turned off earlier.
  assert.deepEqual(write.body, { shell: { header: { style: "icon", hidden: [] } } });

  const after = await driver.settle(() => page(driver, api, t));
  const afterChips = collect(headerGroup(after), byClass("se-set-chip"));
  assert.match(afterChips[3].props.className, /\bon\b/, "仅显示图标 is now the chosen chip");

  // Off keeps the list too, and writes the same two keys.
  afterChips[4].props.onClick();
  await settle();
  const writes = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.deepEqual(writes[writes.length - 1].body, { shell: { header: { style: "off", hidden: [] } } });
});
test("最近会话标签条的开关自带一个键，写的是它自己", async () => {
  const { tree, calls } = await renderSettings({ mode: "panel", component: "absent" });
  const header = headerGroup(tree);
  assert.match(textOf(header), /setStrip/, "the row names the strip");
  const switches = collect(header, byClass("se-set-switch"));
  // [1] sits right under the tree-rail entry: the strip is one more row of DSH's own chrome.
  assert.doesNotMatch(switches[1].props.className, /\bon\b/, "the strip ships off");
  switches[1].props.onClick();
  await settle();
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write, "the click writes immediately");
  assert.deepEqual(write.body, { shell: { strip: { enabled: true } } });
});
test("一个复选框关掉一个入口，写的是整张名单", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({ mode: "panel", component: "absent" });
  const switches = collect(headerGroup(tree), byClass("se-set-switch"));
  // [0] is the tree-rail entry, [1] the strip switch; the archive button is the first header button after them.
  switches[2].props.onClick();
  await settle();
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write);
  // The archive button is first in the catalog, so the list names it and nothing else; the style rides along because the row does not own it.
  assert.deepEqual(write.body, { shell: { header: { style: "auto", hidden: ["archive"] } } });

  const after = await driver.settle(() => page(driver, api, t));
  const afterSwitches = collect(headerGroup(after), byClass("se-set-switch"));
  assert.doesNotMatch(afterSwitches[2].props.className, /\bon\b/, "归档 is off now");

  // The menu list is its own key: turning the display switch off writes only that group.
  afterSwitches[7].props.onClick();
  await settle();
  const writes = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.deepEqual(writes[writes.length - 1].body, { shell: { menu: { hidden: ["reveal"] } } });
});
