/**
 * The detached-window wallpaper file: upload, serve, remove. Driven directly rather than through
 * the dispatcher because the behaviour is in the bytes: an upload is the request body itself
 * (src/index.js skips readJsonBody), and a video needs `206` with a Content-Range to seek.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { RESERVE_BYTES, wallpaperRoutes } from "../src/routes/wallpaper.js";
import { dataPaths, ensureDataDir } from "../src/paths.js";
import { openDocuments } from "../src/store/documents.js";

/** A data directory of its own, with the documents the routes read. */
async function host() {
  const dir = await mkdtemp(join(tmpdir(), "se-wallpaper-"));
  ensureDataDir(dir);
  const paths = dataPaths(dir);
  // Wallpaper Engine is not part of these upload/serve tests, and the real one would make them
  // depend on what is installed on the machine running them: an empty library keeps them hermetic.
  const wallpaperEngine = {
    snapshot: async () => ({ available: false, items: [], activeId: "" }),
    resolve: async () => null,
  };
  const api = { dataDir: dir, paths, documents: openDocuments(paths), wallpaperEngine };
  return { api, dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** A response the streaming routes can pipe into; `finish` is what they await. */
function sink() {
  const parts = [];
  const res = new Writable({
    write(chunk, _encoding, callback) {
      parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      callback();
    },
  });
  res.statusCode = 0;
  res.headersSent = false;
  res.headers = {};
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
  };
  res.getHeader = (name) => res.headers[String(name).toLowerCase()];
  res.bytes = () => Buffer.concat(parts);
  return res;
}

/** An upload request: the body is the file, split into two chunks so a route that read only the first would fail the byte-count assertions. */
function uploadRequest(bytes, { name, type = "image/png" } = {}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const half = Math.ceil(buffer.length / 2);
  return {
    req: {
      url: "/session-navigator/api/wallpaper/custom",
      method: "POST",
      headers: { "content-type": type },
      async *[Symbol.asyncIterator]() {
        if (buffer.length === 0) return;
        yield buffer.subarray(0, half);
        if (half < buffer.length) yield buffer.subarray(half);
      },
    },
    query: new URLSearchParams(name === undefined ? {} : { name }),
  };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);

const get = (api, key, req = { headers: {} }) => wallpaperRoutes[key](api, req, sink(), new URLSearchParams());

test("nothing uploaded yet is an empty answer, not an error", async () => {
  const box = await host();
  try {
    const answer = await get(box.api, "GET /wallpaper");
    assert.deepEqual(answer, { file: null, mode: "engine", engine: null }, "the window draws no layer for a null file");
    await assert.rejects(() => get(box.api, "GET /wallpaper/media"), (failure) => {
      assert.equal(failure.code, "wallpaper-not-found");
      return true;
    });
  } finally {
    await box.cleanup();
  }
});

test("an upload is written to the data directory and named in settings", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(PNG, { name: "海边.png" });
    const answer = await wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query);
    assert.equal(answer.file.bytes, PNG.length, "the byte count is what was streamed");
    assert.equal(answer.file.type, "image/png");
    assert.equal(answer.settings.wallpaper.custom, "wallpaper.png");
    assert.equal(answer.settings.wallpaper.customName, "海边.png", "the name the user picked is kept for the row");

    const onDisk = await readFile(join(box.dir, "wallpaper", "wallpaper.png"));
    assert.deepEqual(onDisk, PNG, "the bytes on disk are the bytes sent");
    const listed = await readdir(join(box.dir, "wallpaper"));
    assert.deepEqual(listed, ["wallpaper.png"], "no temporary file survives a successful upload");

    const now = await get(box.api, "GET /wallpaper");
    assert.equal(now.file.name, "海边.png");
    assert.equal(now.file.bytes, PNG.length);
    assert.ok(now.file.modified > 0, "the window's cache-buster needs a stamp");
  } finally {
    await box.cleanup();
  }
});

test("the media route serves the file, and a Range gets 206", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(PNG, { name: "a.png" });
    await wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query);

    const whole = sink();
    await wallpaperRoutes["GET /wallpaper/media"](box.api, { headers: {} }, whole, new URLSearchParams());
    assert.equal(whole.statusCode, 200);
    assert.equal(whole.headers["content-type"], "image/png");
    assert.equal(whole.headers["accept-ranges"], "bytes");
    assert.equal(whole.headers["cache-control"], "no-store");
    assert.equal(whole.headers["content-length"], String(PNG.length));
    assert.deepEqual(whole.bytes(), PNG);

    const part = sink();
    await wallpaperRoutes["GET /wallpaper/media"](box.api, { headers: { range: "bytes=2-5" } }, part, new URLSearchParams());
    assert.equal(part.statusCode, 206, "a video that cannot seek is a video that loops from the start");
    assert.equal(part.headers["content-range"], "bytes 2-5/" + PNG.length);
    assert.equal(part.headers["content-length"], "4");
    assert.deepEqual(part.bytes(), PNG.subarray(2, 6));
  } finally {
    await box.cleanup();
  }
});

test("a second upload replaces the first instead of stacking", async () => {
  const box = await host();
  try {
    const first = uploadRequest(PNG, { name: "a.png" });
    await wallpaperRoutes["POST /wallpaper/custom"](box.api, first.req, sink(), first.query);
    const movie = Buffer.from("....ftypisom....", "utf8");
    const second = uploadRequest(movie, { name: "b.mp4", type: "video/mp4" });
    const answer = await wallpaperRoutes["POST /wallpaper/custom"](box.api, second.req, sink(), second.query);
    assert.equal(answer.settings.wallpaper.custom, "wallpaper.mp4");
    assert.deepEqual(await readdir(join(box.dir, "wallpaper")), ["wallpaper.mp4"], "one wallpaper, not two");
  } finally {
    await box.cleanup();
  }
});

test("a file this window cannot draw is refused before it is written", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(Buffer.from("hello"), { name: "notes.txt", type: "text/plain" });
    await assert.rejects(() => wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query), (failure) => {
      assert.equal(failure.code, "bad-request");
      assert.match(failure.message, /png/);
      return true;
    });
    assert.deepEqual(await readdir(join(box.dir, "wallpaper")).catch(() => []), [], "nothing landed on disk");
  } finally {
    await box.cleanup();
  }
});

test("an empty upload leaves no half-written file behind", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(Buffer.alloc(0), { name: "a.png" });
    await assert.rejects(() => wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query), (failure) => {
      assert.equal(failure.code, "bad-request");
      return true;
    });
    assert.deepEqual(await readdir(join(box.dir, "wallpaper")), [], "the temporary file is gone");
  } finally {
    await box.cleanup();
  }
});

test("removing the wallpaper empties the directory and clears the name", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(PNG, { name: "a.png" });
    await wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query);

    const answer = await wallpaperRoutes["DELETE /wallpaper/custom"](box.api, { headers: {} }, sink(), new URLSearchParams());
    assert.equal(answer.settings.wallpaper.custom, "");
    assert.equal(answer.settings.wallpaper.customName, "");
    await assert.rejects(() => stat(join(box.dir, "wallpaper")), "the directory goes with it");
    assert.deepEqual(await get(box.api, "GET /wallpaper"), { file: null, mode: "engine", engine: null });
  } finally {
    await box.cleanup();
  }
});

test("a deleted file is reported as no wallpaper, not as a broken one", async () => {
  const box = await host();
  try {
    const { req, query } = uploadRequest(PNG, { name: "a.png" });
    await wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query);
    await rm(join(box.dir, "wallpaper", "wallpaper.png"), { force: true });
    assert.deepEqual(await get(box.api, "GET /wallpaper"), { file: null, mode: "custom", engine: null }, "settings still name a file nobody has");
  } finally {
    await box.cleanup();
  }
});

test("the only ceiling is the disk, and it is checked before the first byte", async () => {
  assert.equal(RESERVE_BYTES, 256 * 1024 * 1024, "the upload has to leave this much free");
  const box = await host();
  try {
    // A declared size no volume has room for. Refused up front: the point of the
    // check is that a 40 GB file never starts writing.
    const req = {
      url: "/session-navigator/api/wallpaper/custom",
      method: "POST",
      headers: { "content-type": "image/png", "content-length": String(Number.MAX_SAFE_INTEGER) },
      async *[Symbol.asyncIterator]() {
        throw new Error("the body must not be read once the disk says no");
      },
    };
    await assert.rejects(
      () => wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), new URLSearchParams({ name: "big.png" })),
      (failure) => {
        assert.equal(failure.code, "disk-full");
        return true;
      },
    );
    assert.deepEqual(readdirSync(join(box.dir, "wallpaper")), [], "no half file left behind");
  } finally {
    await box.cleanup();
  }
});

/** A fake local library and a fake runtime status counter; nothing here touches the machine's own Wallpaper Engine. */
function withEngine(api, { items, activeId = "", installed = false }) {
  const calls = { snapshots: 0, status: 0 };
  api.wallpaperEngine = {
    snapshot: async () => {
      calls.snapshots += 1;
      return { available: true, items, activeId };
    },
    resolve: async (id) => items.find((item) => item.id === id) ?? null,
  };
  api.wallpaperRuntime = {
    status: async () => {
      calls.status += 1;
      return { phase: installed ? "installed" : "absent", installed };
    },
  };
  return calls;
}

const WEB = { id: "we-0123456789abcdef", title: "Web", type: "image", kind: "web", source: "workshop", posterModified: 11, modified: 22 };
const SCENE = { id: "we-fedcba9876543210", title: "Scene", type: "image", kind: "scene", source: "workshop", posterModified: 33, modified: 44 };
const VIDEO = { id: "we-aaaaaaaaaaaaaaaa", title: "Video", type: "video", kind: "video", source: "workshop", posterModified: 55, modified: 66 };
const ENGINE_ITEMS = [WEB, SCENE, VIDEO];

async function setWallpaper(box, patch) {
  await box.api.documents.settings.mutate((draft) => {
    draft.wallpaper = { ...(draft.wallpaper && typeof draft.wallpaper === "object" ? draft.wallpaper : {}), ...patch };
  });
}

test("the master switch defaults off: the host resolves no engine wallpaper and never probes the runtime, but still lists the library", async () => {
  const box = await host();
  try {
    const calls = withEngine(box.api, { items: ENGINE_ITEMS, activeId: WEB.id, installed: true });
    let answer = await get(box.api, "GET /wallpaper");
    assert.deepEqual(answer, { file: null, mode: "engine", engine: null }, "a fresh profile draws nothing from Wallpaper Engine");
    await setWallpaper(box, { mode: "engine", engineId: SCENE.id });
    answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine, null, "even a pinned id is not drawn while the master switch is off");
    assert.equal(calls.status, 0, "no runtime status is read for an off source");
    const library = await get(box.api, "GET /wallpaper/engine");
    assert.equal(library.available, true, "the settings page can still see the library and offer the master switch");
    assert.equal(library.items.length, 3);
    assert.equal(library.activeId, WEB.id);
  } finally {
    await box.cleanup();
  }
});

test("with the master switch on but WebWallGL absent, every kind keeps its still or native media and video never probes the runtime", async () => {
  const box = await host();
  try {
    const calls = withEngine(box.api, { items: ENGINE_ITEMS, installed: false });
    await setWallpaper(box, { mode: "engine", engineEnabled: true, engineId: WEB.id });
    let answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.id, WEB.id);
    assert.equal(answer.engine.live, undefined, "a web wallpaper without the runtime is a still");
    assert.match(answer.engine.media, /\/wallpaper\/engine\/media\?id=we-0123456789abcdef/, "the host-resolved still media is offered");
    assert.equal(calls.status, 1);
    await setWallpaper(box, { engineId: SCENE.id });
    answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.kind, "scene");
    assert.equal(answer.engine.live, undefined, "a scene without the runtime is a still");
    assert.equal(calls.status, 2);
    await setWallpaper(box, { engineId: VIDEO.id });
    answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.kind, "video");
    assert.equal(answer.engine.live, undefined);
    assert.equal(calls.status, 2, "video plays natively and has no reason to read the WebWallGL runtime");
  } finally {
    await box.cleanup();
  }
});

test("with the master switch on and the runtime installed, every web and scene wallpaper renders live with no per-wallpaper list", async () => {
  const box = await host();
  try {
    const calls = withEngine(box.api, { items: ENGINE_ITEMS, installed: true });
    await setWallpaper(box, { mode: "engine", engineEnabled: true, engineId: WEB.id, liveIds: [VIDEO.id] });
    let answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.id, WEB.id);
    assert.equal(
      answer.engine.live,
      `/session-navigator/api/ui/wallpaper-live.html?id=${WEB.id}&kind=web&v=3.2.0-${encodeURIComponent(answer.engine.media)}&fps=20`,
      "a web wallpaper is live without being named in any per-item list",
    );
    await setWallpaper(box, { engineId: SCENE.id });
    answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.id, SCENE.id);
    assert.match(answer.engine.live, new RegExp(`id=${SCENE.id}&kind=scene&v=3\\.2\\.0-`), "a scene wallpaper is live too");
    assert.match(answer.engine.live, /&fps=20$/, "both live kinds start at the default 20 fps ceiling");
    await setWallpaper(box, { engineId: VIDEO.id });
    answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.engine.id, VIDEO.id);
    assert.equal(answer.engine.live, undefined, "video is still played by the window itself, never through WebWallGL");
    assert.equal(calls.status, 2, "only web and scene ask about the runtime");
  } finally {
    await box.cleanup();
  }
});

test("the live page URL carries the stored frame ceiling, bounded to whole 5–60 fps values", async () => {
  const box = await host();
  try {
    withEngine(box.api, { items: ENGINE_ITEMS, installed: true });
    await setWallpaper(box, { mode: "engine", engineEnabled: true, engineId: WEB.id });
    const liveUrl = async () => {
      const answer = await get(box.api, "GET /wallpaper");
      return answer.engine?.live ? new URL(answer.engine.live, "http://127.0.0.1") : null;
    };
    for (const [stored, expected] of [[30, "30"], [5, "5"], [60, "60"], [45, "45"], [31.6, "32"]]) {
      await setWallpaper(box, { fps: stored });
      const url = await liveUrl();
      assert.equal(url.searchParams.get("fps"), expected, `a stored ceiling of ${stored} is sent as ${expected} fps`);
      assert.equal(url.searchParams.get("id"), WEB.id, "changing fps does not lose the chosen wallpaper");
      assert.equal(url.searchParams.get("kind"), "web");
    }
    await setWallpaper(box, { engineId: SCENE.id, fps: 27 });
    let url = await liveUrl();
    assert.equal(url.searchParams.get("kind"), "scene");
    assert.equal(url.searchParams.get("fps"), "27", "live scenes use the same option");
    for (const [stored, expected] of [[0, "5"], [-10, "5"], [4.9, "5"], [61, "60"], [999, "60"]]) {
      await setWallpaper(box, { fps: stored });
      url = await liveUrl();
      assert.equal(url.searchParams.get("fps"), expected, `stored ${stored} is clamped to ${expected}`);
    }
    for (const stored of [undefined, null, "30", true, {}, NaN, Infinity]) {
      await setWallpaper(box, { fps: stored });
      url = await liveUrl();
      assert.equal(url.searchParams.get("fps"), "20", `an unusable stored value (${String(stored)}) falls back to 20`);
    }
    await setWallpaper(box, { engineId: VIDEO.id, fps: 30 });
    assert.equal(await liveUrl(), null, "native video has no live-page URL; the window applies the ceiling to its own frames");
  } finally {
    await box.cleanup();
  }
});

test("a custom upload stays selectable and is drawn by itself even when the Wallpaper Engine master switch is on", async () => {
  const box = await host();
  try {
    const calls = withEngine(box.api, { items: ENGINE_ITEMS, activeId: WEB.id, installed: true });
    const { req, query } = uploadRequest(PNG, { name: "mine.png" });
    await wallpaperRoutes["POST /wallpaper/custom"](box.api, req, sink(), query);
    await setWallpaper(box, { engineEnabled: true });
    const answer = await get(box.api, "GET /wallpaper");
    assert.equal(answer.mode, "custom", "uploading selects the custom source");
    assert.equal(answer.file.name, "mine.png");
    assert.equal(answer.engine, null, "the engine gallery and custom upload never draw at the same time");
    assert.equal(calls.status, 0, "no live engine media is resolved for a custom wallpaper");
  } finally {
    await box.cleanup();
  }
});
