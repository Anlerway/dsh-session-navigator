/**
 * The optional WebWallGL runtime and the live wallpaper files it reads. Nothing here touches the network: the
 * download, verification and failure states are driven through an injected fetch, while the HTTP routes run on a
 * small real project in a temporary folder.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { createContext, runInContext } from "node:vm";
import { gzipSync } from "node:zlib";

import {
  WEBWALLGL_VERSION,
  createWebwallglRuntime,
  extractRuntimeScript,
  webwallglDir,
  webwallglScript,
} from "../src/host/webwallgl.js";
import { handle } from "../src/index.js";
import { wallpaperLiveRoutes } from "../src/routes/wallpaper-live.js";

const TAR = 512;
/** One ustar header, just complete enough for the runtime's tar reader. */
function tarHeader(name, size, type = "0") {
  const header = Buffer.alloc(TAR);
  header.write(name, 0, 100, "utf8");
  header.write(type, 156, 1, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}
/** A tar archive with the given regular files; only whole 512-byte blocks, as tar is. */
function tar(files) {
  const parts = [];
  for (const [name, content, type] of files) {
    const data = Buffer.from(content);
    parts.push(tarHeader(name, data.length, type ?? "0"));
    if (data.length > 0) {
      parts.push(data);
      const padding = (TAR - (data.length % TAR)) % TAR;
      if (padding > 0) parts.push(Buffer.alloc(padding));
    }
  }
  parts.push(Buffer.alloc(TAR * 2));
  return Buffer.concat(parts);
}

/** A response socket the streaming file route can pipe into. */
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

test("the tar reader picks the pinned bundle member out of a package and ignores its neighbours", () => {
  const script = Buffer.from("globalThis.WebWallGL = { pinned: true };\n");
  const archive = tar([
    ["package/", "", "5"],
    ["package/package.json", "{}"],
    ["package/webwallgl.global.min.js", script],
    ["package/readme.md", "docs"],
  ]);
  assert.deepEqual(extractRuntimeScript(gzipSync(archive)), script);
  assert.throws(
    () => extractRuntimeScript(gzipSync(tar([["package/other.js", "x"]]))),
    (failure) => failure.code === "webwallgl-invalid",
    "a package without the runtime member is refused rather than half-installed",
  );
});

test("status is read-only: an absent runtime creates no folder and downloads nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-"));
  try {
    let fetched = 0;
    const runtime = createWebwallglRuntime({ fetchImpl: async () => { fetched += 1; throw new Error("must not fetch"); } });
    const status = await runtime.status(dir);
    assert.equal(status.phase, "absent");
    assert.equal(status.installed, false);
    assert.equal(status.version, WEBWALLGL_VERSION);
    assert.equal(fetched, 0);
    assert.equal(webwallglDir(dir), join(dir, "wallpaper", "runtime", "webwallgl", WEBWALLGL_VERSION), "the runtime lives under this plugin's own wallpaper data folder");
    await assert.rejects(() => stat(webwallglDir(dir)), (failure) => failure.code === "ENOENT");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("manual uninstall removes only this version's runtime directory, keeps every other wallpaper asset, and is idempotent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-uninstall-"));
  try {
    const runtime = createWebwallglRuntime({ fetchImpl: async () => { throw new Error("uninstall must not fetch"); } });
    const versionDir = join(dir, "wallpaper", "runtime", "webwallgl", WEBWALLGL_VERSION);
    const ownUpload = join(dir, "wallpaper", "wallpaper.png");
    const otherVersion = join(dir, "wallpaper", "runtime", "webwallgl", "0.0.1", "keep.txt");
    const oldLocation = join(dir, "runtime", "webwallgl", WEBWALLGL_VERSION, "webwallgl.global.min.js");
    for (const file of [join(versionDir, "webwallgl.global.min.js"), join(versionDir, "leftover.tmp"), ownUpload, otherVersion, oldLocation]) {
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, "keep-or-remove");
    }
    const status = await runtime.uninstall(dir);
    assert.equal(status.phase, "absent");
    assert.equal(status.installed, false);
    await assert.rejects(() => stat(versionDir), (failure) => failure.code === "ENOENT", "only the pinned runtime directory is deleted");
    assert.equal(await stat(ownUpload).then((entry) => entry.isFile(), () => false), true, "an uploaded wallpaper under the same data folder is untouched");
    assert.equal(await stat(otherVersion).then((entry) => entry.isFile(), () => false), true, "another runtime version is not ours to delete");
    assert.equal(await stat(oldLocation).then((entry) => entry.isFile(), () => false), true, "an older runtime path outside this plugin's folder is untouched");
    assert.deepEqual(await runtime.uninstall(dir), status, "removing an already absent runtime is a successful no-op");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the DELETE runtime route calls the injected runtime's uninstall for this plugin's data directory", async () => {
  const calls = [];
  const absent = { phase: "absent", installed: false, version: WEBWALLGL_VERSION, bytes: 0, received: 0, total: 0, error: "" };
  const api = {
    dataDir: "C:/fake/data",
    wallpaperRuntime: {
      uninstall: async (dir) => {
        calls.push(dir);
        return absent;
      },
    },
  };
  assert.deepEqual(await wallpaperLiveRoutes["DELETE /wallpaper/runtime"](api), absent);
  assert.deepEqual(calls, ["C:/fake/data"]);
});

test("a failed manual download leaves the runtime absent with a readable error, and a later manual attempt is retried", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-"));
  try {
    let mode = "http";
    let fetched = 0;
    const runtime = createWebwallglRuntime({
      fetchImpl: async () => {
        fetched += 1;
        if (mode === "http") return new Response("down", { status: 503 });
        return new Response(Buffer.from("not a tarball with the pinned digest"), { status: 200 });
      },
    });
    await assert.rejects(() => runtime.install(dir), (failure) => failure.code === "webwallgl-download" && /503/.test(failure.message));
    let status = await runtime.status(dir);
    assert.equal(status.phase, "failed");
    assert.equal(status.installed, false);
    assert.match(status.error, /503/);
    assert.equal(await stat(webwallglScript(dir)).then(() => true, () => false), false, "nothing is published after a failed download");
    assert.deepEqual(await readdir(webwallglDir(dir)), [], "only an actual attempt creates the folder, and a failed one leaves no temp or script file behind");

    mode = "bad";
    await assert.rejects(() => runtime.install(dir), (failure) => failure.code === "webwallgl-invalid");
    status = await runtime.status(dir);
    assert.equal(status.phase, "failed");
    assert.equal(fetched, 2, "a failed attempt is never retried automatically; only another explicit install fetches again");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("before installation the script route is a tiny comment with a JavaScript content type, and the runtime script is never stored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-"));
  try {
    const runtime = createWebwallglRuntime({ fetchImpl: async () => { throw new Error("must not fetch"); } });
    const res = sink();
    await runtime.serveScript(dir, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-type"], "text/javascript; charset=utf-8");
    assert.match(res.bytes().toString("utf8"), /^\/\* WebWallGL 3\.2\.0 runtime is not installed \*\/\n$/);
    assert.equal(res.headers["cache-control"], "no-store", "the renderer script is fetched afresh for every warm frame");
    assert.equal(res.headers.etag, undefined, "there is no validator inviting a conditional cache lookup");
    assert.equal(res.headers["last-modified"], undefined);
    const again = sink();
    await runtime.serveScript(dir, again);
    assert.equal(again.statusCode, 200);
    assert.match(again.bytes().toString("utf8"), /^\/\* WebWallGL 3\.2\.0 runtime is not installed \*\/\n$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stalled download times out into a failed state and does not block a later uninstall", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-timeout-"));
  try {
    let signal = null;
    const runtime = createWebwallglRuntime({
      timeoutMs: 25,
      fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
        signal = options.signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    });
    await assert.rejects(() => runtime.install(dir), (failure) => failure.code === "webwallgl-download" && /timeout/i.test(failure.message));
    assert.equal(signal.aborted, true);
    const status = await runtime.status(dir);
    assert.equal(status.phase, "failed");
    assert.equal(status.installed, false);
    assert.equal((await runtime.uninstall(dir)).phase, "absent");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an install waits for an in-progress uninstall before checking or downloading the runtime", async () => {
  const dir = await mkdtemp(join(tmpdir(), "se-wgl-order-"));
  try {
    await mkdir(webwallglDir(dir), { recursive: true });
    let removed = false;
    let fetchedAfterRemoval = false;
    const runtime = createWebwallglRuntime({
      fetchImpl: async () => {
        fetchedAfterRemoval = removed;
        return new Response("down", { status: 503 });
      },
    });
    const removal = runtime.uninstall(dir).then((status) => {
      removed = true;
      return status;
    });
    const install = runtime.install(dir);
    await assert.rejects(() => install, (failure) => failure.code === "webwallgl-download");
    assert.equal(fetchedAfterRemoval, true, "the download starts only after removal has finished");
    assert.equal((await removal).installed, false);
    assert.equal((await runtime.status(dir)).installed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A real loose project and a fake scanner answer: only ids the scanner resolves ever reach disk. */
async function projectBox() {
  const base = await mkdtemp(join(tmpdir(), "se-live-"));
  const root = join(base, "project");
  await mkdir(join(root, "pages"), { recursive: true });
  await writeFile(join(root, "pages", "main.html"), "<!doctype html><canvas id=\"scene\"></canvas>");
  await writeFile(join(root, "project.json"), JSON.stringify({ title: "fixture", type: "web", file: "pages/main.html" }));
  await writeFile(join(root, "scene.pkg"), Buffer.from("PKG-BYTES"));
  await writeFile(join(base, "outside.txt"), "secret");
  const targets = {
    "we-web": { id: "we-web", kind: "web", dir: root, file: "pages/main.html", project: { title: "fixture", type: "web", file: "pages/main.html" } },
    "we-scene": { id: "we-scene", kind: "scene", dir: root, file: "scene.pkg", project: { title: "loose", type: "scene", file: "scene.pkg" } },
  };
  const wallpaperEngine = { resolveLive: async (id) => targets[id] ?? null };
  return {
    base,
    root,
    api: { wallpaperEngine, indexBuilder: { nudge() {} } },
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

test("the project route answers with the scanner's type and a normalized entry path, never the request's type", async () => {
  const box = await projectBox();
  try {
    const doc = await wallpaperLiveRoutes["GET /wallpaper/live/:id/project.json"](box.api, { headers: {}, params: { id: "we-web" } }, sink(), new URLSearchParams("type=video"));
    assert.deepEqual(doc, { title: "fixture", type: "web", file: "pages/main.html" });
    await assert.rejects(
      () => wallpaperLiveRoutes["GET /wallpaper/live/:id/project.json"](box.api, { headers: {}, params: { id: "no-such" } }, sink(), new URLSearchParams()),
      (failure) => failure.code === "wallpaper-not-found",
    );
  } finally {
    await box.cleanup();
  }
});

test("live project files are served with their MIME type and Range support", async () => {
  const box = await projectBox();
  try {
    const route = wallpaperLiveRoutes["GET /wallpaper/live/:id/*"];
    const plain = sink();
    await route(box.api, { headers: {}, params: { id: "we-web", "*": "pages/main.html" } }, plain, new URLSearchParams());
    assert.equal(plain.statusCode, 200);
    assert.equal(plain.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(plain.headers["accept-ranges"], "bytes");
    assert.equal(plain.bytes().toString("utf8"), "<!doctype html><canvas id=\"scene\"></canvas>");

    const part = sink();
    await route(box.api, { headers: { range: "bytes=0-7" }, params: { id: "we-web", "*": "pages/main.html" } }, part, new URLSearchParams());
    assert.equal(part.statusCode, 206);
    assert.equal(part.bytes().toString("utf8"), "<!doctyp");

    const pkg = sink();
    await route(box.api, { headers: {}, params: { id: "we-scene", "*": "scene.pkg" } }, pkg, new URLSearchParams());
    assert.equal(pkg.headers["content-type"], "application/octet-stream");
    assert.equal(pkg.bytes().toString("utf8"), "PKG-BYTES");
  } finally {
    await box.cleanup();
  }
});

test("live project files are never stored by HTTP: conditional headers neither reuse old bytes nor suppress a changed file", async () => {
  const box = await projectBox();
  try {
    const route = wallpaperLiveRoutes["GET /wallpaper/live/:id/*"];
    const get = async (entry, headers = {}) => {
      const res = sink();
      await route(box.api, { headers, params: { id: "we-scene", "*": entry } }, res, new URLSearchParams());
      return res;
    };
    const first = await get("scene.pkg");
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers["cache-control"], "no-store");
    assert.equal(first.headers["accept-ranges"], "bytes");
    assert.equal(first.headers.etag, undefined);
    assert.equal(first.headers["last-modified"], undefined);
    assert.equal(first.bytes().toString("utf8"), "PKG-BYTES");

    const again = await get("scene.pkg", { "if-none-match": '"anything"', "if-modified-since": new Date(Date.now() + 60_000).toUTCString() });
    assert.equal(again.statusCode, 200);
    assert.equal(again.headers["cache-control"], "no-store");
    assert.equal(again.bytes().toString("utf8"), "PKG-BYTES", "the client gets current bytes, never a 304 to reuse its own old copy");

    const partial = await get("scene.pkg", { range: "bytes=0-3" });
    assert.equal(partial.statusCode, 206);
    assert.equal(partial.bytes().toString("utf8"), "PKG-");

    await writeFile(join(box.root, "scene.pkg"), "NEW-BYTES");
    const changed = await get("scene.pkg", { "if-none-match": '"old-tag"', "if-modified-since": new Date(Date.now() + 60_000).toUTCString() });
    assert.equal(changed.statusCode, 200, "an edited wallpaper never reuses the previous bytes");
    assert.equal(changed.headers["cache-control"], "no-store");
    assert.equal(changed.bytes().toString("utf8"), "NEW-BYTES");
    const ranged = await get("scene.pkg", { range: "bytes=0-3", "if-range": '"old-tag"' });
    assert.equal(ranged.statusCode, 206);
    assert.equal(ranged.bytes().toString("utf8"), "NEW-", "a Range reads the current file even alongside a stale If-Range");
  } finally {
    await box.cleanup();
  }
});

/**
 * Run the detached frame's real script with a small fake renderer and a plain host that always returns current bytes.
 * Cache Storage is a trap: the frame must hide it before creating the renderer without reading it.
 */
async function liveWallpaperFrame({ projectFile = "scene.pkg", refuseLoad = false, syncReady = false, projectDocument = { ok: true, result: { file: projectFile } }, search = "?id=scn-cache&kind=scene" } = {}) {
  const script = await readFile(new URL("../assets/detached/wallpaper-live.js", import.meta.url), "utf8");
  const root = "/session-navigator/api/wallpaper/live/scn-cache";
  const files = new Map();
  const fetches = [];
  const setFile = (path, bytes) => files.set(root + "/" + path, Buffer.from(bytes));
  let projectDocumentReads = 0;
  if (projectFile === "scene.pkg") setFile("scene.pkg", "first scene bytes");
  else {
    setFile("project.json", JSON.stringify({ file: projectFile }));
    setFile("textures/a.tex", "first texture bytes");
  }
  const fetch = async (input, options = {}) => {
    const url = String(input);
    fetches.push({ url, options });
    if (url === root + "/project.json" && projectDocumentReads++ === 0) {
      // The first read is the small { ok, result } project document; a loose scene later reads the same path as a file.
      return new Response(JSON.stringify(projectDocument), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const bytes = files.get(url);
    if (!bytes) return new Response("not found", { status: 404 });
    return new Response(bytes, { status: 200, headers: { "Content-Type": "application/octet-stream" } });
  };
  let source = null;
  let config = null;
  let destroyed = 0;
  let pauseCalls = 0;
  let resumeCalls = 0;
  let created = 0;
  const volumes = [];
  const posted = [];
  const attributes = new Map();
  const events = {};
  const listeners = {};
  const parent = {
    postMessage(message, target) {
      posted.push({ source: message.source, status: message.status, id: message.id, target });
    },
  };
  const window = {
    location: { origin: "http://127.0.0.1", search },
    parent,
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] ?? []).push(handler);
    },
    get caches() {
      throw new Error("the live frame must not read Cache Storage");
    },
    WebWallGL: {
      createScene(_host, options) {
        created += 1;
        config = options;
        const renderer = {
          on(name, handler) {
            events[name] = handler;
          },
          setVolume(value) {
            volumes.push(value);
          },
          destroy() {
            destroyed += 1;
          },
          pause() {
            pauseCalls += 1;
          },
          resume() {
            resumeCalls += 1;
          },
          load(loaded) {
            source = loaded;
            return refuseLoad ? Promise.reject(new Error("load refused")) : Promise.resolve();
          },
        };
        if (syncReady) options.onReady();
        return renderer;
      },
    },
  };
  const document = {
    readyState: "complete",
    visibilityState: "visible",
    getElementById() { return { replaceChildren() {} }; },
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] ?? []).push(handler);
    },
    documentElement: {
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
    },
  };
  runInContext(script, createContext({ window, document, fetch, Response, URLSearchParams, TextEncoder, console }), { filename: "wallpaper-live.js" });
  assert.ok(source && config, "the frame loads its WebWallGL source and renderer callbacks");
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    source,
    config,
    window,
    events,
    posted,
    attributes,
    volumes,
    fetches,
    root,
    settle,
    destroyed: () => destroyed,
    visibility(state) {
      document.visibilityState = state;
      for (const handler of listeners.visibilitychange ?? []) handler({ type: "visibilitychange" });
    },
    message(data, overrides = {}) {
      for (const handler of listeners.message ?? []) handler({ type: "message", origin: "http://127.0.0.1", source: window.parent, data, ...overrides });
    },
    pausedCalls: () => pauseCalls,
    resumedCalls: () => resumeCalls,
    createdCalls: () => created,
    change(path, bytes) {
      setFile(path, bytes);
    },
    sceneFetches: () => fetches.filter((call) => call.url === root + "/" + projectFile),
  };
}

test("the live page passes WebWallGL a default 20 fps ceiling and whole values bounded to 5–60", async () => {
  const fallback = await liveWallpaperFrame();
  assert.equal(fallback.config.fps, 20, "a live URL without a stored choice gets the default");
  for (const [stored, expected] of [["5", 5], ["20", 20], ["30", 30], ["45", 45], ["60", 60], ["5.4", 5], ["12.6", 13], ["27.5", 28], ["0", 5], ["4.9", 5], ["-9", 5], ["60.4", 60], ["61", 60], ["999", 60]]) {
    const frame = await liveWallpaperFrame({ search: `?id=scn-cache&kind=scene&fps=${stored}` });
    assert.equal(frame.config.fps, expected, `fps=${stored} must reach the renderer as ${expected}`);
    assert.equal(frame.config.fit, "cover", "the ceiling does not change the other renderer options");
    assert.equal(frame.config.volume, 0);
    assert.equal(frame.config.renderDpr, 0);
    assert.equal(frame.config.webSandbox, "legacy");
  }
  for (const tail of ["fps=", "fps=%20%20", "fps=fast", "fps=NaN", "fps=Infinity", "fps=1e309", "fps=30fps"]) {
    const frame = await liveWallpaperFrame({ search: `?id=scn-cache&kind=scene&${tail}` });
    assert.equal(frame.config.fps, 20, `${tail} falls back to 20 rather than disabling the frame ceiling`);
  }
});

test("the live page accepts only the host's successful project document", async () => {
  for (const projectDocument of [{ file: "scene.pkg" }, { ok: false, result: { file: "scene.pkg" } }, { ok: true, result: null }]) {
    const frame = await liveWallpaperFrame({ projectDocument });
    await assert.rejects(() => frame.source.scenePkg(), /project\.json → malformed response/, JSON.stringify(projectDocument));
  }
});

test("live wallpaper keeps no raw project cache: repeated or changed reads go straight to the host with no-store", async () => {
  const frame = await liveWallpaperFrame();
  for (let index = 0; index < 2; index += 1) {
    assert.equal(Buffer.from(await frame.source.scenePkg()).toString("utf8"), "first scene bytes");
    assert.equal(frame.sceneFetches().length, index + 1, "each load reads scene.pkg afresh; no HTTP cache is used");
    const call = frame.sceneFetches()[index];
    assert.equal(call.options.cache, "no-store");
    assert.equal(call.options.headers, undefined, "raw reads carry no conditional validator");
  }
  frame.change("scene.pkg", "updated scene bytes");
  assert.equal(Buffer.from(await frame.source.scenePkg()).toString("utf8"), "updated scene bytes");
  assert.equal(frame.sceneFetches().length, 3);
  assert.ok(frame.fetches.every((call) => call.options.cache === "no-store"), "including the project document, no request may use an HTTP or Cache Storage copy");
  assert.equal(frame.window.caches, undefined, "WebWallGL gets no Cache Storage, so it cannot persist raw bytes or baked textures");
});

test("loose scene reads only within one load, discards raw bytes with the renderer object, and never writes to Cache Storage", async () => {
  const frame = await liveWallpaperFrame({ projectFile: "project.json" });
  const first = await frame.source.sceneDir();
  assert.equal(first.entry, "project.json");
  assert.equal(Buffer.from(await first.read("textures/a.tex")).toString("utf8"), "first texture bytes");
  assert.equal(Buffer.from(await first.read("textures/a.tex")).toString("utf8"), "first texture bytes");
  const textures = () => frame.fetches.filter((call) => call.url === frame.root + "/textures/a.tex");
  assert.equal(textures().length, 1, "only the in-flight sceneDir may reuse bytes it has already returned to WebWallGL");
  await frame.settle();
  assert.ok(frame.fetches.every((call) => call.options.cache === "no-store" && call.options.headers === undefined));

  frame.change("textures/a.tex", "updated texture bytes");
  const second = await frame.source.sceneDir();
  assert.equal(Buffer.from(await second.read("textures/a.tex")).toString("utf8"), "updated texture bytes", "a fresh renderer load reads current loose assets");
  assert.equal(textures().length, 2);

  assert.equal(await second.read("textures/missing.tex"), null);
  assert.equal(await second.read("../escape.txt"), null, "dot segments are dropped, so the request stays inside the project");
  assert.ok(frame.fetches.every((call) => !call.url.includes("..")), "no request ever escapes the project root");
  assert.equal(frame.window.caches, undefined, "loose textures and bakes stay in memory, with no Cache Storage to write to");
});

test("the live frame warms behind the preview and announces readiness only on WebWallGL's first frame", async () => {
  const frame = await liveWallpaperFrame();
  assert.equal(frame.attributes.get("data-state"), "warming");
  assert.deepEqual(frame.posted, []);
  assert.equal(Buffer.from(await frame.source.scenePkg()).toString("utf8"), "first scene bytes");
  await frame.settle();
  assert.equal(frame.attributes.get("data-state"), "warming");
  assert.deepEqual(frame.posted, [], "the document stays hidden behind the preview during loading and texture warm-up");

  frame.config.onReady();
  assert.equal(frame.attributes.get("data-state"), "ready");
  assert.deepEqual(frame.volumes, [0]);
  assert.deepEqual(frame.posted, [{ source: "se-wallpaper-live", status: "ready", id: "scn-cache", target: "http://127.0.0.1" }]);
  frame.config.onReady();
  assert.equal(frame.posted.length, 1, "readiness is announced once");
});

test("a renderer whose first frame arrives before createScene returns still becomes ready and settles once", async () => {
  const frame = await liveWallpaperFrame({ syncReady: true });
  assert.equal(frame.attributes.get("data-state"), "ready");
  assert.equal(frame.destroyed(), 0);
  assert.deepEqual(frame.volumes, [0]);
  assert.deepEqual(frame.posted, [{ source: "se-wallpaper-live", status: "ready", id: "scn-cache", target: "http://127.0.0.1" }]);
  await frame.source.scenePkg();
  await frame.settle();
  assert.deepEqual(frame.volumes, [0], "a settled renderer is not warmed again by load completion");
  assert.equal(frame.pausedCalls(), 0, "a visible frame is not paused");
});

test("a warmed live renderer rests paused behind a hidden window and resumes the same scene without reloading", async () => {
  const frame = await liveWallpaperFrame();
  assert.equal(Buffer.from(await frame.source.scenePkg()).toString("utf8"), "first scene bytes");
  const readsDuringWarmup = frame.fetches.length;

  frame.visibility("hidden");
  assert.equal(frame.pausedCalls(), 0, "a first frame still warming behind a closing window must be allowed to finish");
  frame.config.onReady();
  assert.equal(frame.attributes.get("data-state"), "ready");
  assert.equal(frame.pausedCalls(), 1, "once ready while hidden, the renderer sleeps instead of drawing unseen frames");
  assert.equal(frame.resumedCalls(), 0);
  assert.deepEqual(frame.posted.map((entry) => entry.status), ["ready"], "hiding is not a renderer failure");

  frame.visibility("hidden");
  assert.equal(frame.pausedCalls(), 1, "repeated hidden events do not pause twice");
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 1, "reopening resumes the very same warmed WebWallGL instance");
  assert.equal(frame.pausedCalls(), 1);
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 1, "repeated visible events do not resume twice");

  frame.visibility("hidden");
  assert.equal(frame.pausedCalls(), 2);
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 2);
  assert.equal(frame.destroyed(), 0, "hiding and showing never throws away the warmed renderer");
  assert.equal(frame.sceneFetches().length, 1);
  assert.equal(frame.fetches.length, readsDuringWarmup, "neither hiding nor reopening fetches the project or any asset again");
  assert.equal(frame.createdCalls(), 1, "no second WebWallGL scene is created to cover the pause");

  frame.config.onError(new Error("context lost while hidden"));
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 2, "a failed instance is never resumed");
  assert.equal(frame.destroyed(), 1);
  assert.deepEqual(frame.posted.map((entry) => entry.status), ["ready", "error"]);
});

test("battery commands pause and resume the same live renderer without releasing or reloading it", async () => {
  const frame = await liveWallpaperFrame();
  assert.equal(Buffer.from(await frame.source.scenePkg()).toString("utf8"), "first scene bytes");
  await frame.settle();
  const command = (status, overrides = {}) => frame.message({ source: "se-wallpaper-host", status, id: "scn-cache" }, overrides);
  command("pause", { origin: "http://evil.example" });
  command("pause", { source: { stranger: true } });
  frame.message({ source: "se-wallpaper-live", status: "pause", id: "scn-cache" });
  frame.message({ source: "se-wallpaper-host", status: "pause", id: "another-wallpaper" });
  frame.message({ source: "se-wallpaper-host", status: "other", id: "scn-cache" });
  assert.equal(frame.pausedCalls(), 0, "only a same-origin pause from the parent for this wallpaper counts");
  assert.equal(frame.destroyed(), 0);

  command("pause");
  assert.equal(frame.pausedCalls(), 0, "a battery pause received while warming waits for the first frame");
  frame.config.onReady();
  assert.equal(frame.attributes.get("data-state"), "ready");
  assert.equal(frame.pausedCalls(), 1, "once ready it sleeps instead of drawing on battery power");
  assert.equal(frame.resumedCalls(), 0);
  command("pause");
  assert.equal(frame.pausedCalls(), 1, "a repeated pause command does not pause twice");

  frame.visibility("hidden");
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 0, "a visible window stays paused while battery power remains");
  assert.equal(frame.pausedCalls(), 1);

  command("resume");
  assert.equal(frame.resumedCalls(), 1, "plugging in resumes the warmed instance");
  command("resume");
  assert.equal(frame.resumedCalls(), 1, "a repeated resume command does not resume twice");

  frame.visibility("hidden");
  assert.equal(frame.pausedCalls(), 2, "hiding still pauses the renderer independently");
  command("pause");
  frame.visibility("visible");
  assert.equal(frame.resumedCalls(), 1, "battery pause keeps it stopped when the window becomes visible");
  command("resume");
  assert.equal(frame.resumedCalls(), 2);
  assert.equal(frame.pausedCalls(), 2);

  assert.equal(frame.destroyed(), 0, "battery pause never destroys the renderer");
  assert.equal(frame.createdCalls(), 1, "no replacement renderer is created");
  assert.equal(frame.sceneFetches().length, 1, "the scene is not reloaded");
  assert.deepEqual(frame.posted.map((entry) => entry.status), ["ready"], "pause and resume are not renderer failures");
});

test("a failed renderer stays behind the preview and announces ready then error once, releasing its host", async () => {
  const refused = await liveWallpaperFrame({ refuseLoad: true });
  await refused.settle();
  await refused.settle();
  assert.equal(refused.attributes.get("data-state"), "error");
  assert.equal(refused.destroyed(), 1);
  assert.deepEqual(refused.posted, [{ source: "se-wallpaper-live", status: "error", id: "scn-cache", target: "http://127.0.0.1" }]);
  refused.config.onReady();
  assert.equal(refused.attributes.get("data-state"), "error", "a late onReady cannot revive a failed renderer");
  assert.equal(refused.posted.length, 1);

  const later = await liveWallpaperFrame();
  later.config.onReady();
  assert.equal(later.posted.length, 1);
  later.config.onError(new Error("context lost"));
  assert.equal(later.attributes.get("data-state"), "error");
  assert.equal(later.attributes.get("data-state"), "error");
  assert.equal(later.destroyed(), 1);
  assert.deepEqual(later.posted.map((entry) => entry.status), ["ready", "error"], "a renderer that fails after its first frame still releases the parent");
  later.config.onError(new Error("duplicate report"));
  assert.equal(later.destroyed(), 1, "a terminal renderer is destroyed only once");
  assert.equal(later.posted.length, 2);
});

test("a live path never steps outside the project, including through a symlink", async (t) => {
  const box = await projectBox();
  try {
    const route = wallpaperLiveRoutes["GET /wallpaper/live/:id/*"];
    for (const attempt of ["../outside.txt", "pages/../../outside.txt", "..\\outside.txt", "pages/%2e%2e/%2e%2e/outside.txt", "C:/Windows/win.ini"]) {
      await assert.rejects(async () => {
        const res = sink();
        await route(box.api, { headers: {}, params: { id: "we-web", "*": attempt } }, res, new URLSearchParams());
      }, (failure) => typeof failure.code === "string", JSON.stringify(attempt) + " must be refused");
    }
    try {
      await symlink(join(box.base, "outside.txt"), join(box.root, "escape.txt"));
    } catch (failure) {
      if (failure.code === "EPERM" || failure.code === "EACCES" || failure.code === "UNKNOWN") return t.skip("this machine cannot create symlinks for the test");
      throw failure;
    }
    await assert.rejects(async () => {
      const res = sink();
      await route(box.api, { headers: {}, params: { id: "we-web", "*": "escape.txt" } }, res, new URLSearchParams());
    }, (failure) => failure.code === "wallpaper-not-found");
  } finally {
    await box.cleanup();
  }
});

test("the real dispatcher hands path ids and wildcard entries to the live wallpaper routes", async () => {
  const box = await projectBox();
  const get = async (path) => {
    const res = sink();
    await handle(box.api, { method: "GET", url: "/session-navigator/api" + path, headers: {} }, res);
    return { status: res.statusCode, body: res.bytes().toString("utf8") };
  };
  try {
    const doc = await get("/wallpaper/live/we-web/project.json?type=video");
    assert.equal(doc.status, 200);
    assert.deepEqual(JSON.parse(doc.body), { ok: true, result: { title: "fixture", type: "web", file: "pages/main.html" } });

    const page = await get("/wallpaper/live/we-web/pages/main.html");
    assert.equal(page.status, 200);
    assert.equal(page.body, "<!doctype html><canvas id=\"scene\"></canvas>");

    const missing = await get("/wallpaper/live/not-a-live-id/project.json");
    assert.equal(missing.status, 404);
    assert.deepEqual(JSON.parse(missing.body), {
      ok: false,
      error: "这个 Wallpaper Engine 壁纸没有可动态渲染的网页或场景",
      code: "wallpaper-not-found",
    });
  } finally {
    await box.cleanup();
  }
});
