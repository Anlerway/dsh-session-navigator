/**
 * The wallpaper the detached window draws from this plugin alone: a page asset booted against the miniature DOM here.
 * Pinned: the stamped media URL, video frame pacing, blur / frost / dim, and every way a selection can disappear;
 * no other plugin is read, called, or mirrored.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createDom } from "./support/dom.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SCRIPT = readFileSync(join(ROOT, "assets", "detached", "wallpaper.js"), "utf8");

const API = "/session-navigator/api";
const SETTINGS_URL = API + "/settings";
const WALLPAPER_URL = API + "/wallpaper";
const MEDIA_URL = API + "/wallpaper/media";

/** A picture the host uploaded: `GET /wallpaper` describes it with the file's version. */
const PICTURE = { file: "wallpaper.png", name: "海边.png", bytes: 1024, type: "image/png", modified: 1730000000000 };
/** A clip the host uploaded to the same slot. */
const CLIP = { file: "wallpaper.mp4", name: "海边.mp4", bytes: 2048, type: "video/mp4", modified: 1730000001000 };
/** One Wallpaper Engine library entry, already resolved by the host to this plugin's own media route. */
const ENGINE_PICTURE = { id: "we-1", title: "星河", type: "image", kind: "scene", media: API + "/wallpaper/engine/media?id=we-1&v=1730000002000" };
/** The same entry with its live renderer available behind the still preview. */
const ENGINE_LIVE = { ...ENGINE_PICTURE, live: API + "/wallpaper/live/we-1/ui/index.html?id=we-1&kind=scene" };
/** A different live entry used to prove that a failed renderer only blocks itself, not the next wallpaper. */
const ENGINE_NEXT = {
  ...ENGINE_PICTURE,
  id: "we-2",
  title: "晨雾",
  media: API + "/wallpaper/engine/media?id=we-2&v=1730000003000",
  live: API + "/wallpaper/live/we-2/ui/index.html?id=we-2&kind=scene",
};
const ORIGIN = "http://127.0.0.1";
const LIVE_MESSAGE = "se-wallpaper-live";
const ENGINE_OWN = own({ mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "" });

/** The media URL the window should stamp for a file: modified plus bytes, so a same-name replacement reloads. */
const stamped = (file) => MEDIA_URL + "?v=" + encodeURIComponent(file.modified + "-" + file.bytes);

/** This plugin's own document, defaulting to a sharp picture under the usual panel with a file selected. */
function own(overrides = {}) {
  return {
    wallpaper: { enabled: true, blur: 0, frost: 88, dim: 0, custom: "wallpaper.png", customName: "海边.png", mode: "custom", ...overrides },
  };
}

/**
 * Run the asset once against fake host answers. Every poll reads `/settings` first and only asks `/wallpaper`
 * when this plugin's document names one. `later` gives the snapshots answered by later polls; `engine` is the
 * entry `/wallpaper` resolves for Wallpaper Engine mode.
 * @param {{ own?: object, file?: object|null, engine?: object|null, search?: string, later?: ({ own?: object, file?: object|null, engine?: object|null })[], settingsFail?: boolean, caches?: object, power?: (listener: (onBattery: boolean) => void) => void, canvas2d?: boolean }} options
 */
async function boot({ own: settings = own(), file = PICTURE, engine = null, search = "", later = [], settingsFail = false, caches, power = null, canvas2d = true } = {}) {
  const { document, window } = createDom();
  document.readyState = "complete";
  if (caches !== undefined) window.caches = caches;
  if (power) window.se = { power };
  if (!canvas2d) {
    const create = document.createElement.bind(document);
    document.createElement = (tag) => {
      const element = create(tag);
      if (element.tagName === "CANVAS") element.getContext = () => null;
      return element;
    };
  }
  const asked = [];
  const timers = [];
  const intervals = [];
  let settingsCalls = 0;
  let current = { settings, file, engine };
  const result = (value) => ({ ok: true, json: async () => ({ ok: true, result: value }) });
  const fetch = async (url) => {
    asked.push(String(url));
    if (String(url) === SETTINGS_URL) {
      if (settingsFail) return { ok: false, status: 503, json: async () => ({ ok: false, error: "unavailable" }) };
      if (settingsCalls > 0 && later[settingsCalls - 1]) {
        const next = later[settingsCalls - 1];
        current = {
          settings: next.own ?? current.settings,
          file: "file" in next ? next.file : current.file,
          engine: "engine" in next ? next.engine : current.engine,
        };
      }
      settingsCalls += 1;
      return result({ settings: current.settings, revision: settingsCalls });
    }
    if (String(url) === WALLPAPER_URL) {
      const mode = current.settings?.wallpaper?.mode === "engine" ? "engine" : "custom";
      return result({ file: current.file, mode, engine: current.engine });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const setInterval = (fn, ms) => {
    timers.push(fn);
    intervals.push(ms);
    return timers.length;
  };
  new Function("document", "window", "location", "fetch", "setInterval", SCRIPT)(
    document,
    window,
    { origin: ORIGIN, search },
    fetch,
    setInterval,
  );
  // Two turns for the promise chain of the first poll.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { document, window, asked, timers, intervals };
}

/** Run one more poll of the asset and let its promise chain settle. */
async function poll(timers) {
  await timers[0]();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Deliver a window message as the given frame's document; callers can override any field to spoof it. */
function sendToWindow(window, source, data, overrides = {}) {
  window.dispatchEvent({ type: "message", origin: ORIGIN, source, data, ...overrides });
}

test("the wallpaper script carries its own Wallpaper Engine path and no foreign-plugin sync code", () => {
  assert.match(SCRIPT, /function showEngine\b/, "the window draws the engine media the host resolved");
  assert.doesNotMatch(SCRIPT, /\/wallpaper\/follow|showFollowed|setWallpaperSync|backgroundBrightness|backgroundContrast|backgroundSaturate|wallpaperOpacity|brightness\(|contrast\(|saturate\(/i);
});

test("the route table only offers this plugin's own wallpaper and Wallpaper Engine service", async () => {
  const { ROUTES } = await import("../src/index.js");
  const keys = Object.keys(ROUTES).filter((key) => key.split(" ")[1].startsWith("/wallpaper"));
  assert.deepEqual(keys.sort(), [
    "DELETE /wallpaper/custom",
    "DELETE /wallpaper/runtime",
    "GET /wallpaper",
    "GET /wallpaper/engine",
    "GET /wallpaper/engine/media",
    "GET /wallpaper/engine/thumb",
    "GET /wallpaper/live/:id/*",
    "GET /wallpaper/live/:id/project.json",
    "GET /wallpaper/media",
    "GET /wallpaper/runtime",
    "POST /wallpaper/custom",
    "POST /wallpaper/runtime/install",
  ]);
});

test("an uploaded picture becomes a layer under the panel, read only from this plugin", async () => {
  const { document, asked } = await boot({ own: own({ frost: 88 }) });

  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL]);
  const layer = document.getElementById("se-wallpaper");
  assert.ok(layer, "the layer exists");
  assert.equal(document.body.childNodes[0], layer, "and it is the first thing in the body");
  assert.equal(layer.getAttribute("aria-hidden"), "true");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "image");

  const image = layer.querySelector("img");
  assert.ok(image, "the picture is an <img>");
  assert.equal(image.getAttribute("src"), stamped(PICTURE));
  assert.equal(image.getAttribute("alt"), "");
  assert.equal(image.className, "se-wallpaper-media");
  assert.equal(layer.style.filter, "none", "a sharp picture stays off the filter path");
  assert.equal(image.style.objectFit, "cover");
});

test("turning the wallpaper off makes a plain window even though a file is still stored", async () => {
  const { document, asked, timers } = await boot({ own: own({ enabled: false, blur: 30, dim: 40 }) });

  assert.deepEqual(asked, [SETTINGS_URL], "the file is never even described");
  assert.equal(document.getElementById("se-wallpaper"), null);
  assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "", "the panel keeps its own material");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "");
  assert.equal(timers.length, 1);
});

test("enabled with nothing selected leaves the window plain and asks for no file", async () => {
  for (const custom of ["", null, undefined, "   "].slice(0, 3)) {
    const { document, asked } = await boot({ own: own({ custom, customName: "" }), file: PICTURE });
    assert.deepEqual(asked, [SETTINGS_URL], "no selection means no media lookup");
    assert.equal(document.getElementById("se-wallpaper"), null, "nothing to draw for " + JSON.stringify(custom));
  }
});

test("engine mode draws the media the host resolved and follows a new current wallpaper on the next poll", async () => {
  const following = own({ mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "" });
  const next = { ...ENGINE_PICTURE, id: "we-2", title: "晨雾", media: API + "/wallpaper/engine/media?id=we-2&v=1730000003000" };
  const { document, asked, timers } = await boot({ own: following, file: null, engine: ENGINE_PICTURE, later: [{ engine: next }] });
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL]);
  let image = document.getElementById("se-wallpaper").querySelector("img");
  assert.ok(image, "an image entry paints a picture");
  assert.equal(image.getAttribute("src"), ENGINE_PICTURE.media, "the window draws the host-resolved media URL, not an uploaded file");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "image");

  await poll(timers);
  image = document.getElementById("se-wallpaper").querySelector("img");
  assert.ok(image, "the layer survives following a different wallpaper");
  assert.equal(image.getAttribute("src"), next.media, "Wallpaper Engine changed what it shows, so the window repaints");
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL, SETTINGS_URL, WALLPAPER_URL]);
});

test("engine mode with nothing resolved leaves the window plain", async () => {
  const { document, asked } = await boot({ own: own({ mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "" }), file: null, engine: null });
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL]);
  assert.equal(document.getElementById("se-wallpaper"), null);
  assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
});

test("engine mode with the master switch off draws nothing and asks for no wallpaper, even if the host offers one", async () => {
  for (const engineEnabled of [false, undefined, "yes"]) {
    const { document, asked, timers } = await boot({
      own: own({ mode: "engine", engineEnabled, engineId: "we-0123456789abcdef", custom: "", customName: "" }),
      file: null,
      engine: ENGINE_PICTURE,
    });
    assert.deepEqual(asked, [SETTINGS_URL], "the master switch is off, so no media lookup is made");
    assert.equal(document.getElementById("se-wallpaper"), null, "no engine wallpaper is painted: " + String(engineEnabled));
    assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
    assert.equal(timers.length, 1, "the window keeps polling settings, so turning the switch on takes effect");
  }
});

test("turning the engine master switch off on a later poll removes a wallpaper already on screen", async () => {
  const on = own({ mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "" });
  const off = own({ mode: "engine", engineEnabled: false, engineId: "", custom: "", customName: "" });
  const { document, asked, timers } = await boot({ own: on, file: null, engine: ENGINE_PICTURE, later: [{ own: off }] });
  assert.ok(document.getElementById("se-wallpaper").querySelector("img"), "on, the engine wallpaper is drawn");
  await poll(timers);
  assert.equal(document.getElementById("se-wallpaper"), null, "off, the layer is cleared");
  assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL, SETTINGS_URL], "once off, the host is not asked to resolve a wallpaper");
});

test("a selection whose file the host no longer has leaves no layer", async () => {
  const { document, asked } = await boot({ file: null });
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL]);
  assert.equal(document.getElementById("se-wallpaper"), null, "a missing file is a plain window, not a black rectangle");
  assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
});

test("a reported file without a usable name is treated as missing", async () => {
  const { document } = await boot({ file: { ...PICTURE, file: "" } });
  assert.equal(document.getElementById("se-wallpaper"), null);
});

test("a host failure during the first poll leaves the window plain", async () => {
  const { document } = await boot({ settingsFail: true });
  assert.equal(document.getElementById("se-wallpaper"), null);
});

test("a video loops muted in an offscreen source and paints through a canvas", async () => {
  const { document } = await boot({ file: CLIP });
  const layer = document.getElementById("se-wallpaper");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "video");
  assert.equal(layer.style.filter, "none");
  const video = layer.querySelector("video");
  assert.ok(video, "the clip is the source");
  assert.equal(video.className, "se-wallpaper-source", "the source itself is not painted");
  assert.equal(video.getAttribute("src"), stamped(CLIP));
  assert.equal(video.muted, true);
  assert.equal(video.loop, true);
  assert.equal(video.autoplay, true);
  assert.equal(video.playsInline, true);
  assert.equal(video.getAttribute("preload"), "auto");

  const canvas = layer.querySelector("canvas");
  assert.ok(canvas, "the painted element is a canvas");
  assert.equal(canvas.className, "se-wallpaper-media");
  assert.equal(canvas.style.objectFit, "cover");
  assert.equal(canvas.style.transform, undefined);
});

test("a video paints at the default 20 fps budget, not the clip's own cadence", async () => {
  const { document, timers, intervals } = await boot({ file: CLIP });
  const layer = document.getElementById("se-wallpaper");
  const canvas = layer.querySelector("canvas");
  const video = layer.querySelector("video");
  assert.ok(canvas && video, "the layer holds a source and a canvas");

  // A decoded frame reports its dimensions; the pump copies it at that size and
  // lets CSS object-fit do the crop.
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  assert.equal(canvas.width, 1920);
  assert.equal(canvas.height, 1080);

  const frame = intervals.findIndex((ms) => ms > 45 && ms < 55);
  assert.notEqual(frame, -1, "with no stored choice the pump asks for one frame every 50 ms");
  assert.equal(intervals[frame], 50, "20 frames a second is exactly a 50 ms period");

  const paints = canvas.draws;
  timers[frame]();
  assert.equal(canvas.draws, paints + 1, "one tick paints one frame, never a burst");
});

test("the video frame ceiling accepts whole choices from 5 through 60 fps, defaults to 20 and ignores unusable values", async () => {
  const cases = [[undefined, 20], [null, 20], ["45", 20], [NaN, 20], [Infinity, 20], [5, 5], [20, 20], [45, 45], [60, 60], [0, 5], [-7, 5], [4.9, 5], [61, 60], [999, 60], [12.6, 13], [30.4, 30]];
  for (const [stored, expected] of cases) {
    const { document, intervals } = await boot({ file: CLIP, own: own({ fps: stored }) });
    const video = document.getElementById("se-wallpaper").querySelector("video");
    video.readyState = 2;
    video.videoWidth = 1920;
    video.videoHeight = 1080;
    video.dispatchEvent({ type: "loadeddata" });
    const framePeriods = intervals.filter((ms) => ms !== 4000);
    assert.equal(framePeriods.length, 1, `a stored ceiling of ${String(stored)} starts one video frame timer`);
    assert.ok(
      Math.abs(framePeriods[0] - 1000 / expected) < 1e-9,
      `stored ${String(stored)} should paint at ${expected} fps (${1000 / expected} ms), got ${framePeriods[0]} ms`,
    );
  }
});

test("a new fps setting retunes a running video timer without replacing the video or canvas", async () => {
  const { document, timers, intervals } = await boot({
    file: CLIP,
    own: own({ fps: 10 }),
    later: [{ own: own({ fps: 40 }) }],
  });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  const canvas = layer.querySelector("canvas");
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  assert.deepEqual(intervals, [4000, 100], "the first timer uses the stored 10 fps");
  const paints = canvas.draws;

  await poll(timers);
  assert.equal(layer.querySelector("video"), video, "the playing clip is not recreated by the settings poll");
  assert.equal(layer.querySelector("canvas"), canvas, "nor is its painted surface");
  assert.equal(document.getElementById("se-wallpaper"), layer);
  assert.deepEqual(intervals, [4000, 100], "the old timer finishes its current period before it is replaced");
  assert.equal(canvas.draws, paints);

  timers[1]();
  assert.equal(canvas.draws, paints + 1, "that last old-period tick still paints once");
  assert.deepEqual(intervals, [4000, 100, 25], "the next tick reschedules at the new 40 fps budget");
  assert.equal(layer.querySelector("video"), video);
  assert.equal(layer.querySelector("canvas"), canvas);
  timers[2]();
  assert.equal(canvas.draws, paints + 2, "the new timer keeps painting");
  assert.deepEqual(intervals, [4000, 100, 25], "a period that already matches does not spawn another timer");
});

test("a native Wallpaper Engine video follows the same frame ceiling and retunes in place", async () => {
  const clip = { ...ENGINE_PICTURE, type: "video", media: API + "/wallpaper/engine/media?id=we-1&v=1730000004000" };
  const { document, timers, intervals } = await boot({
    own: ENGINE_OWN,
    file: null,
    engine: clip,
    later: [{ own: own({ mode: "engine", engineEnabled: true, engineId: "", custom: "", customName: "", fps: 60 }) }],
  });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  const canvas = layer.querySelector("canvas");
  assert.ok(video && canvas, "an engine video is painted by the window's own canvas pump");
  assert.equal(video.getAttribute("src"), clip.media);
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "video");
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  assert.equal(intervals[1], 50, "without a stored value the engine video starts at 20 fps");
  const paints = canvas.draws;

  await poll(timers);
  assert.equal(layer.querySelector("video"), video, "polling the new ceiling leaves the clip playing");
  assert.equal(layer.querySelector("canvas"), canvas);
  timers[1]();
  assert.equal(canvas.draws, paints + 1);
  assert.equal(intervals.length, 3);
  assert.ok(Math.abs(intervals[2] - 1000 / 60) < 1e-9, "the engine clip now paints at most 60 frames a second");
  timers[2]();
  assert.equal(canvas.draws, paints + 2, "the retuned engine clip keeps painting");
  assert.equal(intervals.length, 3);
});

test("decoder frame callbacks obey a changed fps ceiling without being recreated", async () => {
  const { document, timers, intervals } = await boot({
    file: CLIP,
    own: own({ fps: 10 }),
    later: [{ own: own({ fps: 20 }) }],
  });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  const canvas = layer.querySelector("canvas");
  const callbacks = [];
  video.requestVideoFrameCallback = (callback) => {
    callbacks.push(callback);
    return callbacks.length;
  };
  video.cancelVideoFrameCallback = () => {};
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  const paints = canvas.draws;
  const base = performance.now() + 1000;
  assert.equal(callbacks.length, 1, "a decoder callback is the scheduler, not a timer");
  callbacks.shift()(base);
  assert.equal(canvas.draws, paints + 1, "the first decoded frame paints");
  callbacks.shift()(base + 60);
  assert.equal(canvas.draws, paints + 1, "60 ms after a paint is inside the old 10 fps budget");

  await poll(timers);
  assert.equal(layer.querySelector("video"), video, "changing the ceiling does not restart the clip");
  assert.equal(layer.querySelector("canvas"), canvas);
  assert.deepEqual(intervals, [4000], "decoder callbacks still drive painting, with no timer introduced");
  callbacks.shift()(base + 80);
  assert.equal(canvas.draws, paints + 2, "at 20 fps, 80 ms after the last paint is now allowed through");
  callbacks.shift()(base + 110);
  assert.equal(canvas.draws, paints + 2, "30 ms after that paint is too soon");
  callbacks.shift()(base + 130);
  assert.equal(canvas.draws, paints + 3, "50 ms later the next budgeted frame paints");
});

test("a 4K clip is painted at the window's pixels, not the clip's", async () => {
  const { document } = await boot({ file: CLIP });
  const canvas = document.getElementById("se-wallpaper").querySelector("canvas");
  const video = document.getElementById("se-wallpaper").querySelector("video");
  const hadDpr = Object.prototype.hasOwnProperty.call(globalThis, "devicePixelRatio");
  const previousDpr = globalThis.devicePixelRatio;
  Object.defineProperty(globalThis, "devicePixelRatio", { value: 2, configurable: true });
  try {
    // A 4K clip in a 960×540 CSS box at 2× DPR is a 1920×1080 bitmap: the
    // window never copies pixels it cannot show.
    canvas.clientWidth = 960;
    canvas.clientHeight = 540;
    video.readyState = 2;
    video.videoWidth = 3840;
    video.videoHeight = 2160;
    video.dispatchEvent({ type: "loadeddata" });
    assert.equal(canvas.width, 1920);
    assert.equal(canvas.height, 1080);
  } finally {
    if (hadDpr) Object.defineProperty(globalThis, "devicePixelRatio", { value: previousDpr, configurable: true });
    else delete globalThis.devicePixelRatio;
  }
});

test("a clip with frame callbacks paints only when the decoder has a frame", async () => {
  const { document, intervals } = await boot({ file: CLIP });
  const canvas = document.getElementById("se-wallpaper").querySelector("canvas");
  const video = document.getElementById("se-wallpaper").querySelector("video");
  const callbacks = [];
  video.requestVideoFrameCallback = (callback) => {
    callbacks.push(callback);
    return callbacks.length;
  };
  video.cancelVideoFrameCallback = () => {};
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });

  assert.equal(callbacks.length, 1, "the decoder schedules the next callback, not a timer");
  assert.deepEqual(intervals, [4000], "no frame timer when the engine can say when a frame exists");

  const initial = canvas.draws;
  const base = performance.now() + 1000;
  callbacks.shift()(base);
  assert.equal(canvas.draws, initial + 1, "a new frame paints");
  assert.equal(callbacks.length, 1, "and asks for the next one");

  callbacks.shift()(base + 10);
  assert.equal(canvas.draws, initial + 1, "a second frame inside the budget is skipped");
  callbacks.shift()(base + 40);
  assert.equal(canvas.draws, initial + 1, "40 ms after the last paint is still inside the default 50 ms budget");
  callbacks.shift()(base + 50);
  assert.equal(canvas.draws, initial + 2, "the next budgeted frame paints");
});

test("the poll replaces the picture when the host reports a new file", async () => {
  const { document, timers } = await boot({ later: [{ file: CLIP }] });
  assert.ok(document.getElementById("se-wallpaper").querySelector("img"), "the first file is a picture");

  await poll(timers);

  const layer = document.getElementById("se-wallpaper");
  assert.equal(layer.querySelector("img"), null, "the picture is gone");
  assert.equal(layer.querySelector("video").getAttribute("src"), stamped(CLIP), "the clip took its place");
  assert.ok(layer.querySelector("canvas.se-wallpaper-media"), "and it is painted through the frame pump");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "video");
});

test("an untouched file keeps its element while changed sliders repaint in place", async () => {
  const { document, timers } = await boot({ later: [{ own: own({ blur: 25, frost: 35, dim: 40 }) }] });
  const layer = document.getElementById("se-wallpaper");
  const image = layer.querySelector("img");
  assert.equal(layer.style.filter, "none");

  await poll(timers);

  assert.equal(document.getElementById("se-wallpaper"), layer, "the same layer");
  assert.equal(layer.querySelector("img"), image, "the same decoded picture, not reloaded and restarted");
  assert.equal(image.getAttribute("src"), stamped(PICTURE));
  assert.equal(layer.style.filter, "blur(10px)", "25% of the 40 px the slider can spend");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "35%");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "0.4");
});

test("removing the selection on the next poll takes the layer and its glass away", async () => {
  const { document, asked, timers } = await boot({ file: CLIP, later: [{ own: own({ custom: "", customName: "" }) }] });
  const layer = document.getElementById("se-wallpaper");
  assert.ok(layer.querySelector("video"), "the clip was showing");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "88%");

  await poll(timers);

  assert.equal(document.getElementById("se-wallpaper"), null, "the layer left the document");
  assert.equal(document.documentElement.hasAttribute("data-se-wallpaper"), false);
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "");
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL, SETTINGS_URL], "the cleared selection asks for no media");
});

test("the enabled switch landing on a later poll clears a layer that was showing", async () => {
  const { document, asked, timers } = await boot({ later: [{ own: own({ enabled: false }) }] });
  assert.ok(document.getElementById("se-wallpaper"));
  await poll(timers);
  assert.equal(document.getElementById("se-wallpaper"), null);
  assert.deepEqual(asked, [SETTINGS_URL, WALLPAPER_URL, SETTINGS_URL], "one poll is settings + file; the disabled poll reads only settings");
});

test("模糊度 blurs the picture, and only the picture", async () => {
  const { document } = await boot({ own: own({ blur: 10, frost: 88, dim: 0 }) });
  assert.equal(document.getElementById("se-wallpaper").style.filter, "blur(4px)", "10% is 10% of the 40 px the slider can spend");
  assert.equal(
    document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"),
    "88%",
    "a soft picture leaves the glass where 磨砂度 put it",
  );
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "0");
});

test("磨砂度 is the panel's density: 0 is clear glass, 100 is the old panel", async () => {
  const clear = await boot({ own: own({ frost: 0 }) });
  assert.equal(clear.document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "0%", "0 is a percentage like any other: the glass is gone");
  assert.equal(clear.document.getElementById("se-wallpaper").style.filter, "none", "a sharp picture needs no filter layer");

  const frosted = await boot({ own: own({ blur: 100, frost: 100 }) });
  assert.equal(
    frosted.document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"),
    "100%",
    "100 is the panel a window without a picture always had",
  );
  assert.equal(frosted.document.getElementById("se-wallpaper").style.filter, "blur(40px)", "and 40 px of picture blur");

  const middle = await boot({ own: own({ frost: 35 }) });
  assert.equal(
    middle.document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"),
    "35%",
    "the number is the percentage, not a position on a curve",
  );
});

test("壁纸暗度 is a veil on the picture, and 0 is no veil", async () => {
  const veiled = await boot({ own: own({ dim: 40, frost: 88 }) });
  assert.equal(veiled.document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "0.4", "the percentage becomes the veil's opacity");
  assert.equal(veiled.document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "88%", "and it leaves the glass alone");

  const plain = await boot({ own: own({ dim: 0 }) });
  assert.equal(plain.document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "0");
});

test("the same three looks apply to a video clip", async () => {
  const { document } = await boot({ own: own({ blur: 50, frost: 20, dim: 30 }), file: CLIP });
  const layer = document.getElementById("se-wallpaper");
  assert.equal(layer.style.filter, "blur(20px)");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-alpha"), "20%");
  assert.equal(document.documentElement.style.getPropertyValue("--se-wallpaper-dim"), "0.3");
  assert.equal(layer.querySelector("canvas.se-wallpaper-media").style.objectFit, "cover");
});

test("the window's own bars let the picture through", () => {
  // The panel's tint is translucent, but the status line and the fixed toolbar
  // cluster paint a tint of their own on top of it. Anything near-opaque there
  // stacks into a black slab, which is what the window showed over a picture.
  const css = readFileSync(join(ROOT, "assets", "detached", "window.css"), "utf8");
  const scoped = css.match(/html\[data-se-wallpaper\][^{]*\{[^}]*\}/g) ?? [];
  // The alpha is whatever sits between the tint and ", transparent)", which for a
  // calc() is not a single token.
  const tints = scoped.flatMap((block) =>
    [...block.matchAll(/var\(--sm-tint\)([^;{}]*?), transparent\)/g)].map((match) => match[1].trim()),
  );
  assert.ok(tints.length > 0, "a bar over the picture is re-tinted, not merely inherited");
  for (const alpha of tints) {
    assert.match(
      alpha,
      /^calc\(var\(--se-wallpaper-alpha, \d+%\) \* \d+ \/ 100\)$/,
      `a bar painted at ${alpha} is a slab that ignores 模糊度`,
    );
  }

  // The panel itself reads its alpha from the variable the slider writes, so a
  // window with a picture cannot fall back to a fixed, solid 88%.
  const panel = css.match(/\.se-shell\[data-material="auto"\]\s*\{[^}]*\}/);
  assert.ok(panel, "the auto material still has a rule of its own");
  assert.match(panel[0], /--panel-alpha:\s*var\(--se-wallpaper-alpha,\s*\d+%\)/, "the panel's alpha follows 磨砂度 instead of being frozen");

  // The wallpaper dim needs a surface to be painted on: a veil between the
  // picture and the panel, driven by the variable the script writes.
  const veil = css.match(/#se-wallpaper::after\s*\{[^}]*\}/);
  assert.ok(veil, "the dim slider has a layer of its own");
  assert.match(veil[0], /opacity:\s*var\(--se-wallpaper-dim/, "and its opacity is that variable");
});

test("the detached window never touches browser Cache Storage; its live renderer keeps state in memory", async () => {
  const caches = new Proxy({}, {
    get(_target, property) {
      throw new Error("unexpected Cache Storage access: " + String(property));
    },
  });
  const { document } = await boot({ own: ENGINE_OWN, file: null, engine: ENGINE_LIVE, caches });
  assert.ok(document.getElementById("se-wallpaper").querySelector("iframe.se-wallpaper-live"), "starting a live wallpaper does not inspect or delete any browser cache");
});

test("a live scene warms at full size behind its still preview until the matching frame announces ready", async () => {
  const { document, window } = await boot({ own: ENGINE_OWN, file: null, engine: ENGINE_LIVE });
  const layer = document.getElementById("se-wallpaper");
  const poster = layer.querySelector("img");
  const frame = layer.querySelector("iframe");
  assert.ok(poster && frame);
  assert.equal(poster.getAttribute("src"), ENGINE_LIVE.media, "the host's still preview is underneath the renderer");
  assert.equal(frame.className, "se-wallpaper-media se-wallpaper-live");
  assert.equal(frame.getAttribute("src"), ENGINE_LIVE.live);
  assert.equal(frame.getAttribute("data-state"), "warming");
  assert.equal(frame.getAttribute("title"), "星河");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "scene");
  assert.deepEqual(layer.children, [poster, frame]);

  const token = { frame: "first", postMessage() {} };
  frame.contentWindow = token;
  const ready = { source: LIVE_MESSAGE, status: "ready", id: "we-1" };
  const signal = (status, overrides = {}) => sendToWindow(window, token, { ...ready, status }, overrides);
  const stillWarming = (why) => {
    assert.equal(document.getElementById("se-wallpaper"), layer, why);
    assert.equal(layer.querySelector("iframe"), frame, why);
    assert.equal(frame.getAttribute("data-state"), "warming", why);
  };

  signal("ready", { origin: "http://evil.example" });
  stillWarming("another origin cannot reveal the frame");
  sendToWindow(window, { frame: "foreign" }, ready);
  stillWarming("another window cannot reveal the frame");
  sendToWindow(window, token, { ...ready, source: "some-other-plugin" });
  stillWarming("another message protocol cannot reveal the frame");
  sendToWindow(window, token, { ...ready, id: "we-2" });
  stillWarming("an announcement for another wallpaper cannot reveal this one");
  sendToWindow(window, token, { ...ready, status: "other" });
  stillWarming("unknown announcements are ignored");
  signal("error", { origin: "http://evil.example" });
  stillWarming("a spoofed error cannot tear down the warming frame");

  signal("ready");
  assert.equal(frame.getAttribute("data-state"), "ready");
  assert.equal(layer.querySelector("iframe"), frame, "revealing keeps the same warm renderer, without reloading it");
  assert.equal(layer.querySelector("img"), poster, "the still preview stays underneath in case of a later failure");
  signal("ready");
  assert.equal(frame.getAttribute("data-state"), "ready");

  signal("error");
  assert.equal(layer.querySelector("iframe"), null, "a later renderer failure removes only the transparent frame");
  assert.equal(layer.querySelector("img"), poster);
  assert.equal(document.getElementById("se-wallpaper"), layer);
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "scene");
});

test("a failed live renderer is not respawned by the same poll, while a newly selected wallpaper gets a fresh warm frame", async () => {
  const { document, window, timers, asked } = await boot({
    own: ENGINE_OWN,
    file: null,
    engine: ENGINE_LIVE,
    later: [{ engine: ENGINE_LIVE }, { engine: ENGINE_NEXT }, { own: own({ mode: "engine", engineEnabled: false }) }],
  });
  const layer = document.getElementById("se-wallpaper");
  const poster = layer.querySelector("img");
  const first = layer.querySelector("iframe");
  const firstToken = { frame: "first", postMessage() {} };
  first.contentWindow = firstToken;
  sendToWindow(window, firstToken, { source: LIVE_MESSAGE, status: "error", id: "we-1" });
  assert.equal(layer.querySelector("iframe"), null);
  assert.equal(document.getElementById("se-wallpaper"), layer, "failure falls back to the still preview already on screen");
  assert.equal(layer.querySelector("img"), poster);

  const engineAsks = () => asked.filter((url) => url === WALLPAPER_URL).length;
  const beforePoll = engineAsks();
  await poll(timers);
  assert.equal(layer.querySelector("iframe"), null, "the next poll finds the unchanged selection and does not retry the failed renderer");
  assert.equal(layer.querySelector("img"), poster);
  assert.equal(engineAsks(), beforePoll + 1, "the host still answers the poll; there is no retry loop inside the renderer");

  await poll(timers);
  const second = layer.querySelector("iframe");
  assert.ok(second, "choosing another wallpaper is allowed to try its own renderer");
  assert.notEqual(second, first);
  assert.equal(second.getAttribute("src"), ENGINE_NEXT.live);
  assert.equal(second.getAttribute("data-state"), "warming");
  assert.equal(second.getAttribute("title"), "晨雾");
  assert.equal(layer.querySelector("img").getAttribute("src"), ENGINE_NEXT.media);

  sendToWindow(window, firstToken, { source: LIVE_MESSAGE, status: "ready", id: "we-2" });
  assert.equal(second.getAttribute("data-state"), "warming", "the removed renderer cannot reveal its replacement");
  const secondToken = { frame: "second", postMessage() {} };
  second.contentWindow = secondToken;
  sendToWindow(window, secondToken, { source: LIVE_MESSAGE, status: "ready", id: "we-1" });
  assert.equal(second.getAttribute("data-state"), "warming", "the new renderer cannot announce the old wallpaper");
  sendToWindow(window, secondToken, { source: LIVE_MESSAGE, status: "ready", id: "we-2" });
  assert.equal(second.getAttribute("data-state"), "ready");

  await poll(timers);
  assert.equal(document.getElementById("se-wallpaper"), null, "turning the engine off removes the warmed renderer and its preview");
  sendToWindow(window, secondToken, { source: LIVE_MESSAGE, status: "ready", id: "we-2" });
  assert.equal(document.getElementById("se-wallpaper"), null, "a late message cannot resurrect a cleared wallpaper");
});

test("the warming iframe is transparent but still occupies its full layout box", () => {
  const css = readFileSync(join(ROOT, "assets", "detached", "window.css"), "utf8");
  const base = css.match(/#se-wallpaper iframe\.se-wallpaper-live\s*\{[^}]*\}/);
  assert.ok(base);
  for (const side of ["position: absolute", "inset: 0", "background: transparent"]) assert.ok(base[0].includes(side), side);
  const warming = css.match(/#se-wallpaper iframe\.se-wallpaper-live\[data-state="warming"\]\s*\{[^}]*\}/);
  assert.ok(warming);
  assert.match(warming[0], /opacity:\s*0\s*;/);
});

test("?wallpaper=0 leaves the window plain", async () => {
  const { document, asked } = await boot({ search: "?wallpaper=0" });
  assert.deepEqual(asked, [], "nothing is even asked for");
  assert.equal(document.getElementById("se-wallpaper"), null);
});

test("a moving wallpaper pauses on battery, keeps its last frame, and resumes when power returns", async () => {
  let notify;
  const { document, timers, intervals } = await boot({ file: CLIP, power: (listener) => { notify = listener; } });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  const canvas = layer.querySelector("canvas");
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  const frame = intervals.findIndex((ms) => ms > 45 && ms < 55);
  assert.notEqual(frame, -1);
  assert.equal(video.playing, true);
  const paints = canvas.draws;
  timers[frame]();
  assert.equal(canvas.draws, paints + 1, "the clip paints while on AC power");

  notify(true);
  assert.equal(video.playing, false, "unplugging pauses the source");
  const pausedDraws = canvas.draws;
  assert.equal(pausedDraws, paints + 2, "the last decoded frame is copied once before stopping");
  timers[frame]();
  assert.equal(canvas.draws, pausedDraws, "no frame pump runs while paused");
  await poll(timers);
  assert.equal(document.getElementById("se-wallpaper").querySelector("video"), video, "a poll keeps the same paused clip");
  assert.equal(document.getElementById("se-wallpaper").querySelector("canvas"), canvas);
  assert.equal(video.playing, false);

  notify(false);
  assert.equal(video.playing, true, "plugging in resumes the source");
  assert.equal(canvas.draws, pausedDraws + 1, "resuming paints the current frame");
  timers[frame]();
  assert.equal(canvas.draws, pausedDraws + 2, "and restarts the frame pump");
});

test("a video keeps playing on battery when the pause switch is off, and follows that switch while unplugged", async () => {
  let notify;
  const { document, timers, intervals } = await boot({
    file: CLIP,
    own: own({ pauseOnBattery: false }),
    later: [{ own: own({ pauseOnBattery: true }) }, { own: own({ pauseOnBattery: false }) }],
    power: (listener) => { notify = listener; },
  });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  const canvas = layer.querySelector("canvas");
  video.readyState = 2;
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatchEvent({ type: "loadeddata" });
  const frame = intervals.findIndex((ms) => ms > 45 && ms < 55);
  assert.notEqual(frame, -1);

  notify(true);
  assert.equal(video.playing, true, "the opt-out keeps the clip moving on battery");
  let draws = canvas.draws;
  timers[frame]();
  assert.equal(canvas.draws, draws + 1);
  await poll(timers);
  assert.equal(video.playing, false, "turning the switch on while on battery pauses");
  draws = canvas.draws;
  timers[frame]();
  assert.equal(canvas.draws, draws);
  await poll(timers);
  assert.equal(video.playing, true, "turning it off resumes without a power change");
  draws = canvas.draws;
  timers[frame]();
  assert.equal(canvas.draws, draws + 1);
});

test("a clip without a 2D canvas still waits on battery and resumes when power returns", async () => {
  let notify;
  const { document } = await boot({
    file: CLIP,
    canvas2d: false,
    power: (listener) => {
      notify = listener;
      listener(true);
    },
  });
  const layer = document.getElementById("se-wallpaper");
  const video = layer.querySelector("video");
  assert.equal(layer.querySelector("canvas"), null);
  assert.equal(video.className, "se-wallpaper-media", "the media element itself is the fallback picture");
  assert.equal(video.autoplay, false, "opened on battery it does not start by itself");
  assert.notEqual(video.playing, true);
  notify(false);
  assert.equal(video.playing, true);
  notify(true);
  assert.equal(video.playing, false);
});

test("a live wallpaper stays mounted on battery, pausing its renderer and resuming the same frame on AC power", async () => {
  let notify;
  const { document, timers } = await boot({ own: ENGINE_OWN, file: null, engine: ENGINE_LIVE, power: (listener) => { notify = listener; } });
  const layer = document.getElementById("se-wallpaper");
  const poster = layer.querySelector("img");
  const frame = layer.querySelector("iframe");
  assert.ok(frame, "the live frame starts on AC power");
  const inbox = frame.contentWindow.postedMessages;
  inbox.length = 0;

  notify(true);
  await poll(timers);
  assert.equal(document.getElementById("se-wallpaper"), layer, "battery power leaves the live layer in place");
  assert.equal(layer.querySelector("iframe"), frame, "the same live frame is paused, not released or rebuilt");
  assert.equal(layer.querySelector("img"), poster, "the still preview stays underneath");
  assert.equal(frame.getAttribute("src"), ENGINE_LIVE.live);
  assert.equal(frame.getAttribute("data-state"), "warming");
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "scene");
  assert.deepEqual(inbox.at(-1), {
    data: { source: "se-wallpaper-host", status: "pause", id: "we-1" },
    target: ORIGIN,
  });
  const pausedMessages = inbox.length;
  await poll(timers);
  assert.equal(layer.querySelector("iframe"), frame, "a poll while paused does not recreate the renderer");
  assert.equal(inbox.length, pausedMessages + 1);
  assert.equal(inbox.at(-1).data.status, "pause", "the mounted renderer is told again to stay paused");

  notify(false);
  await poll(timers);
  assert.equal(layer.querySelector("iframe"), frame, "plugging in resumes the very same live renderer");
  assert.equal(layer.querySelectorAll("iframe").length, 1);
  assert.equal(layer.querySelector("img"), poster);
  assert.equal(document.documentElement.getAttribute("data-se-wallpaper"), "scene");
  assert.deepEqual(inbox.at(-1), {
    data: { source: "se-wallpaper-host", status: "resume", id: "we-1" },
    target: ORIGIN,
  });
});

test("a live wallpaper keeps playing on battery when the pause switch is off", async () => {
  let notify;
  const off = own({ ...ENGINE_OWN.wallpaper, pauseOnBattery: false });
  const { document, timers } = await boot({ own: off, file: null, engine: ENGINE_LIVE, power: (listener) => { notify = listener; } });
  const layer = document.getElementById("se-wallpaper");
  const frame = layer.querySelector("iframe");
  const inbox = frame.contentWindow.postedMessages;
  inbox.length = 0;

  notify(true);
  await poll(timers);
  assert.equal(layer.querySelector("iframe"), frame);
  assert.equal(layer.querySelectorAll("iframe").length, 1);
  assert.ok(inbox.every((entry) => entry.data.status !== "pause"), "the opt-out never pauses the live renderer");
  assert.equal(inbox.at(-1).data.status, "resume");
});
