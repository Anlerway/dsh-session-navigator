/**
 * 功能入口 — the group that owns this plugin's footprint in DSH's own chrome:
 * the strip above the conversation, the style it wears, and the two rows this
 * plugin adds to DSH's session menu.
 *
 * Apart from settings-page.test.mjs because that file is a walk over every
 * group, while these cases are about one group's two write paths.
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
  // 侧边栏 leads the group: it decides whose browser the rail draws, which is
  // the largest of the choices this group makes.
  assert.deepEqual(chips.map(textOf), ["setSidebarNative", "setSidebarTree", "setHeaderAuto", "setHeaderIcon", "setHeaderOff"]);
  assert.match(chips[0].props.className, /\bon\b/, "原生 is the default");
  assert.match(chips[2].props.className, /\bon\b/, "自动 is the default");
  // 树状侧边栏入口 leads the switches — it sits with the chips it modifies, not
  // down with the buttons. Then one switch per header button and per menu row.
  const switches = collect(header, byClass("se-set-switch"));
  assert.equal(switches.length, 8, "five buttons, two menu rows, plus 树状侧边栏入口");
  assert.match(textOf(header), /setSidebarEntry/, "the entry row is in this group");
  assert.ok(switches.every((item) => /\bon\b/.test(item.props.className)), "everything ships drawn");
  assert.match(switches[0].props.className, /\bon\b/, "the entry ships on");

  chips[3].props.onClick();
  await settle();
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write, "the click writes immediately");
  // The list travels with the style: switching to 仅显示图标 must not also
  // un-hide a button somebody turned off in an earlier visit.
  assert.deepEqual(write.body, { shell: { header: { style: "icon", hidden: [] } } });

  const after = await driver.settle(() => page(driver, api, t));
  const afterChips = collect(headerGroup(after), byClass("se-set-chip"));
  assert.match(afterChips[3].props.className, /\bon\b/, "仅显示图标 is now the chosen chip");

  // 关闭 keeps the list too, and writes the same two keys.
  afterChips[4].props.onClick();
  await settle();
  const writes = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.deepEqual(writes[writes.length - 1].body, { shell: { header: { style: "off", hidden: [] } } });
});
test("一个复选框关掉一个入口，写的是整张名单", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({ mode: "panel", component: "absent" });
  const switches = collect(headerGroup(tree), byClass("se-set-switch"));
  // [0] is 树状侧边栏入口; 归档 is the first header button after it.
  switches[1].props.onClick();
  await settle();
  const write = calls.find((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.ok(write);
  // 归档 is first in the catalog, so the list names it and nothing else; the
  // style rides along because the row does not own it.
  assert.deepEqual(write.body, { shell: { header: { style: "auto", hidden: ["archive"] } } });

  const after = await driver.settle(() => page(driver, api, t));
  const afterSwitches = collect(headerGroup(after), byClass("se-set-switch"));
  assert.doesNotMatch(afterSwitches[1].props.className, /\bon\b/, "归档 is off now");

  // The menu list is its own key: turning 显示 off writes only that group.
  afterSwitches[6].props.onClick();
  await settle();
  const writes = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.deepEqual(writes[writes.length - 1].body, { shell: { menu: { hidden: ["reveal"] } } });
});
