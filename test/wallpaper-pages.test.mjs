/** The picker is a paged gallery behind one Wallpaper Engine master switch: four posters across,
 * three rows a page, never one long sideways strip. These cases render the real settings page and
 * drive its own buttons; the wheel shares turnPage but needs a real DOM node, so render smoke covers it. */
import test from "node:test";
import assert from "node:assert/strict";

import { readFile, readdir } from "node:fs/promises";

import { renderSettings, collect, textOf, byClass, page } from "./support/settings-harness.mjs";

const ABSENT = { phase: "absent", installed: false, version: "3.2.0", bytes: 0, received: 0, total: 0, error: "" };
const INSTALLED = { phase: "installed", installed: true, version: "3.2.0", bytes: 1132796, received: 1132796, total: 1132796, error: "" };
const WALLPAPER = { enabled: true, blur: 0, frost: 60, dim: 10, mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "" };

/** A library in the exact shape GET /wallpaper/engine answers with. */
function libraryOf(count) {
  return {
    available: true,
    activeId: "we-1",
    items: Array.from({ length: count }, (_, index) => {
      const kind = index % 5 === 2 ? "video" : index % 7 === 3 ? "web" : "scene";
      return {
        id: `we-${index + 1}`,
        title: `壁纸 ${index + 1}`,
        type: kind === "video" ? "video" : "image",
        kind,
        source: "workshop",
        poster: `/session-navigator/api/wallpaper/engine/thumb?id=we-${index + 1}&v=1`,
        media: `/session-navigator/api/wallpaper/engine/media?id=we-${index + 1}&v=1`,
      };
    }),
  };
}

const cards = (tree) => collect(tree, byClass("se-we-card"));
const names = (tree) => cards(tree).map((card) => card.props.title);
const badges = (tree) =>
  cards(tree).map((card) => {
    const found = collect(card, byClass("se-we-badge"));
    return found.length === 1 ? textOf(found[0]) : `badges=${found.length}`;
  });
const pager = (tree) => collect(tree, byClass("se-we-page"));
const counter = (tree) => textOf(collect(tree, byClass("se-we-count"))[0]);
const panelCss = () => readFile(new URL("../assets/panel.css", import.meta.url), "utf8");
const groupOf = (tree) => {
  const group = collect(tree, byClass("se-set-grp")).find((node) => textOf(node).includes("setGroupWallpaper"));
  assert.ok(group, "the wallpaper group is on the page");
  return group;
};
const masterSwitch = (tree) => collect(groupOf(tree), byClass("se-set-switch")).find((node) => node.props.title === "setWallpaperEngineTitle");
const runtimeBox = (tree) => collect(groupOf(tree), byClass("se-rt"))[0];
const runtimeButtons = (tree) => collect(runtimeBox(tree), (node) => node.type === "button");
const switches = (tree) => collect(groupOf(tree), byClass("se-set-switch"));
const switchNamed = (tree, title) => switches(tree).find((node) => node.props.title === title);
const buttonTitled = (tree, title) => collect(groupOf(tree), (node) => node.type === "button" && node.props.title === title)[0];
const customButtons = (tree) => collect(collect(groupOf(tree), byClass("se-set-choices"))[0], (node) => node.type === "button");

const waitFor = async (predicate, ms = 1200) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error("the page did not finish its manual action in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test("the picker lays out four columns and turns pages down and back up", async () => {
  const css = await panelCss();
  const grid = css.match(/\.se-we-grid\{[^}]*\}/)?.[0] ?? "";
  assert.match(grid, /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/, "four equal poster columns");
  assert.match(grid, /gap:8px/, "the gaps match the old strip spacing");
  const strip = css.match(/\.se-we-strip\{[^}]*\}/)?.[0] ?? "";
  assert.doesNotMatch(strip, /overflow-x:auto/, "no sideways scrolling strip survives");

  const { tree, driver, api, t } = await renderSettings({ wallpaper: WALLPAPER, engineLibrary: libraryOf(68), runtime: INSTALLED });
  assert.deepEqual(names(tree), Array.from({ length: 12 }, (_, index) => `壁纸 ${index + 1}`), "only the first 12 posters are drawn");
  assert.equal(counter(tree), "1 / 6", "68 wallpapers make six pages");
  let [previous, next] = pager(tree);
  assert.equal(pager(tree).length, 2, "up and down page buttons");
  assert.equal(previous.props.disabled, true, "nothing above the first page");
  assert.equal(next.props.disabled, false);
  assert.equal(previous.props["aria-label"], "setWallpaperPrevPage");
  assert.equal(next.props["aria-label"], "setWallpaperNextPage");
  assert.equal(previous.props.title, "setWallpaperPrevPage");
  assert.equal(next.props.title, "setWallpaperNextPage");

  next.props.onClick();
  let current = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(names(current), Array.from({ length: 12 }, (_, index) => `壁纸 ${index + 13}`), "down shows the next twelve");
  assert.equal(counter(current), "2 / 6");
  [previous, next] = pager(current);
  assert.equal(previous.props.disabled, false);
  assert.equal(next.props.disabled, false);

  for (let pageNo = 3; pageNo <= 6; pageNo += 1) {
    pager(current)[1].props.onClick();
    current = await driver.settle(() => page(driver, api, t));
    assert.equal(counter(current), `${pageNo} / 6`);
  }
  assert.deepEqual(names(current), Array.from({ length: 8 }, (_, index) => `壁纸 ${index + 61}`), "the last page holds the remaining eight posters");
  [previous, next] = pager(current);
  assert.equal(previous.props.disabled, false, "there is still a page above the last one");
  assert.equal(next.props.disabled, true, "and nothing below it");

  previous.props.onClick();
  current = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(names(current), Array.from({ length: 12 }, (_, index) => `壁纸 ${index + 49}`), "up returns to the previous twelve");
  assert.equal(counter(current), "5 / 6");
});

test("a library that fits one page keeps the posters and hides the pager", async () => {
  const { tree } = await renderSettings({ wallpaper: WALLPAPER, engineLibrary: libraryOf(12), runtime: INSTALLED });
  assert.equal(cards(tree).length, 12, "a full page of twelve is shown");
  assert.equal(pager(tree).length, 0, "no arrows when there is nowhere to turn");
  assert.equal(collect(tree, byClass("se-we-count")).length, 0);
});

test("every poster names its project type as web, video or scene, with no per-card live switch", async () => {
  const zh = JSON.parse(await readFile(new URL("../assets/i18n/zh.json", import.meta.url), "utf8"));
  assert.deepEqual(
    [zh.settings.setWallpaperTypeWeb, zh.settings.setWallpaperTypeVideo, zh.settings.setWallpaperTypeScene],
    ["网页", "视频", "场景"],
    "the Chinese labels the picker shows",
  );
  const { tree } = await renderSettings({ wallpaper: WALLPAPER, engineLibrary: libraryOf(16), runtime: INSTALLED });
  const expected = Array.from({ length: 12 }, (_, index) =>
    index % 5 === 2 ? "setWallpaperTypeVideo" : index % 7 === 3 ? "setWallpaperTypeWeb" : "setWallpaperTypeScene",
  );
  assert.deepEqual(badges(tree), expected, "scene, video and web each get their own visible label, not a play glyph");
  assert.deepEqual(badges(tree).slice(0, 5), [
    "setWallpaperTypeScene",
    "setWallpaperTypeScene",
    "setWallpaperTypeVideo",
    "setWallpaperTypeWeb",
    "setWallpaperTypeScene",
  ]);
  const css = await panelCss();
  assert.match(css.match(/\.se-we-badge\{[^}]*\}/)?.[0] ?? "", /padding:2px 6px;[^}]*border-radius:999px/, "a text pill wide enough for translated labels");
  assert.doesNotMatch(css.match(/\.se-we-badge\{[^}]*\}/)?.[0] ?? "", /width:18px/, "the old fixed-size play badge is gone");
  assert.equal(collect(tree, byClass("se-we-live")).length, 0, "no per-wallpaper live strip is rendered");
  assert.equal(collect(tree, byClass("se-we-switch")).length, 0, "cards carry no live switches, including web and scene cards");
  assert.doesNotMatch(css, /\.se-we-(?:live|switch)\b/, "the per-card live switch styles are gone with the controls");
});

test("opening the page never downloads WebWallGL, and with the runtime absent an already-on master switch is gray and hides the gallery", async () => {
  const { tree, calls } = await renderSettings({
    wallpaper: { ...WALLPAPER, engineEnabled: true, engineId: "we-1" },
    engineLibrary: libraryOf(16),
    runtime: ABSENT,
  });
  assert.equal(calls.filter((call) => call.method === "POST").length, 0, "merely rendering the settings page downloads nothing");
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 0, "and uninstalls nothing");
  assert.ok(calls.some((call) => call.method === "GET" && call.url.includes("/wallpaper/runtime")), "the page only reads the small status");
  const master = masterSwitch(tree);
  assert.ok(master, "the gallery group has one master switch");
  assert.equal(master.props["aria-pressed"], true, "the saved preference is still visible");
  assert.equal(master.props.className, "se-set-switch on");
  assert.equal(master.props.disabled, true, "but it cannot be operated until the runtime is installed");
  assert.equal(cards(tree).length, 0, "the list is not drawn while the runtime is absent");
  assert.equal(collect(tree, byClass("se-we-body")).length, 0);
  assert.equal(pager(tree).length, 0);
  assert.ok(textOf(groupOf(tree)).includes("setWallpaperEngineNeedsRuntime"), "the row explains that the runtime must be downloaded first");
  assert.equal(textOf(runtimeBox(tree)).includes("setWallpaperRuntimeDownload"), true, "an absent runtime offers Download, not a toggle");
  assert.equal(textOf(runtimeBox(tree)).includes("setWallpaperRuntimeAbsent"), true);
  const css = await panelCss();
  assert.match(css.match(/\.se-set-switch:disabled\{[^}]*\}/)?.[0] ?? "", /opacity:\.4;cursor:default/, "a disabled master switch is visibly gray and non-interactive");
});

test("with the runtime installed the master switch still defaults off and hides the gallery until the user turns it on", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, engineEnabled: false, engineId: "we-1" },
    engineLibrary: libraryOf(16),
    runtime: INSTALLED,
  });
  let master = masterSwitch(tree);
  assert.equal(master.props["aria-pressed"], false, "off out of the box");
  assert.equal(master.props.className, "se-set-switch", "not checked");
  assert.equal(master.props.disabled, false, "ready runtime and library make the switch operable");
  assert.equal(cards(tree).length, 0, "the gallery stays hidden while the master switch is off");
  assert.ok(textOf(groupOf(tree)).includes("setWallpaperEngineOff"), "the row says the source is off");
  assert.equal(calls.filter((call) => call.method === "PUT").length, 0, "rendering writes no setting");

  master.props.onClick();
  await waitFor(() => calls.some((call) => call.method === "PUT" && call.url.endsWith("/settings")));
  let after = await driver.settle(() => page(driver, api, t));
  let puts = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.equal(puts.length, 1);
  assert.deepEqual(puts[0].body, { wallpaper: { engineEnabled: true } }, "the single master switch is the only preference written");
  master = masterSwitch(after);
  assert.equal(master.props["aria-pressed"], true);
  assert.equal(master.props.className, "se-set-switch on");
  assert.equal(master.props.disabled, false);
  assert.equal(cards(after).length, 12, "turning the master switch on reveals the first page of the gallery");
  assert.equal(calls.filter((call) => call.method === "POST").length, 0, "turning it on never downloads WebWallGL");

  master.props.onClick();
  await waitFor(() => calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings")).length === 2);
  after = await driver.settle(() => page(driver, api, t));
  puts = calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.deepEqual(puts[1].body, { wallpaper: { engineEnabled: false } });
  assert.equal(masterSwitch(after).props["aria-pressed"], false);
  assert.equal(cards(after).length, 0, "turning the master switch off hides the gallery again");
});

test("the runtime being ready is not enough: a missing or empty Wallpaper Engine library also grays the master switch and hides the list", async () => {
  for (const [library, note] of [
    [{ available: false, items: [], activeId: "" }, "setWallpaperEngineMissing"],
    [{ available: true, items: [], activeId: "" }, "setWallpaperEngineEmpty"],
  ]) {
    const { tree } = await renderSettings({ wallpaper: { ...WALLPAPER, engineEnabled: true }, engineLibrary: library, runtime: INSTALLED });
    const master = masterSwitch(tree);
    assert.equal(master.props["aria-pressed"], true, "a stored-on preference remains shown");
    assert.equal(master.props.className, "se-set-switch on");
    assert.equal(master.props.disabled, true, "but cannot be operated without a usable library");
    assert.equal(cards(tree).length, 0, "nothing to draw for " + note);
    assert.ok(textOf(groupOf(tree)).includes(note), "the row explains the library state: " + note);
  }
});

test("pressing Download installs the runtime exactly once, saves no setting, and unlocks the master switch without turning it on", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, engineEnabled: false },
    engineLibrary: libraryOf(16),
    runtime: ABSENT,
    runtimeInstall: INSTALLED,
  });
  assert.equal(masterSwitch(tree).props.disabled, true, "the master switch starts locked");
  const button = runtimeButtons(tree)[0];
  assert.ok(button, "the runtime row has a Download button");
  assert.equal(textOf(button), "setWallpaperRuntimeDownload");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await waitFor(() => calls.some((call) => call.method === "POST" && call.url.endsWith("/wallpaper/runtime/install")));
  await new Promise((resolve) => setTimeout(resolve, 260));
  const after = await driver.settle(() => page(driver, api, t));
  const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/wallpaper/runtime/install"));
  assert.equal(posts.length, 1, "one click starts one download");
  assert.equal(calls.filter((call) => call.method === "PUT").length, 0, "the download writes no setting and never turns the preference on");
  assert.match(textOf(runtimeBox(after)), /setWallpaperRuntimeInstalled/);
  const [download, uninstall] = runtimeButtons(after);
  assert.equal(textOf(download), "setWallpaperRuntimeInstalledShort");
  assert.equal(download.props.disabled, true, "an installed runtime has nothing left to download");
  assert.equal(textOf(uninstall), "setWallpaperRuntimeUninstall");
  assert.equal(uninstall.props.disabled, false, "and can be removed by hand");
  const master = masterSwitch(after);
  assert.equal(master.props.disabled, false, "the master switch becomes operable");
  assert.equal(master.props["aria-pressed"], false, "but installing the runtime does not opt the user in");
  assert.equal(cards(after).length, 0, "so the gallery is still hidden until the master switch is turned on by hand");
});

test("a failed manual download reports why, leaves the runtime absent and keeps the master switch gray with no gallery", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, engineEnabled: true },
    engineLibrary: libraryOf(16),
    runtime: ABSENT,
    runtimeInstall: { ok: false, error: "WebWallGL download failed: HTTP 503" },
  });
  const button = runtimeButtons(tree)[0];
  button.props.onClick();
  await waitFor(() => calls.some((call) => call.method === "POST" && call.url.endsWith("/wallpaper/runtime/install")));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await driver.settle(() => page(driver, api, t));
  assert.equal(calls.filter((call) => call.method === "PUT").length, 0, "a failed download never writes any preference");
  assert.match(textOf(after), /HTTP 503/, "the page tells the user why the manual download did not happen");
  assert.match(textOf(runtimeBox(after)), /setWallpaperRuntimeFailed/);
  assert.equal(textOf(after).split("WebWallGL download failed: HTTP 503").length - 1, 1, "the failure reason is shown once, in the runtime row");
  const retry = runtimeButtons(after)[0];
  assert.equal(textOf(retry), "setWallpaperRuntimeRetry");
  assert.equal(retry.props.disabled, false, "a failed download can be retried by hand");
  assert.equal(runtimeButtons(after).length, 1, "nothing is installed, so there is nothing to uninstall");
  const master = masterSwitch(after);
  assert.equal(master.props.disabled, true, "the stored-on master switch stays gray after a failure");
  assert.equal(master.props["aria-pressed"], true);
  assert.equal(master.props.className, "se-set-switch on");
  assert.equal(cards(after).length, 0);
});

test("Uninstall is manual only: one click deletes the runtime, saves nothing, grays the still-on master switch and hides the gallery", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, engineEnabled: true, engineId: "we-1" },
    engineLibrary: libraryOf(16),
    runtime: INSTALLED,
  });
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 0, "opening the page removes nothing");
  assert.equal(cards(tree).length, 12, "with runtime and master switch on the gallery is visible");
  let [, uninstall] = runtimeButtons(tree);
  assert.ok(uninstall, "an installed runtime has an Uninstall control");
  assert.equal(textOf(uninstall), "setWallpaperRuntimeUninstall");
  assert.equal(uninstall.props.disabled, false);
  uninstall.props.onClick();
  await waitFor(() => calls.some((call) => call.method === "DELETE" && call.url.endsWith("/wallpaper/runtime")));
  const after = await driver.settle(() => page(driver, api, t));
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 1);
  assert.equal(calls.filter((call) => call.method === "POST").length, 0, "uninstalling never starts another download");
  assert.equal(calls.filter((call) => call.method === "PUT").length, 0, "and never rewrites the stored master-switch preference");
  assert.match(textOf(runtimeBox(after)), /setWallpaperRuntimeAbsent/);
  const buttons = runtimeButtons(after);
  assert.equal(buttons.length, 1, "only Download remains");
  assert.equal(textOf(buttons[0]), "setWallpaperRuntimeDownload");
  assert.equal(buttons[0].props.disabled, false, "the runtime can be downloaded again by hand later");
  const master = masterSwitch(after);
  assert.equal(master.props.disabled, true, "the still-on master switch becomes non-interactive");
  assert.equal(master.props["aria-pressed"], true, "its stored preference is visible but gray");
  assert.equal(master.props.className, "se-set-switch on");
  assert.equal(cards(after).length, 0, "and the engine gallery disappears at once");
  assert.ok(textOf(groupOf(after)).includes("setWallpaperEngineNeedsRuntime"));
});

/** The wallpaper switch owns everything under it: its own choices and the runtime stay on screen but inert, and the gallery is not mounted. */
test("turning the wallpaper switch off grays every wallpaper option, keeps the saved values, and closes the gallery until it is turned back on", async () => {
  const file = { file: "wallpaper.mp4", name: "夜色.mp4", bytes: 2048, type: "video/mp4", modified: 1 };
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, enabled: true, startupEnhance: true, engineEnabled: true, engineId: "we-1", fps: 30 },
    engineLibrary: libraryOf(16),
    runtime: INSTALLED,
    wallpaperFile: file,
  });
  const puts = () => calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.equal(switchNamed(tree, "setWallpaperOn").props["aria-pressed"], true);
  assert.deepEqual(collect(groupOf(tree), byClass("se-set-range")).map((node) => node.props.value), [0, 60, 10, 30]);
  assert.equal(cards(tree).length, 12, "the gallery starts open with runtime, library and the engine switch ready");
  assert.equal(customButtons(tree).length, 2, "an uploaded file offers Replace and Clear");
  assert.equal(customButtons(tree)[1].props.disabled, false);
  assert.equal(runtimeButtons(tree)[1].props.disabled, false, "Uninstall starts enabled");
  assert.equal(buttonTitled(tree, "setWallpaperRefresh").props.disabled, false, "Refresh starts enabled");
  assert.equal(switchNamed(tree, "setWallpaperEngineTitle").props.disabled, false);
  assert.equal(buttonTitled(tree, "setWallpaperFollow").props.disabled, false);
  assert.equal(collect(tree, byClass("se-we-body")).length, 1);
  assert.equal(collect(tree, byClass("se-we-grid")).length, 1);
  assert.equal(pager(tree).length, 2);

  switchNamed(tree, "setWallpaperOn").props.onClick();
  await waitFor(() => puts().length === 1);
  let after = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(puts().map((call) => call.body), [{ wallpaper: { enabled: false } }], "only the wallpaper switch is written; the preferences below it are preserved");
  assert.equal(switchNamed(after, "setWallpaperOn").props["aria-pressed"], false);
  assert.equal(switchNamed(after, "setWallpaperOn").props.disabled, false, "the wallpaper switch itself stays operable");
  assert.equal(switchNamed(after, "setWindowGpu").props.disabled, false, "the GPU switch belongs to the window and is unaffected");
  assert.equal(switchNamed(after, "setWallpaperStartupEnhance").props.disabled, true, "startup enhancement is grayed");
  assert.equal(switchNamed(after, "setWallpaperStartupEnhance").props["aria-pressed"], true, "while still showing its saved on state");
  assert.equal(buttonTitled(after, "setWallpaperRefresh").props.disabled, true, "library refresh is grayed");
  const runtime = runtimeButtons(after);
  assert.equal(runtime.length, 2, "both runtime actions remain visible");
  assert.ok(runtime.every((button) => button.props.disabled === true), "Download and Uninstall are grayed");
  assert.equal(switchNamed(after, "setWallpaperEngineTitle").props.disabled, true, "the engine wallpaper switch is grayed");
  assert.equal(switchNamed(after, "setWallpaperEngineTitle").props["aria-pressed"], true, "and still shows the saved preference");
  const group = groupOf(after);
  assert.equal(buttonTitled(after, "setWallpaperFollow"), undefined, "Follow is inside the closed gallery");
  assert.equal(cards(after).length, 0, "no wallpaper posters are drawn");
  assert.equal(collect(after, byClass("se-we-body")).length, 0, "the gallery body is not mounted");
  assert.equal(collect(after, byClass("se-we-grid")).length, 0);
  assert.equal(pager(after).length, 0);
  assert.equal(collect(after, byClass("se-we-count")).length, 0);
  assert.deepEqual(collect(group, byClass("se-set-range")).map((node) => [node.props.value, node.props.disabled]), [[0, true], [60, true], [10, true], [30, true]], "all four sliders keep their saved readings and are grayed");
  assert.ok(collect(group, byClass("se-set-num")).every((node) => node.props.disabled === true), "the number fields are grayed too");
  assert.ok(collect(group, byClass("se-set-revert")).every((node) => node.props.disabled === true), "and no revert can be pressed");
  const choices = customButtons(after);
  assert.deepEqual(choices.map(textOf), ["setWallpaperReplace", "setWallpaperClear"], "custom wallpaper actions stay visible");
  assert.ok(choices.every((button) => button.props.disabled === true), "both Replace and Clear are grayed");
  assert.ok(textOf(group).includes(file.name), "the applied custom file is still listed though the wallpaper is off");
  assert.ok(textOf(runtimeBox(after)).includes("setWallpaperRuntimeInstalled"), "runtime status remains readable");
  const css = await panelCss();
  for (const selector of ["se-set-chip", "se-set-switch", "se-set-range", "se-set-num", "se-set-revert"]) {
    assert.match(css, new RegExp("\\." + selector + ":disabled\\{[^}]*opacity:"), selector + ":disabled visibly grays every native control");
  }
  assert.equal(puts().length, 1, "rendering the disabled controls writes nothing");

  switchNamed(after, "setWallpaperOn").props.onClick();
  await waitFor(() => puts().length === 2);
  after = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(puts()[1].body, { wallpaper: { enabled: true } }, "turning it back on only writes the wallpaper switch");
  assert.equal(switchNamed(after, "setWallpaperOn").props["aria-pressed"], true);
  assert.equal(switchNamed(after, "setWallpaperOn").props.disabled, false);
  assert.equal(switchNamed(after, "setWallpaperStartupEnhance").props.disabled, false, "startup enhancement is operable again");
  assert.equal(switchNamed(after, "setWallpaperStartupEnhance").props["aria-pressed"], true, "with the same saved value");
  assert.equal(switchNamed(after, "setWallpaperEngineTitle").props.disabled, false, "the engine switch is unlocked again");
  assert.equal(switchNamed(after, "setWallpaperEngineTitle").props["aria-pressed"], true);
  assert.equal(buttonTitled(after, "setWallpaperRefresh").props.disabled, false);
  assert.equal(runtimeButtons(after)[1].props.disabled, false, "Uninstall is operable again");
  const restored = customButtons(after);
  assert.deepEqual(restored.map(textOf), ["setWallpaperReplace", "setWallpaperClear"]);
  assert.ok(restored.every((button) => button.props.disabled === false), "custom wallpaper actions are operable again");
  assert.equal(cards(after).length, 12, "the gallery comes back with its saved page of posters");
  assert.equal(collect(after, byClass("se-we-body")).length, 1);
  assert.equal(collect(after, byClass("se-we-grid")).length, 1);
  assert.equal(pager(after).length, 2);
  assert.equal(counter(after), "1 / 2");
  assert.equal(buttonTitled(after, "setWallpaperFollow").props.disabled, false, "Follow is mounted and operable again");
  assert.deepEqual(collect(groupOf(after), byClass("se-set-range")).map((node) => [node.props.value, node.props.disabled]), [[0, false], [60, false], [10, false], [30, false]], "all four sliders keep and can edit their saved readings");
  assert.ok(collect(groupOf(after), byClass("se-set-num")).every((node) => node.props.disabled === false));
  assert.deepEqual(collect(groupOf(after), byClass("se-set-revert")).map((node) => node.props.disabled), [true, false, false, false], "only the already-default blur stays without anything to revert; the others are operable");
});

test("with the wallpaper switch off from the start, the runtime download is grayed until the user turns wallpapers back on", async () => {
  const { tree, calls, driver, api, t } = await renderSettings({
    wallpaper: { ...WALLPAPER, enabled: false, startupEnhance: true, engineEnabled: true, engineId: "we-1", fps: 30 },
    engineLibrary: libraryOf(16),
    runtime: ABSENT,
    wallpaperFile: { file: "wallpaper.mp4", name: "夜色.mp4", bytes: 2048, type: "video/mp4", modified: 1 },
  });
  const puts = () => calls.filter((call) => call.method === "PUT" && call.url.endsWith("/settings"));
  assert.equal(switchNamed(tree, "setWallpaperOn").props["aria-pressed"], false);
  assert.equal(switchNamed(tree, "setWindowGpu").props.disabled, false);
  assert.equal(collect(groupOf(tree), byClass("se-set-range")).every((node) => node.props.disabled === true), true);
  assert.equal(switchNamed(tree, "setWallpaperStartupEnhance").props.disabled, true);
  assert.equal(switchNamed(tree, "setWallpaperEngineTitle").props.disabled, true);
  assert.equal(buttonTitled(tree, "setWallpaperRefresh").props.disabled, true);
  assert.ok(customButtons(tree).every((button) => button.props.disabled === true));
  const download = runtimeButtons(tree)[0];
  assert.ok(download && textOf(download) === "setWallpaperRuntimeDownload");
  assert.equal(download.props.disabled, true, "an absent runtime would normally offer Download, but the wallpaper switch is off");
  assert.equal(cards(tree).length, 0);
  assert.equal(collect(tree, byClass("se-we-body")).length, 0, "saved engine choices never open the gallery while wallpapers are off");
  assert.equal(puts().length, 0, "a page opened with wallpapers off writes nothing");

  switchNamed(tree, "setWallpaperOn").props.onClick();
  await waitFor(() => puts().length === 1);
  const after = await driver.settle(() => page(driver, api, t));
  assert.deepEqual(puts()[0].body, { wallpaper: { enabled: true } });
  assert.equal(runtimeButtons(after)[0].props.disabled, false, "turning wallpapers on makes Download operable again");
  assert.equal(switchNamed(after, "setWallpaperStartupEnhance").props.disabled, false);
  assert.equal(customButtons(after).every((button) => button.props.disabled === false), true);
  assert.equal(buttonTitled(after, "setWallpaperRefresh").props.disabled, false);
  assert.equal(switchNamed(after, "setWallpaperEngineTitle").props.disabled, true, "the engine switch stays grayed on its own runtime requirement until WebWallGL is installed");
  assert.equal(cards(after).length, 0);
});

test("every locale translates the master-switch, runtime and uninstall labels", async () => {
  const dir = new URL("../assets/i18n/", import.meta.url);
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  assert.equal(names.length, 10);
  const required = [
    "setWallpaperRuntime",
    "setWallpaperRuntimeHint",
    "setWallpaperRuntimeDownload",
    "setWallpaperRuntimeRetry",
    "setWallpaperRuntimeDownloading",
    "setWallpaperRuntimeInstalled",
    "setWallpaperRuntimeInstalledShort",
    "setWallpaperRuntimeUninstall",
    "setWallpaperRuntimeAbsent",
    "setWallpaperRuntimeFailed",
    "setWallpaperRuntimeUnavailable",
    "setWallpaperEngineTitle",
    "setWallpaperEngineHint",
    "setWallpaperEngineNeedsRuntime",
    "setWallpaperEngineOff",
  ];
  for (const name of names) {
    const settings = JSON.parse(await readFile(new URL(name, dir), "utf8")).settings;
    for (const key of required) {
      assert.equal(typeof settings[key], "string", name + " has " + key);
      assert.ok(settings[key].length > 0, name + " translates " + key);
    }
    for (const removed of ["setWallpaperSync", "setWallpaperSyncHint", "setWallpaperSyncDownloading", "setWallpaperSyncInstalled", "setWallpaperSyncMissing", "setWallpaperSyncFailed", "setWallpaperLive", "setWallpaperLiveLocked"]) {
      assert.equal(removed in settings, false, name + " drops obsolete key " + removed);
    }
  }
});
