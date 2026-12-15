/**
 * The real launcher, with a tiny Node stand-in for Electron: a prewarm cancelled before spawning stays cancelled,
 * an immediate Open never starts a second renderer, and an Open that beats the hidden helper's socket handshake
 * still promotes that helper after it authenticates.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDetachedController } from "../src/detached/launcher.js";
import { API_PREFIX } from "../src/constants.js";
import { handle } from "../src/index.js";
import { createStartupEnhance } from "../src/host/startup-enhance.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait for an observable side effect instead of guessing how long a child process needs to start. */
async function waitFor(read, accept, timeout = 3000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for helper event; last value: ${JSON.stringify(value)}`);
    await sleep(10);
  }
}

/**
 * Borrowed-runtime layout: the launcher writes only the tiny wrapper into `appDir`, then starts this process's
 * own `node.exe` with the helper's inherited DSH_SE_* environment. The stand-in logs what it received.
 */
async function harness({ connectDelay = 0, exitImmediately = false, webPort = 12345 } = {}) {
  const root = await mkdtemp(join(tmpdir(), "se-launcher-"));
  const log = join(root, "helper-log.jsonl");
  const main = join(root, "helper.cjs");
  const appDir = join(root, "borrowed-app");
  const source = [
    'const fs = require("node:fs");',
    'const net = require("node:net");',
    `const log = ${JSON.stringify(log)};`,
    "const record = (event, extra = {}) => fs.appendFileSync(log, JSON.stringify({ event, pid: process.pid, prewarm: process.env.DSH_SE_PREWARM, retain: process.env.DSH_SE_RETAIN_WARM, ...extra }) + '\\n');",
    "record('boot');",
    exitImmediately ? "process.exit(7);" : "",
    `setTimeout(() => {`,
    "  const socket = net.createConnection(Number(process.env.DSH_SE_HELPER_PORT), '127.0.0.1', () => {",
    "    record('connected');",
    "    socket.write(JSON.stringify({ token: process.env.DSH_SE_HELPER_TOKEN }) + '\\n');",
    "  });",
    "  let buffer = '';",
    "  socket.setEncoding('utf8');",
    "  socket.on('data', (chunk) => {",
    "    buffer += chunk;",
    "    for (let at; (at = buffer.indexOf('\\n')) >= 0;) {",
    "      const message = JSON.parse(buffer.slice(0, at));",
    "      buffer = buffer.slice(at + 1);",
    "      record('message', { kind: message.type, enabled: message.enabled });",
    "      if (message.type === 'close') { socket.end(); process.exit(0); }",
    "    }",
    "  });",
    "  socket.on('error', () => process.exit(2));",
    `}, ${connectDelay});`,
  ].join("\n");
  await writeFile(main, source, "utf8");
  const lifecycle = [];
  const logs = [];
  const dataDir = join(root, "data");
  const controller = createDetachedController({
    dataDir,
    profileKey: dataDir,
    helperMain: main,
    runtime: async () => ({ ready: true, binary: process.execPath, appDir }),
    webPort: () => webPort,
    hardwareAcceleration: async () => true,
    onEvent: (event) => lifecycle.push(event),
    log: (level, message) => logs.push(`${level}: ${message}`),
  });
  const entries = async () => {
    try {
      return (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  return {
    controller,
    dataDir,
    lifecycle,
    logs,
    entries,
    async dispose() {
      controller.stop();
      await sleep(100);
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

/**
 * A second stand-in that models the real helper's lifecycle: a cold start shows itself after `showDelay` unless it is
 * a hidden warmup, `retain(false)` releases only a warmup or standby, and with `autoCloseMs` a visible window closes
 * itself like a user clicking X. `exitDelay` leaves a released helper alive for a moment so an Open can race it.
 */
async function lifecycleHarness(options = {}) {
  const { connectDelay = 0, showDelay = 60, autoCloseMs = null, exitDelay = 0, noticeDelayMs = 0, launchDelayMs = 0, crashAfterMs = null, webPort = 12345 } = options;
  const root = await mkdtemp(join(tmpdir(), "se-lifecycle-"));
  const log = join(root, "helper-log.jsonl");
  const main = join(root, "helper.cjs");
  const appDir = join(root, "borrowed-app");
  const source = [
    'const fs = require("node:fs");',
    'const net = require("node:net");',
    `const log = ${JSON.stringify(log)};`,
    `const options = ${JSON.stringify({ showDelay, autoCloseMs, exitDelay, noticeDelayMs, crashAfterMs })};`,
    'const NL = String.fromCharCode(10);',
    'const record = (event, extra = {}) => fs.appendFileSync(log, JSON.stringify({ event, pid: process.pid, prewarm: process.env.DSH_SE_PREWARM, retain: process.env.DSH_SE_RETAIN_WARM, ...extra }) + NL);',
    "record('boot');",
    'let phase = process.env.DSH_SE_PREWARM === "1" ? "warming" : "starting";',
    'let keepWarm = process.env.DSH_SE_RETAIN_WARM === "1";',
    'let control = null;',
    'let exiting = false;',
    'let shown = false;',
    'const send = (message) => { if (control && control.writable) control.write(JSON.stringify(message) + NL); };',
    'const quit = (why) => {',
    '  if (exiting) return;',
    '  exiting = true;',
    '  record("quitting", { why });',
    '  // Electron reports the window closed shortly before the process is gone; noticeDelayMs models that gap.',
    '  const notice = () => send({ type: "closed" });',
    '  if (options.noticeDelayMs > 0) setTimeout(notice, options.noticeDelayMs);',
    '  else notice();',
    '  setTimeout(() => process.exit(0), options.exitDelay);',
    '};',
    'const present = () => {',
    '  if (phase === "visible") return;',
    '  phase = "visible";',
    '  shown = true;',
    '  record("shown");',
    '  send({ type: "phase", phase });',
    '  if (options.autoCloseMs !== null) setTimeout(() => {',
    '    record("user-close");',
    '    if (keepWarm) { phase = "standby"; record("standby"); send({ type: "phase", phase }); }',
    '    else quit("user-close");',
    '  }, options.autoCloseMs);',
    '};',
    'if (phase === "starting") setTimeout(() => { if (phase === "starting") present(); }, options.showDelay);',
    'setTimeout(() => {',
    '  control = net.createConnection(Number(process.env.DSH_SE_HELPER_PORT), "127.0.0.1", () => {',
    '    record("connected");',
    '    control.write(JSON.stringify({ token: process.env.DSH_SE_HELPER_TOKEN }) + NL);',
    '    if (options.crashAfterMs !== null && phase === "warming") setTimeout(() => { record("crash"); process.exit(7); }, options.crashAfterMs);',
    '  });',
    '  let buffer = "";',
    '  control.setEncoding("utf8");',
    '  control.on("data", (chunk) => {',
    '    buffer += chunk;',
    '    for (let at; (at = buffer.indexOf(NL)) >= 0;) {',
    '      const message = JSON.parse(buffer.slice(0, at));',
    '      buffer = buffer.slice(at + 1);',
    '      record("message", { kind: message.type, enabled: message.enabled, phase });',
    '      if (message.type === "hello-ok") send({ type: "phase", phase });',
    '      else if (message.type === "focus") { record("focus"); present(); }',
    '      else if (message.type === "retain") {',
    '        keepWarm = message.enabled === true;',
    '        if (!keepWarm && (phase === "warming" || phase === "standby")) quit("released");',
    '      } else if (message.type === "close") quit("close");',
    '    }',
    '  });',
    '  control.on("error", () => {});',
    '}, options.connectDelay);',
  ].join('\n');
  await writeFile(main, source, "utf8");
  const lifecycle = [];
  const logs = [];
  const dataDir = join(root, "data");
  const controller = createDetachedController({
    dataDir,
    profileKey: dataDir,
    helperMain: main,
    runtime: async () => {
      if (launchDelayMs > 0) await sleep(launchDelayMs);
      return { ready: true, binary: process.execPath, appDir };
    },
    webPort: () => webPort,
    hardwareAcceleration: async () => true,
    onEvent: (event) => lifecycle.push(event),
    log: (level, message) => logs.push(`${level}: ${message}`),
  });
  const entries = async () => {
    try {
      return (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  return {
    controller,
    dataDir,
    lifecycle,
    logs,
    entries,
    async dispose() {
      controller.stop();
      await sleep(100);
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

test("a hidden warmup cancelled while its runtime is still being resolved never spawns", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let first = true;
  const root = await mkdtemp(join(tmpdir(), "se-launcher-gate-"));
  const main = join(root, "helper.cjs");
  const appDir = join(root, "borrowed-app");
  const booted = join(root, "booted");
  await writeFile(main, `require("node:fs").writeFileSync(${JSON.stringify(booted)}, "yes");`, "utf8");
  // Defer the first runtime read so the Host can revoke the opt-in while prewarm is genuinely in flight.
  const controller = createDetachedController({
    dataDir: join(root, "data"),
    helperMain: main,
    runtime: async () => {
      if (first) {
        first = false;
        await gate;
      }
      return { ready: true, binary: process.execPath, appDir };
    },
    webPort: () => 12345,
  });
  try {
    const prewarm = controller.prewarm();
    await sleep(10);
    assert.equal(controller.pendingWarmup, true, "an in-flight warmup is visible to the Host before a child exists");
    assert.equal(controller.running, false);
    controller.retain(false);
    release();
    const result = await prewarm;
    assert.equal(result.pid, null);
    assert.equal(typeof result.port, "number");
    assert.equal(controller.running, false);
    assert.equal(controller.pendingWarmup, false);
    assert.equal(await readFile(booted, "utf8").catch(() => null), null, "the cancelled prewarm spawned no helper");
  } finally {
    controller.stop();
    release();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("an immediate Open promotes an in-flight prewarm into one visible process", async () => {
  const h = await harness();
  try {
    const warm = h.controller.prewarm();
    const opened = h.controller.open({ lang: "en" });
    const [warmResult, openResult] = await Promise.all([warm, opened]);
    assert.equal(warmResult.pid, openResult.pid);
    assert.equal(h.controller.pendingWarmup, false);
    const boot = await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "boot"));
    const boots = boot.filter((entry) => entry.event === "boot");
    assert.equal(boots.length, 1, "one Open plus one prewarm is still one renderer");
    assert.equal(boots[0].prewarm, "0", "the promoted child starts visibly, not as a hidden warmup");
    assert.equal(boots[0].retain, "1");
    await waitFor(() => h.lifecycle, (lifecycle) => lifecycle.includes("hello"));
  } finally {
    await h.dispose();
  }
});
/**
 * Reviewer race: enhancement is off while the helper is still warming in plain sight of the Host, and an Open has
 * started preparing. retain(false) arrives before that Open can send focus. The helper is quitting, so Open must wait
 * for its exit and start a fresh visible window — never return the dying warm pid as a successful open.
 */
test("an Open still preparing waits out retain(false) instead of adopting the quitting warmup", async () => {
  const h = await lifecycleHarness({ launchDelayMs: 250, exitDelay: 400, noticeDelayMs: 350, autoCloseMs: 300 });
  try {
    const warm = await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "connected" && entry.pid === warm.pid));
    const opening = h.controller.open({ lang: "zh" });
    await sleep(30);
    h.controller.retain(false);
    const opened = await opening;
    assert.notEqual(opened.pid, warm.pid, "Open must not adopt the warmed helper released while it was preparing");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === opened.pid));
    const entries = await h.entries();
    assert.ok(entries.some((entry) => entry.event === "quitting" && entry.pid === warm.pid && entry.why === "released"));
    assert.equal(entries.some((entry) => entry.event === "shown" && entry.pid === warm.pid), false, "the released warmup never painted");
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.pid), [warm.pid, opened.pid]);
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.prewarm), ["1", "0"]);
    assert.throws(() => process.kill(warm.pid, 0), /ESRCH/);
    assert.equal(h.controller.running, true);
  } finally {
    await h.dispose();
  }
});

/** Plugin unload while the automatic warmup is still resolving the runtime must leave no child behind. */
test("stopping the controller during an in-flight warmup leaves no orphan helper", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let first = true;
  const root = await mkdtemp(join(tmpdir(), "se-launcher-stop-"));
  const main = join(root, "helper.cjs");
  const appDir = join(root, "borrowed-app");
  const booted = join(root, "booted");
  await writeFile(main, `require("node:fs").writeFileSync(${JSON.stringify(booted)}, "yes");`, "utf8");
  const controller = createDetachedController({
    dataDir: join(root, "data"),
    helperMain: main,
    runtime: async () => {
      if (first) {
        first = false;
        await gate;
      }
      return { ready: true, binary: process.execPath, appDir };
    },
    webPort: () => 12345,
  });
  try {
    const warming = controller.prewarm();
    await sleep(10);
    assert.equal(controller.pendingWarmup, true);
    controller.stop();
    release();
    const result = await warming;
    assert.equal(result.pid, null);
    assert.equal(controller.pendingWarmup, false);
    assert.equal(controller.running, false);
    await sleep(150);
    assert.equal(await readFile(booted, "utf8").catch(() => null), null, "stop() must cancel the launch before it spawns");
  } finally {
    controller.stop();
    release();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
/** POST through the real dispatcher, answering with the JSON envelope the GUI receives. */
async function postJson(api, path, payload) {
  const chunks = [];
  const headers = {};
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    flushHeaders() {
      res.headersSent = true;
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      res.writableEnded = true;
    },
    on() {
      return res;
    },
    once() {
      return res;
    },
    removeListener() {
      return res;
    },
  };
  const body = JSON.stringify(payload);
  const req = {
    url: API_PREFIX + path,
    method: "POST",
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body, "utf8");
    },
  };
  await handle(api, req, res);
  return { status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

async function postDetachedOpen(api, lang = "zh") {
  return postJson(api, "/detached/open", { lang });
}

/**
 * End-to-end old chain: wallpaper.startupEnhance is off, the GUI POSTs /detached/open, and the dispatcher's follow-up
 * sync releases preloading. The window being opened must still appear, stay open until the user closes it, and a
 * second cold Open must work just the same.
 */
test("with enhancement off, POST /detached/open is kept after the follow-up sync and repeated cold opens show", async () => {
  const h = await lifecycleHarness({ autoCloseMs: 300 });
  try {
    const enhance = createStartupEnhance({
      settings: { read: () => ({ wallpaper: { enabled: false, startupEnhance: false } }) },
      detached: h.controller,
    });
    const syncs = [];
    const api = {
      documents: { settings: { read: () => ({ wallpaper: { enabled: false, startupEnhance: false } }) } },
      component: { status: () => ({ phase: "ready" }) },
      detached: h.controller,
      get detachedOpen() {
        return h.controller.running;
      },
      get detachedPending() {
        return h.controller.pendingWarmup;
      },
      startupEnhance: {
        sync() {
          const pending = enhance.sync();
          syncs.push(pending);
          return pending;
        },
      },
      indexBuilder: { nudge() {} },
    };

    const first = await postDetachedOpen(api, "zh");
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.ok, true);
    assert.equal(first.json.result.open, true);
    assert.equal(syncs.length, 1, "the dispatcher asked startup enhancement to reconcile after the POST");
    await syncs[0];
    const firstPid = first.json.result.pid;
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === firstPid));
    let entries = await h.entries();
    const firstRetainOff = entries.findIndex((entry) => entry.pid === firstPid && entry.event === "message" && entry.kind === "retain" && entry.enabled === false);
    const firstShown = entries.findIndex((entry) => entry.pid === firstPid && entry.event === "shown");
    assert.ok(firstRetainOff >= 0, "the sync did release enhancement on the freshly opened helper");
    assert.ok(firstRetainOff < firstShown, "the release arrived before the first paint");
    assert.equal(entries.filter((entry) => entry.event === "quitting" && entry.pid === firstPid).length, 0, "the opening window was not mistaken for a releaseable warmup");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === firstPid && entry.why === "user-close"));
    await waitFor(() => h.controller.running, (running) => running === false);

    const second = await postDetachedOpen(api, "en");
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(syncs.length, 2);
    await syncs[1];
    const secondPid = second.json.result.pid;
    assert.notEqual(secondPid, firstPid, "the repeated Open cold-started a new helper");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === secondPid));
    entries = await h.entries();
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.pid), [firstPid, secondPid]);
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.prewarm), ["0", "0"]);
    assert.equal(entries.filter((entry) => entry.why === "released").length, 0, "neither visible window was quit as a released warmup");
    assert.equal(entries.filter((entry) => entry.event === "standby").length, 0, "enhancement off never parks a window in standby");
  } finally {
    await h.dispose();
  }
});

/**
 * A hidden warmup that crashes exits without a "closed" notice, so its old exit handler can settle while a new Open is
 * still resolving the runtime. That stale classification must not leave a retry behind that opens a ghost window later.
 */
test("a crashed hidden warmup settling during a fresh Open cannot schedule a third window", async () => {
  const h = await lifecycleHarness({ launchDelayMs: 250, crashAfterMs: 70, autoCloseMs: 180 });
  try {
    const warm = await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "crash" && entry.pid === warm.pid));
    await waitFor(() => h.controller.running, (running) => running === false);
    const opened = await h.controller.open({ lang: "zh" });
    assert.notEqual(opened.pid, warm.pid, "the Open started a fresh renderer instead of reusing the crashed pid");
    h.controller.retain(false);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === opened.pid));
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === opened.pid && entry.why === "user-close"));
    await waitFor(() => h.controller.running, (running) => running === false);
    await sleep(900);
    const entries = await h.entries();
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.pid), [warm.pid, opened.pid], "no ghost helper was spawned by the old exit");
    assert.deepEqual(entries.filter((entry) => entry.event === "boot").map((entry) => entry.prewarm), ["1", "0"]);
    assert.equal(entries.filter((entry) => entry.event === "shown").length, 1, "only the explicitly opened window ever painted");
    assert.equal(h.controller.running, false);
    assert.equal(h.controller.pendingWarmup, false);
  } finally {
    await h.dispose();
  }
});

test("an Open before the hidden helper's handshake is repeated as focus after authentication", async () => {
  const h = await harness({ connectDelay: 250 });
  try {
    await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "boot"));
    assert.deepEqual(h.lifecycle, [], "a hidden warmup never tells the panel a window is open");
    const opened = await h.controller.open({ lang: "zh" });
    assert.equal(opened.pid, h.controller.pid);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "message" && entry.kind === "focus"));
    const entries = await h.entries();
    const boots = entries.filter((entry) => entry.event === "boot");
    assert.equal(boots.length, 1);
    assert.equal(boots[0].prewarm, "1", "it was already spawned hidden before the Open arrived");
    assert.equal(entries.filter((entry) => entry.event === "message" && entry.kind === "focus").length, 1);
    assert.deepEqual(h.lifecycle, ["hello"], "the first explicit open announces exactly once");
  } finally {
    await h.dispose();
  }
});

test("a hidden prewarm waiting for its crash retry is still pending and cancellation stops that retry", async () => {
  const h = await harness({ exitImmediately: true });
  try {
    await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "boot"));
    await waitFor(() => h.controller.running, (running) => !running);
    assert.equal(h.controller.pendingWarmup, true, "the helper stays pending while its exit notice is being settled");
    h.controller.retain(false);
    assert.equal(h.controller.pendingWarmup, false, "a released retry is not a pending warmup");
    await sleep(1200);
    assert.equal((await h.entries()).filter((entry) => entry.event === "boot").length, 1, "the scheduled retry did not spawn");
  } finally {
    await h.dispose();
  }
});

/** The old on-demand chain: Open is followed by a Host reconcile that turns retention off. */
test("a cold Open kept after retain(false) still paints, survives, and exits on a real user close", async () => {
  const h = await lifecycleHarness({ autoCloseMs: 300 });
  try {
    const first = await h.controller.open({ lang: "zh" });
    assert.equal(typeof first.pid, "number");
    // This is what startup-enhance.reconcile does after every non-GET request when the switch is off.
    h.controller.retain(false);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === first.pid));
    let entries = await h.entries();
    const firstRetain = entries.find((entry) => entry.event === "message" && entry.kind === "retain" && entry.enabled === false);
    const firstShown = entries.find((entry) => entry.event === "shown" && entry.pid === first.pid);
    assert.ok(firstRetain, "the cold helper received retain(false)");
    assert.ok(entries.indexOf(firstRetain) < entries.indexOf(firstShown), "policy arrived before ready-to-show, yet the window still painted");
    assert.equal(entries.filter((entry) => entry.event === "quitting").length, 0, "retain(false) did not close the cold helper");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === first.pid && entry.why === "user-close"));
    await waitFor(() => h.controller.running, (running) => running === false);
    assert.ok(h.lifecycle.includes("closed"), "the panel was told the user closed the window");

    // Reopen after that real close: a fresh cold helper must go through exactly the same path.
    const second = await h.controller.open({ lang: "zh" });
    assert.equal(typeof second.pid, "number");
    assert.notEqual(second.pid, first.pid);
    h.controller.retain(false);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === second.pid));
    entries = await h.entries();
    assert.deepEqual(
      entries.filter((entry) => entry.event === "boot").map((entry) => entry.prewarm),
      ["0", "0"],
      "neither cold Open was spawned as a hidden warmup",
    );
    assert.equal(entries.filter((entry) => entry.event === "shown").length, 2);
    assert.equal(entries.filter((entry) => entry.event === "quitting" && entry.why === "released").length, 0);
  } finally {
    await h.dispose();
  }
});

/** Race (a): the Host revoked enhancement before the helper even connected, so a broadcast alone would be lost. */
test("a hidden warmup released before its first connection exits instead of lingering", async () => {
  const h = await lifecycleHarness({ connectDelay: 300 });
  try {
    const warm = await h.controller.prewarm();
    assert.equal(typeof warm.pid, "number");
    h.controller.retain(false);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === warm.pid && entry.why === "released"));
    await waitFor(() => h.controller.running, (running) => running === false);
    assert.equal(h.controller.pendingWarmup, false);
    await sleep(450);
    const entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "boot").length, 1);
    assert.equal(entries.filter((entry) => entry.event === "shown").length, 0, "a hidden warmup never paints itself");
    assert.throws(() => process.kill(warm.pid, 0), /ESRCH/, "the released helper process is really gone");
    assert.equal(h.controller.running, false);
  } finally {
    await h.dispose();
  }
});

/** Race (b): an Open arrives while a hidden helper has been told to quit but is still alive. */
test("an Open racing a released hidden helper waits for it and starts a fresh visible window", async () => {
  const h = await lifecycleHarness({ exitDelay: 400 });
  try {
    const warm = await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "message" && entry.kind === "retain" && entry.enabled === true));
    h.controller.retain(false);
    // Immediately, while the released helper is still in its exit delay, the user clicks Open.
    const opened = await h.controller.open({ lang: "en" });
    assert.notEqual(opened.pid, warm.pid, "the dying hidden helper was not reused for the Open");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === opened.pid));
    const entries = await h.entries();
    const boots = entries.filter((entry) => entry.event === "boot");
    assert.deepEqual(boots.map((entry) => entry.prewarm), ["1", "0"]);
    assert.equal(entries.filter((entry) => entry.event === "quitting" && entry.pid === warm.pid && entry.why === "released").length, 1);
    assert.equal(entries.filter((entry) => entry.event === "quitting" && entry.pid === opened.pid).length, 0);
    await waitFor(() => h.controller.running, (running) => running === true);
    assert.equal(h.controller.pid, opened.pid);
    await sleep(500);
    assert.equal(h.controller.running, true, "the old helper's exit did not clear or kill the new window");
    assert.equal(h.controller.pid, opened.pid);
    assert.throws(() => process.kill(warm.pid, 0), /ESRCH/);
    assert.doesNotThrow(() => process.kill(opened.pid, 0));
  } finally {
    await h.dispose();
  }
});

/** Enhancement on: warmup stays hidden, Open promotes the same renderer, and release finally lets standby exit. */
test("with retention on, prewarm stays hidden, Open reuses it, and retain(false) releases the standby", async () => {
  const h = await lifecycleHarness({ autoCloseMs: 200 });
  try {
    const warm = await h.controller.prewarm();
    assert.equal(typeof warm.pid, "number");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "message" && entry.kind === "retain" && entry.enabled === true));
    assert.deepEqual(h.lifecycle, [], "the hidden warmup never announces an open window");
    const opened = await h.controller.open({ lang: "zh" });
    assert.equal(opened.pid, warm.pid, "Open promoted the warmed helper instead of starting another");
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "shown" && entry.pid === warm.pid));
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "standby" && entry.pid === warm.pid));
    let entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "quitting").length, 0, "a user close in enhancement mode rests in standby");
    assert.equal(h.controller.running, true);
    assert.equal(h.controller.pendingWarmup, false, "a visible-then-standby window is not a pending warmup");
    h.controller.retain(false);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === warm.pid && entry.why === "released"));
    await waitFor(() => h.controller.running, (running) => running === false);
    entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "boot").length, 1);
  } finally {
    await h.dispose();
  }
});

test("the Chromium profile is keyed by the data directory, and stale profiles are swept", async () => {
  const h = await harness({ webPort: 51001 });
  try {
    const stale = join(h.dataDir, "detached", "chromium", "0123456789abcdef", "Cache", "data_0");
    await mkdir(join(stale, ".."), { recursive: true });
    await writeFile(stale, "old origin cache");
    const expected = createHash("sha256").update(h.dataDir).digest("hex").slice(0, 16);

    await h.controller.open({ lang: "zh" });

    assert.deepEqual(await readdir(join(h.dataDir, "detached", "chromium")), [expected], "the port does not change the profile name");
    await assert.rejects(readFile(stale), /ENOENT/, "the profile left by another key was swept");
  } finally {
    await h.dispose();
  }
});

test("close waits for a warmup that is still launching and keeps it from spawning behind the clear", async () => {
  const h = await lifecycleHarness({ launchDelayMs: 120 });
  try {
    const warming = h.controller.prewarm();
    await sleep(20);
    assert.equal(h.controller.running, false, "the helper has not spawned yet");
    assert.equal(h.controller.pendingWarmup, true);

    assert.equal(await h.controller.close(), true);
    const warm = await warming;
    assert.equal(warm.pid, null, "the in-flight warmup settled without spawning behind the clear");
    const entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "boot").length, 0);
    assert.equal(h.controller.running, false);
    assert.equal(h.controller.pendingWarmup, false);
    await sleep(1200);
    assert.equal((await h.entries()).filter((entry) => entry.event === "boot").length, 0, "nothing respawned after the clear");
  } finally {
    await h.dispose();
  }
});

test("close ends a helper that was spawned but had not authenticated yet", async () => {
  const h = await lifecycleHarness({ connectDelay: 300 });
  try {
    const warm = await h.controller.prewarm();
    assert.equal(typeof warm.pid, "number");
    assert.equal(await h.controller.close(), true);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "quitting" && entry.pid === warm.pid));
    await waitFor(() => h.controller.running, (running) => running === false);
    assert.equal(h.controller.pendingWarmup, false);
    assert.equal(h.controller.running, false);
    const entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "boot").length, 1);
    assert.equal(entries.filter((entry) => entry.event === "shown").length, 0);
  } finally {
    await h.dispose();
  }
});

test("close cancels a pending warmup retry so a crashed helper cannot return while caches are being removed", async () => {
  const h = await harness({ exitImmediately: true });
  try {
    await h.controller.prewarm();
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "boot"));
    await waitFor(() => h.controller.running, (running) => running === false);
    assert.equal(h.controller.pendingWarmup, true, "a retry is pending");

    assert.equal(await h.controller.close(), true);
    assert.equal(h.controller.pendingWarmup, false);
    await sleep(1200);
    assert.equal((await h.entries()).filter((entry) => entry.event === "boot").length, 1, "the scheduled retry never ran");
  } finally {
    await h.dispose();
  }
});

test("clearing with closeWindow ends the helper and removes its profile without the follow-up sync warming it again", async () => {
  const h = await lifecycleHarness();
  try {
    await mkdir(join(h.dataDir, "wallpaper"), { recursive: true });
    await writeFile(join(h.dataDir, "wallpaper", "wallpaper.jpg"), "jpg");
    const settings = { wallpaper: { enabled: true, startupEnhance: true, mode: "custom", custom: "wallpaper.jpg", customName: "wall" } };
    const api = {
      dataDir: h.dataDir,
      paths: { tmpDir: join(h.dataDir, ".tmp"), manifest: join(h.dataDir, "sessions-manifest.v1.json") },
      documents: {
        settings: { read: async () => settings, invalidate() {} },
        tree: { invalidate() {} },
        trash: { read: async () => ({ entries: {} }) },
      },
      reader: { invalidate() {}, forgetManifest() {} },
      component: { status: async () => ({ phase: "ready" }) },
      detached: h.controller,
      get detachedOpen() {
        return h.controller.running;
      },
      get detachedPending() {
        return h.controller.pendingWarmup;
      },
      indexBuilder: { nudge() {} },
    };
    const enhance = createStartupEnhance(api);
    const syncs = [];
    api.startupEnhance = {
      sync() {
        const pending = enhance.sync();
        syncs.push(pending);
        return pending;
      },
    };

    await api.startupEnhance.sync();
    assert.equal(syncs.length, 1);
    await waitFor(() => h.controller.running, (running) => running === true);
    await waitFor(h.entries, (entries) => entries.some((entry) => entry.event === "connected"));
    const profiles = join(h.dataDir, "detached", "chromium");
    const names = await readdir(profiles);
    assert.equal(names.length, 1, "the warmup prepared its profile");
    await writeFile(join(profiles, names[0], "Cache.bin"), "cached pixels");

    const response = await postJson(api, "/cache/clear", { closeWindow: true });
    assert.equal(response.status, 200, JSON.stringify(response.json));
    assert.equal(response.json.ok, true);
    const result = response.json.result;
    assert.equal(result.skipped.includes("window-open"), false, JSON.stringify(result));
    assert.equal(result.profile.removed, 1);
    assert.ok(result.profile.bytes > 0);
    assert.ok(result.caches.includes("detached-profile"));
    assert.equal(syncs.length, 1, "the explicit close-clear skipped the dispatcher's startup-enhancement sync");
    assert.equal(h.controller.running, false);
    assert.equal(h.controller.pendingWarmup, false);
    await assert.rejects(readdir(profiles), /ENOENT/, "the profile was removed after the helper exited");
    const entries = await h.entries();
    assert.equal(entries.filter((entry) => entry.event === "quitting" && entry.why === "close").length, 1);
    await sleep(1200);
    assert.equal((await h.entries()).filter((entry) => entry.event === "boot").length, 1, "the policy did not warm another helper behind the clear");
  } finally {
    await h.dispose();
  }
});
