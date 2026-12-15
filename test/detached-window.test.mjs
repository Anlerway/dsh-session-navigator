/**
 * The detached window: the page, the routes that serve it, and the shim standing in for DSH
 * while the panel's module mounts. The window used to carry its own 3.5k-line UI; it now runs
 * lib/client.js, so what is left to pin here is the seam — one UI, two surfaces.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(here(path), "utf8");

const SHIM = read("assets/detached/shim.js");
const PAGE = read("assets/detached/index.html");
const HOST = read("src/index.js");

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** A window with just enough of a document for the shim to run: no React, no real DOM, only `createElement`, `createRoot` and a container, so the harness can assert on *what* was rendered without rendering it. */
function harness(options = {}) {
  const calls = [];
  const rendered = [];
  const respond = options.respond ?? (() => ({ ok: true, result: {} }));

  async function fakeFetch(input, init) {
    const url = typeof input === "string" ? input : String(input?.url ?? "");
    const call = { url, method: String(init?.method ?? "GET").toUpperCase(), body: init?.body ?? null };
    calls.push(call);
    const answer = respond(call) ?? { ok: true, result: {} };
    return { ok: true, status: 200, json: async () => answer };
  }

  const root = { id: "root" };

  /** The least an element needs: somewhere to hang children, attributes and listeners — enough for the shim to build the caption buttons and for the test to click them. */
  const element = (tag) => {
    const node = {
      tag,
      id: "",
      className: "",
      type: "",
      dataset: {},
      children: [],
      attributes: {},
      listeners: {},
      textContent: "",
      appendChild(child) {
        node.children.push(child);
        if (child && child.id) byId.set(child.id, child);
        return child;
      },
      setAttribute(name, value) {
        node.attributes[name] = String(value);
      },
      addEventListener(type, handler) {
        (node.listeners[type] = node.listeners[type] ?? []).push(handler);
      },
      /** Fire a listener the way a user would. */
      click() {
        for (const handler of node.listeners.click ?? []) handler({ type: "click" });
      },
    };
    return node;
  };

  // The page's own chrome, as index.html ships it: the boot card and its line,
  // which the shim rewrites when the window is in English.
  const bootTitle = element("div");
  bootTitle.className = "boot-title";
  bootTitle.textContent = "会话资源管理器";
  const bootSub = element("div");
  bootSub.id = "boot-sub";
  bootSub.textContent = "正在启动…";

  const byId = new Map([
    ["root", root],
    ["boot-sub", bootSub],
  ]);
  const windowEvents = new Map();
  const documentEvents = new Map();
  const listen = (events) => (type, handler) => {
    if (!events.has(type)) events.set(type, []);
    events.get(type).push(handler);
  };
  const emit = (events, type) => {
    for (const handler of events.get(type) ?? []) handler({ type });
  };
  const body = element("body");
  const document = {
    body,
    visibilityState: "visible",
    documentElement: { style: { setProperty() {} }, setAttribute() {} },
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (selector) => (selector === ".boot-title" ? bootTitle : null),
    createElement: (tag) => element(tag),
    createElementNS: (_namespace, tag) => element(tag),
    addEventListener: listen(documentEvents),
  };

  // Children live in props, as they do in React — the shim renders one Fragment
  // over every slot registration, and the tests read that tree the React way.
  const React = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => {
      const merged = { ...(props ?? {}) };
      if (children.length === 1) merged.children = children[0];
      else if (children.length > 1) merged.children = children;
      return { type, props: merged };
    },
  };
  const ReactDOM = {
    createPortal: (element) => element,
    createRoot: (container) => ({ render: (element) => rendered.push({ container, element }) }),
  };

  // \`lang\` is how the Host tells the page which language to draw in (the window
  // cannot see DSH's switch), so a harness without it is a Chinese window.
  const window = { React, ReactDOM, fetch: fakeFetch, addEventListener: listen(windowEvents) };
  if (options.lang) {
    window.location = { href: "http://127.0.0.1:1234/session-navigator/api/ui?lang=" + options.lang };
  }
  window.se = {
    async window(action) {
      calls.push({ url: "/window", method: action, body: null });
      // The frame answers the caption's state question; anything else is void.
      return options.frame ? options.frame(action) : undefined;
    },
  };

  const run = new Function("window", "document", "setTimeout", "console", SHIM);
  run(window, document, setTimeout, { log() {}, warn() {}, error() {} });

  return {
    window,
    document,
    root,
    calls,
    rendered,
    bootTitle,
    bootSub,
    React,
    ReactDOM,
    emitWindow: (type) => emit(windowEvents, type),
    emitDocument: (type) => emit(documentEvents, type),
  };
}

/** A module shaped like lib/client.js: an `apply` that registers the footer slot and a panel store that starts closed. */
function fakeModule(options = {}) {
  const Component = function Panel() {
    return null;
  };
  const listeners = new Set();
  // Shaped like the real store: a close carries why it happened, and the
  // listener is told — that is the only thing that lets the window tell a
  // dismissal from the panel stepping aside.
  const store = {
    open: false,
    reason: "open",
    set(value, reason = "auto") {
      store.open = value;
      store.reason = value ? "open" : reason;
      for (const listener of [...listeners]) listener(store.reason);
    },
    toggle() {
      store.set(!store.open, "user");
    },
    getSnapshot() {
      return store.open;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const state = { ctx: null, Component, store };
  state.exports = {
    apply(ctx) {
      state.ctx = ctx;
      if (options.dictionary) ctx.locale.register("session-navigator", options.dictionary);
      ctx.slots.inject("sidebar.footer.action", () =>
        ctx.slots.register(
          { name: "sidebar.footer.action", id: "session-navigator-footer", order: 40 },
          Component,
        ),
      );
      if (options.late) {
        // The real client does this: the tree sidebar adds a second registration
        // on the same slot — the seat its header button portals into, which draws
        // nothing when there is no host header to sit in.
        ctx.slots.inject("sidebar.footer.action", () =>
          ctx.slots.register(
            { name: "sidebar.footer.action", id: "session-navigator-header-seat", order: options.lateOrder ?? 41 },
            options.late,
          ),
        );
      }
    },
    panelStore: store,
  };
  return state;
}

/** Boot the shim with a fake module, the way index.html does. */
function load(module, ctx) {
  ctx.window.__ModuleLoader__.load({
    id: "dsh-session-navigator",
    factory: (require) => {
      assert.equal(require("react"), ctx.React, "the factory gets the page's React");
      return module.exports;
    },
  });
  return module;
}

/** The first component the shim painted — the panel's own slot entry — with the props it was given; the window renders one Fragment over every registration, so the panel is its first child, not the root element itself. */
function panelOf(ctx) {
  return ctx.rendered[0].element.props.children[0];
}

// ── the page ──────────────────────────────────────────────────────────────

test("the window's page loads one UI, from the Host's own origin", () => {
  const scripts = [...PAGE.matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(scripts, [
    // The picture the window borrows from DSH's wallpaper plugin, painted
    // before React is even loaded so the boot splash sits on it.
    "/session-navigator/api/ui/wallpaper.js",
    "/session-navigator/api/ui/react.js",
    "/session-navigator/api/ui/react-dom.js",
    "/session-navigator/api/ui/shim.js",
    // The panel's own module: the window has no UI of its own any more.
    "/session-navigator/api/ui/client.js",
  ]);

  assert.ok(PAGE.includes('href="/session-navigator/api/ui/window.css"'), "the window stylesheet");
  // The tab and taskbar show the plugin's own folder mark, not a blank page.
  assert.ok(
    PAGE.includes('<link rel="icon" type="image/png" href="/session-navigator/api/ui/icon.png">'),
    "the window favicon",
  );
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(PAGE), "no inline script");

  // Same origin is what lets the module's own fetch() calls reach the API.
  assert.match(PAGE, /Content-Security-Policy/);
  assert.match(PAGE, /script-src 'self'/);
  assert.match(PAGE, /connect-src 'self'/);
});

test("the Host serves the page, its stylesheet, its shim and the panel's module", () => {
  for (const route of [
    "GET /ui",
    "GET /ui/window.css",
    "GET /ui/shim.js",
    "GET /ui/wallpaper.js",
    "GET /ui/client.js",
    "GET /ui/react.js",
    "GET /ui/react-dom.js",
    "GET /ui/icon.png",
    "GET /ui/ball-folder.png",
    "GET /ui/ball-deepseek.png",
    "GET /ui/ball-chatgpt.png",
    "GET /ui/ball-claude.png",
    "GET /ui/ball-grok.png",
  ]) {
    assert.ok(HOST.includes(`"${route}"`), `route ${route} is registered`);
  }

  for (const file of [
    "assets/detached/index.html",
    "assets/detached/window.css",
    "assets/detached/shim.js",
    "assets/detached/wallpaper.js",
    "lib/client.js",
    "assets/vendor/react.production.min.js",
    "assets/vendor/react-dom.production.min.js",
    "assets/icon.png",
    "assets/ball/folder.png",
    "assets/ball/deepseek.png",
    "assets/ball/chatgpt.png",
    "assets/ball/claude.png",
    "assets/ball/grok.png",
  ]) {
    assert.ok(existsSync(here(file)), `${file} exists`);
  }
});

// ── the platform ──────────────────────────────────────────────────────────

test("the shim answers what client.js asks the platform for", () => {
  const ctx = harness();
  const loader = ctx.window.__ModuleLoader__;
  assert.equal(typeof loader.load, "function");

  assert.equal(loader.require("react"), ctx.React);
  assert.equal(loader.require("react-dom").createPortal, ctx.ReactDOM.createPortal);
  // Anything else is a build that expects a module the window does not have.
  assert.throws(() => loader.require("lodash"), /no module "lodash"/);
});

test("booting renders the panel's own slot and opens it", () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);

  assert.equal(ctx.rendered.length, 1, "rendered once");
  assert.equal(ctx.rendered[0].container, ctx.root, "into #root");
  const tree = ctx.rendered[0].element;
  assert.equal(tree.type, ctx.React.Fragment, "one tree holding every registration");
  assert.equal(tree.props.children.length, 1, "one registration, one child");
  assert.equal(tree.props.children[0].type, module.Component, "the registered slot component");
  // The panel is an overlay in DSH; here it is the whole window, so it is open.
  assert.equal(module.store.getSnapshot(), true);
});

test("a second registration on the slot cannot displace the panel", () => {
  // The window went black this way once: the slot engine kept one entry per
  // name, so the late, drawing-nothing seat replaced the panel's own entry and
  // #root held an empty tree. DSH renders every registration; so does this.
  const ctx = harness();
  const seat = function HeaderSeat() {
    return null;
  };
  const module = load(fakeModule({ late: seat }), ctx);
  const children = ctx.rendered[0].element.props.children;
  assert.equal(children.length, 2, "both registrations render");
  assert.equal(children[0].type, module.Component, "the panel's entry keeps its place");
  assert.equal(children[1].type, seat, "the seat renders after it");
});

test("the window paints a slot in the order the registrations asked for", () => {
  const ctx = harness();
  const first = function First() {
    return null;
  };
  const module = load(fakeModule({ late: first, lateOrder: 10 }), ctx);
  const children = ctx.rendered[0].element.props.children;
  assert.deepEqual(children.map((child) => child.type), [first, module.Component]);
});

test("the window translates with the dictionary the module registers", () => {
  const ctx = harness();
  load(
    fakeModule({
      dictionary: { zh: { footerLabel: "会话资源管理器", count: "{n} 个会话" }, en: { footerLabel: "Sessions" } },
    }),
    ctx,
  );

  const t = panelOf(ctx).props.t;
  assert.equal(t("footerLabel"), "会话资源管理器");
  assert.equal(t("count", { n: 3 }), "3 个会话");
  // An unknown key is its own name rather than "undefined" on screen.
  assert.equal(t("missing"), "missing");
});

test("a panel close the user asked for closes the window", async () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);

  module.store.set(false, "user");
  await tick();

  const closes = ctx.calls.filter((call) => call.url === "/window" && call.method === "close");
  assert.equal(closes.length, 1, "the frame was asked to close, once");

  module.store.set(false, "user");
  await tick();
  assert.equal(ctx.calls.filter((call) => call.method === "close").length, 1, "and only once");
});

test("a panel close the code performed leaves the window standing", async () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);

  // Open in DSH, a new draft, moving out to the window: the panel steps aside
  // for a view it would cover. That is an overlay concern, and in a window it
  // would mean the window vanishing the instant a session was opened.
  module.store.set(false);
  await tick();

  assert.equal(ctx.calls.filter((call) => call.method === "close").length, 0, "the frame was left alone");
  assert.equal(module.store.getSnapshot(), true, "and the panel is back on screen");
});

// ── the caption ───────────────────────────────────────────────────────────

/** The caption bar the shim mounts, or undefined if it did not. */
const caption = (ctx) => ctx.document.getElementById("se-caption");

test("the window draws its own caption buttons", () => {
  const ctx = harness();
  load(fakeModule(), ctx);

  const bar = caption(ctx);
  assert.ok(bar, "the bar is mounted on the body");
  assert.ok(ctx.document.body.children.includes(bar), "on the body, not somewhere else");

  const buttons = bar.children;
  assert.deepEqual(
    buttons.map((button) => button.dataset.caption),
    ["minimize", "maximize", "close"],
    "minimise, maximise, close — in that order",
  );
  assert.deepEqual(
    buttons.map((button) => button.attributes["aria-label"]),
    ["最小化", "最大化", "关闭"],
    "each button is labelled for a screen reader",
  );
  assert.equal(buttons[2].className, "se-caption-btn se-caption-close", "the close button is the red one");
  // Each icon is a 16-grid SVG stroked in the current colour, so it follows the theme.
  const icon = buttons[0].children[0];
  assert.equal(icon.tag, "svg");
  assert.equal(icon.attributes.fill, "none");
  assert.equal(icon.attributes.stroke, "currentColor");
});

test("the caption buttons fill the titlebar, so they read as its buttons and not a widget", () => {
  const css = read("assets/detached/window.css");
  const panel = read("assets/panel.css");
  /** One rule's declarations, by its exact selector (first match). */
  const ruleOf = (source, selector) => {
    const at = source.indexOf(selector);
    assert.notEqual(at, -1, "no rule for " + selector);
    return source.slice(at, source.indexOf("}", at));
  };
  const strip = ruleOf(css, ".se-caption {");
  const button = ruleOf(css, ".se-caption-btn {");
  // The row they sit on is 40 px (assets/panel.css), and the buttons are the
  // whole cell: 46×40, square, so a hover paints the strip like a caption.
  assert.match(ruleOf(panel, ".se-shell .titlebar{"), /height:40px/, "the strip the buttons sit on");
  assert.match(strip, /height:\s*40px/, "the caption bar is exactly that tall");
  assert.match(strip, /align-items:\s*stretch/, "and the buttons stretch to it");
  assert.match(button, /height:\s*100%/, "no band of wallpaper above or below the glyph");
  assert.match(button, /width:\s*46px/);
  assert.match(button, /border-radius:\s*0/, "one square cell, the way a system caption is");
  assert.match(ruleOf(css, ".se-shell .titlebar {"), /padding-right:\s*138px/, "three 46 px cells, so the tabs stop exactly where they start");
  // The floating panel is fixed to the whole window, so its auto margins centre
  // it in space the DSH chrome already owns. The safe top follows the clearance edge
  // a maximized card starts at (overlay edge as fallback), so none of them cover the chrome.
  // .se-shell appears twice (theme tokens, then geometry); the fixed box is the one
  // whose height this is about.
  const shellAt = panel.search(/\.se-shell\{\s*position:\s*fixed/);
  assert.notEqual(shellAt, -1, "the floating shell is a fixed box");
  const shell = panel.slice(shellAt, panel.indexOf("}", shellAt));
  assert.match(shell, /--dsh-frame-top-clearance/, "the safe top follows the edge maximized cards use, not the viewport");
  assert.match(shell, /--se-safe-top:\s*var\(--dsh-frame-top-clearance, max\(24px, var\(--dsh-frame-overlay-top, 24px\)\)\)/);
  assert.match(shell, /inset:\s*var\(--se-safe-top\) 0 0/);
  assert.match(shell, /max-height:\s*calc\(100vh - var\(--se-safe-top\) - 8px\)/);
});

test("each caption button drives the frame", async () => {
  const ctx = harness();
  load(fakeModule(), ctx);
  const buttons = caption(ctx).children;
  const actions = () => ctx.calls.filter((call) => call.url === "/window").map((call) => call.method);

  buttons[0].click();
  buttons[1].click();
  await tick();
  assert.deepEqual(actions().filter((name) => name !== "state"), ["minimize", "maximize"]);

  // The close button takes the same path as the panel's own close: asked once.
  buttons[2].click();
  buttons[2].click();
  await tick();
  assert.equal(actions().filter((name) => name === "close").length, 1, "asked once, not twice");
});

test("the caption close works again after the warmed window returns", async () => {
  const ctx = harness();
  load(fakeModule(), ctx);
  const close = caption(ctx).children[2];
  const closes = () => ctx.calls.filter((call) => call.method === "close").length;

  close.click();
  await tick();
  assert.equal(closes(), 1);

  ctx.document.visibilityState = "hidden";
  ctx.emitDocument("visibilitychange");
  ctx.document.visibilityState = "visible";
  ctx.emitDocument("visibilitychange");
  close.click();
  await tick();
  assert.equal(closes(), 2, "visibility returning re-arms the caption");

  ctx.document.visibilityState = "hidden";
  ctx.emitDocument("visibilitychange");
  ctx.document.visibilityState = "visible";
  ctx.emitWindow("focus");
  close.click();
  await tick();
  assert.equal(closes(), 3, "focus on the shown window re-arms it too");
});

test("a panel dismissed by the user reopens for another close after standby", async () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);
  const closes = () => ctx.calls.filter((call) => call.method === "close").length;

  module.store.set(false, "user");
  await tick();
  assert.equal(closes(), 1);
  assert.equal(module.store.getSnapshot(), false);

  ctx.document.visibilityState = "hidden";
  ctx.emitDocument("visibilitychange");
  ctx.document.visibilityState = "visible";
  ctx.emitDocument("visibilitychange");
  assert.equal(module.store.getSnapshot(), true, "the restored window shows its panel again");

  caption(ctx).children[2].click();
  await tick();
  assert.equal(closes(), 2, "and its caption can dismiss the window again");
});

test("booting asks the frame whether it is maximised", async () => {
  const ctx = harness({ frame: (action) => (action === "state" ? { maximized: true } : undefined) });
  load(fakeModule(), ctx);
  await tick();

  const toggle = caption(ctx).children.find((button) => button.dataset.caption === "maximize");
  assert.equal(toggle.attributes.title, "还原", "a maximised window offers to restore");
  assert.equal(toggle.attributes["aria-label"], "还原");

  toggle.click();
  await tick();
});

test("a window without the bridge stays a plain page", () => {
  const ctx = harness();
  delete ctx.window.se;
  load(fakeModule(), ctx);

  assert.equal(caption(ctx), null, "no bridge, no buttons to point at nothing");
  assert.equal(ctx.rendered.length, 1, "and the panel still rendered");
  assert.ok(panelOf(ctx), "with the panel itself as its first entry");
});

// ── navigation and theme ──────────────────────────────────────────────────

test("opening a session asks the Host's command bus, once per click", async () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);
  const workspace = module.ctx.get("uiWorkspace");
  assert.ok(workspace, "the window has a uiWorkspace");

  workspace.openSession("session-a");
  await tick();

  const sent = ctx.calls.filter((call) => call.url.endsWith("/bridge/commands"));
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0].body), { kind: "open-session", payload: { sessionId: "session-a" } });

  // The window subscribes to the same bus, so it hears its own command and would
  // ask again — forever. The echo is dropped.
  workspace.openSession("session-a");
  await tick();
  assert.equal(ctx.calls.filter((call) => call.url.endsWith("/bridge/commands")).length, 1);
});

test("starting a session without a workspace asks for a plain new session", async () => {
  const ctx = harness();
  const module = load(fakeModule(), ctx);

  module.ctx.get("uiWorkspace").startSession(undefined);
  await tick();

  const sent = ctx.calls.filter((call) => call.url.endsWith("/bridge/commands"));
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0].body), { kind: "new-session", payload: {} });
});

test("the window never reports its own palette", async () => {
  const ctx = harness();
  const before = ctx.calls.filter((call) => call.method === "POST").length;

  // client.js posts the tokens it reads out of its own shell; in the window that
  // reading is circular and would overwrite the real palette with an empty one.
  const answer = await ctx.window.fetch("/session-navigator/api/theme", { method: "POST", body: "{}" });
  assert.equal((await answer.json()).ok, true, "it still resolves like a real response");
  assert.equal(ctx.calls.filter((call) => call.method === "POST").length, before, "nothing left the window");

  // Reading the palette is how the window gets its colours, so that still works.
  await ctx.window.fetch("/session-navigator/api/theme");
  assert.ok(ctx.calls.some((call) => call.url.endsWith("/theme") && call.method === "GET"));
});

// ── language ────────────────────────────────────────────────────────────────────
// The window is its own process: it cannot observe DSH's language switch, so the
// Host says which language to draw in when it loads the page (?lang=), and
// reloads the page when the panel's language changes. Everything below pins that
// one seam, because a window stuck in Chinese is invisible from inside DSH.

/** The two dictionaries the panel registers, shaped like the settings page's. */
const DICTIONARIES = {
  zh: { langCode: "zh", footerLabel: "会话资源管理器", count: "{n} 个会话" },
  en: { langCode: "en", footerLabel: "Session Navigator" },
};

test("the window draws in the language the Host asked for", () => {
  const ctx = harness({ lang: "en" });
  const module = load(fakeModule({ dictionary: DICTIONARIES }), ctx);

  const t = panelOf(ctx).props.t;
  assert.equal(module.ctx.locale.language(), "en", "the platform reports English");
  assert.equal(module.ctx.locale.current(), "en");
  assert.equal(t("langCode"), "en", "which is how the panel itself finds out");
  assert.equal(t("footerLabel"), "Session Navigator");

  // A key the English dictionary does not carry falls back to Chinese: a label
  // in the wrong language beats a raw key on a button.
  assert.equal(t("count", { n: 3 }), "3 个会话");
  assert.equal(t("missing"), "missing", "and a key neither carries is its own name");
});

test("without a language in the URL the window is 中文", () => {
  const ctx = harness();
  const module = load(fakeModule({ dictionary: DICTIONARIES }), ctx);

  const t = panelOf(ctx).props.t;
  assert.equal(module.ctx.locale.language(), "zh");
  assert.equal(t("footerLabel"), "会话资源管理器");
  assert.equal(ctx.bootTitle.textContent, "会话资源管理器", "the boot card is left alone");
  assert.equal(ctx.bootSub.textContent, "正在启动…");
});

test("an English window rewrites the page's own chrome", () => {
  const ctx = harness({ lang: "en" });
  load(fakeModule({ dictionary: DICTIONARIES }), ctx);

  // index.html is authored in Chinese and parsed before any script runs, so the
  // shim is the only thing that can change what the first frame says.
  assert.equal(ctx.document.title, "Session Navigator");
  assert.equal(ctx.document.documentElement.lang, "en");
  assert.equal(ctx.bootTitle.textContent, "Session Navigator");
  assert.equal(ctx.bootSub.textContent, "Starting…");
});

test("the caption speaks the window's language too", async () => {
  const ctx = harness({ lang: "en", frame: (action) => (action === "state" ? { maximized: true } : undefined) });
  load(fakeModule({ dictionary: DICTIONARIES }), ctx);
  await tick();

  const buttons = caption(ctx).children;
  // The frame answered "maximised", so the toggle offers to restore — labelled,
  // not just glyphed, and in English like the rest of the window.
  assert.deepEqual(
    buttons.map((button) => button.attributes["aria-label"]),
    ["Minimize", "Restore", "Close"],
  );
  assert.equal(buttons[1].attributes.title, "Restore");
});

test("a failure before the panel loads is reported in the window's language", () => {
  const ctx = harness({ lang: "en" });
  // A factory that throws is the earliest thing that can go wrong: React is up,
  // the panel is not.
  assert.throws(() => {
    ctx.window.__ModuleLoader__.load({
      id: "broken",
      factory: () => {
        throw new Error("boom");
      },
    });
  }, /boom/);
  assert.equal(ctx.bootSub.textContent, "The panel failed to load.");
});

// ── the language's way to the window ───────────────────────────────────────
// Three files have to agree on one string, and a break in the chain is silent
// (the window simply keeps the default), so each hop is pinned.

test("the Host answers the panel's language with a window in it", () => {
  assert.match(
    HOST,
    /"POST \/detached\/open": async \(api, req\) => \{[\s\S]*api\.detached\.open\(\{ lang: normalizeLang\(req\.body\?\.lang\) \|\| "zh" \}\)/,
    "the route normalizes the language off the request, and opens in 中文 when it names none",
  );
  assert.match(HOST, /import \{ normalizeLang \} from "\.\/lang\.js"/, "against the one list of languages");
});

test("the controller passes the language to the helper, and to a window already open", () => {
  const launcher = read("src/detached/launcher.js");
  assert.match(launcher, /DSH_SE_LANG: lang/, "the helper learns it from the environment");
  assert.match(launcher, /async open\(request = \{\}\)/, "open carries the request");
  // A window that is already on screen keeps the dictionary it loaded: the only
  // way to change it is a reload, so the controller has to say so.
  assert.match(launcher, /broadcast\(\{ type: "lang", lang \}\)/, "an open window is told to reload");
});

test("the helper puts the language in the page's URL, and reloads on a switch", () => {
  const main = read("src/detached/main.cjs");
  assert.match(main, /normalizeLang\(process\.env\.DSH_SE_LANG\) \|\| "zh"/, "the helper starts in the language it was spawned with");
  assert.match(main, new RegExp("\\?lang=\\$\\{pageLang\\}"), "and tells the page");
  assert.match(main, /message\.type === "lang"/, "a later switch arrives as a control message");
  assert.match(main, /win\.loadURL\(url\)/, "which reloads the page");
});

test("the helper keeps hardware acceleration unless the profile turns it off", () => {
  const main = read("src/detached/main.cjs");
  assert.match(main, /const DISABLE_GPU = process\.env\.DSH_SE_DISABLE_GPU === "1"/, "one environment switch decides");
  assert.match(main, /if \(DISABLE_GPU\) app\.disableHardwareAcceleration\?\.\(\);/, "the old unconditional call is now the escape hatch");
  assert.doesNotMatch(main, /^app\.disableHardwareAcceleration/m, "the window does not opt out of the GPU by default");
  assert.match(main, /app\.commandLine\.appendSwitch\("enable-gpu-rasterization"\)/, "rasterisation is asked for explicitly");
  assert.match(main, /app\.commandLine\.appendSwitch\("ignore-gpu-blocklist"\)/, "a virtual GPU is not forced back to software by the blocklist");
  assert.match(main, /details\?\.type === "GPU"/, "a dead GPU process is reported once");
});

test("the GPU switch is read before spawn, and a refused GPU is remembered", () => {
  const launcher = read("src/detached/launcher.js");
  const host = read("src/index.js");
  const main = read("src/detached/main.cjs");

  assert.match(launcher, /options\.hardwareAcceleration\(\)/, "the launcher asks settings, not the environment alone");
  assert.ok(
    launcher.indexOf("await options.hardwareAcceleration()") < launcher.indexOf("spawn(runtime.binary"),
    "the answer has to arrive before Electron starts: hardware acceleration cannot be disabled later",
  );
  assert.match(launcher, /else env\.DSH_SE_DISABLE_GPU = "1"/, "off means the helper is spawned with the escape hatch set");
  assert.match(launcher, /message\?\.type === "gpu"/, "the helper's report arrives on the control channel");
  assert.match(launcher, /options\.onGpu\(message\)/, "and is handed to the Host");
  assert.match(host, /hardwareAcceleration: async \(\) => normalizeSettings/, "the Host reads the switch for each launch");
  assert.match(host, /onGpu: \(report\) =>/, "and subscribes to the refusal");
  assert.match(host, /mergeSettings\(draft, \{ shell: \{ window: \{ gpu: false \} \} \}\)/, "the fallback is written as a normal settings patch");
  assert.match(main, /if \(!gpuUsable\(status\)\)/, "the helper judges the feature status it actually got");
  assert.match(main, /reportGpu\("feature-status", status\)/, "and reports it");
  assert.match(main, /if \(!controlReady\) return;/, "the report waits for the handshake instead of looking unauthenticated");
  assert.match(main, /message\.type === "hello-ok"/, "the queued report leaves once the Host says hello");
  assert.match(main, /if \(!quitting\) reportGpu/, "a GPU process torn down on quit is not a driver failure");
});

test("the panel tells the Host which language it is drawing in", () => {
  const client = read("lib/client.js");
  assert.match(client, /function uiLang\(\)/, "one place answers the question");
  assert.match(client, /normalizeLang\(bound\("langCode"\)\)/, "by asking the bound translator, not a second API");
  // Every entry point that can open the window has to say it: a reveal from the
  // sidebar opens the window on a page that never rendered the panel.
  const opens = [...client.matchAll(/apiSend\("POST", "\/detached\/open", (\{[^}]*\})/g)].map((match) => match[1]);
  // Default open mode, the shortcut, the panel's button, the installer's "open now",
  // and a reveal from the sidebar.
  assert.equal(opens.length, 5, "five places open the window");
  for (const args of opens) assert.match(args, /lang: uiLang\(\)/, "open-window call carries the language: " + args);
});

test("the two commands that must answer with the panel shut live at the plugin root", () => {
  const client = read("lib/client.js");
  assert.match(client, /const GLOBAL_KEYS = \["panel\.open", "session\.detach"\]/, "one list names them");
  assert.match(client, /ctx\.effect\?\.\(\(\) => installGlobalKeymap\(\)/, "installed once per page, not per mount");
  // The panel still draws the button and still runs open-in-detached-window from it; what
  // it no longer owns is the *key* — its listener unmounts with the panel, which
  // is exactly why Shift+D only answered while the panel was open.
  assert.doesNotMatch(client, /"session\.detach": \(\) => openDetachedWindowRef/, "the panel does not dispatch it any more");
});

// ── a borrowed runtime ─────────────────────────────────────────────────────
// The window may be started from another plugin's Electron. That tree must not
// be written to, so the app is this plugin's and travels as an argument.

test("a borrowed runtime is started with this plugin's app path, an owned one without", () => {
  const launcher = read("src/detached/launcher.js");
  // The app is refreshed in our own directory for a borrow …
  assert.match(launcher, /if \(runtime\.appDir\) await writeHelperApp\(runtime\.appDir\);/, "a borrow writes the app outside the borrowed tree");
  // … and inside the runtime for an install we own.
  assert.match(launcher, /else await installHelperApp\(dirname\(runtime\.binary\)\);/, "an owned runtime keeps the app at resources/app");
  // Electron runs a directory given as its first argument as the app, which is
  // how a borrowed runtime never needs a resources/app of ours.
  // The template literal's own backtick is built at runtime so this test file
  // stays free of a stray one.
  const bt = String.fromCharCode(96);
  assert.match(
    launcher,
    new RegExp("runtime\\.appDir\\s*\\n?\\s*\\? \\[runtime\\.appDir, " + bt + "--user-data-dir=\\$\\{userData\\}" + bt + "\\]"),
    "the borrowed binary gets the app directory first",
  );
  assert.match(launcher, new RegExp(": \\[" + bt + "--user-data-dir=\\$\\{userData\\}" + bt + "\\];"), "an owned runtime gets no path argument");
});

test("the Host hands the launcher the borrowed app directory and the borrow record", async () => {
  const host = read("src/index.js");
  assert.match(host, /appDir: status\.borrowed \? component\.paths\.helperApp : null/, "the runtime thunk names the app directory");
  assert.match(host, /"GET \/component\/scan": async \(api\) => api\.component\.scan\(\{ home: dshHome\(\) \}\)/, "the scan route reads DSH's home on the Host, never in the page");
  // The status used to be a `case` in the Host's switch; the mapping is a table
  // in src/errors.js now, so the fact is asked of the function that reads it
  // instead of grepping the shape the table no longer has.
  const { statusFor } = await import("../src/index.js");
  assert.equal(statusFor("component-borrow-invalid"), 400, "a refused borrow is a bad request, not a server error");
});

test("the scan route resolves DSH's home itself, instead of asking the page for it", async () => {
  // The route's own api object is this plugin's, not the kernel's: it carries
  // services, never a home path. Reading one there threw "api.dshHome is not a
  // function" the moment the page asked to scan, so the home is resolved on the
  // Host — the same rule every other route follows.
  const { ROUTES } = await import("../src/index.js");
  const handler = ROUTES["GET /component/scan"];
  assert.equal(typeof handler, "function", "the route is registered");

  let seen = null;
  const scan = (input) => {
    seen = input;
    return { home: input.home, candidates: [], current: { phase: "absent" } };
  };
  const answer = await handler({ component: { scan } }, {});

  assert.equal(typeof seen.home, "string", "a home path reaches the manager");
  assert.ok(seen.home.length > 0, "and it is not empty");
  assert.equal(answer.home, seen.home, "the page is told which tree was scanned");
});

// ── the helper's own Chromium profile ──────────────────────────────────────
// One directory per profile key, named after the hash of that key. A key that
// changes leaves its cache behind under a name nothing will open again, so the
// launch that knows the current key sweeps the rest.

test("a launch sweeps the profiles an earlier key left", async () => {
  const { sweepStaleProfiles } = await import("../src/detached/launcher.js");
  const root = mkdtempSync(join(tmpdir(), "se-profiles-"));
  try {
    for (const name of ["a8ae9bd0cc051c3f", "54a6e035250e91c5", "0123456789abcdef", "not-a-profile"]) {
      mkdirSync(join(root, name, "Cache"), { recursive: true });
    }
    assert.equal(await sweepStaleProfiles(root, "a8ae9bd0cc051c3f"), 2, "every hex profile but the current one goes");
    assert.deepEqual(readdirSync(root).sort(), ["a8ae9bd0cc051c3f", "not-a-profile"], "the current one and the stranger stay");
    assert.equal(await sweepStaleProfiles(join(root, "missing"), "a8ae9bd0cc051c3f"), 0, "a first launch has nothing to sweep");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the sweep runs before the helper exists", () => {
  const launcher = read("src/detached/launcher.js");
  assert.match(launcher, /await sweepStaleProfiles\(dirname\(userData\), basename\(userData\)\)/, "the launch that knows the key sweeps its siblings");
  assert.ok(
    launcher.indexOf("sweepStaleProfiles(dirname(userData)") < launcher.indexOf("spawn(runtime.binary"),
    "and does it before the process is started",
  );
});
