/**
 * Transient sidebar notices and status-bar errors: a stateful hook runtime proves the three-second
 * lifetime, restart on repeated writes, clearing and unmount cancellation; the shipped stylesheet
 * keeps both the status chip and the native sidebar hint in the theme accent instead of danger red.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadClientBundle } from "./support/client-bundle.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

/** Minimal hooks runtime: latest state cells, dependency-checked effects with cleanup, synchronous redraw. */
function createHookRuntime() {
  const states = [];
  const callbacks = [];
  const effects = new Map();
  let cursor = 0;
  let tree = null;
  let queued = [];
  let rendering = false;
  let renders = 0;
  const same = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

  function draw() {
    cursor = 0;
    rendering = true;
    renders += 1;
    try {
      tree();
    } finally {
      rendering = false;
    }
    const run = queued;
    queued = [];
    for (const item of run) {
      effects.get(item.index)?.cleanup?.();
      const cleanup = item.create();
      effects.set(item.index, { deps: item.deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
    }
  }

  function setAt(index, action) {
    const next = typeof action === "function" ? action(states[index]) : action;
    if (Object.is(states[index], next)) return;
    states[index] = next;
    if (!rendering) draw();
  }

  const React = {
    Component: class {},
    Fragment: Symbol("Fragment"),
    memo: (type) => type,
    createElement: () => ({}),
    createPortal: (node) => node,
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (action) => setAt(index, action)];
    },
    useCallback(fn, deps) {
      const index = cursor++;
      if (callbacks[index] && same(callbacks[index].deps, deps)) return callbacks[index].fn;
      callbacks[index] = { fn, deps };
      return fn;
    },
    useEffect(create, deps) {
      const index = cursor++;
      if (effects.has(index) && same(effects.get(index).deps, deps)) return;
      queued.push({ index, create, deps });
    },
    useRef: (initial) => ({ current: initial }),
    useMemo: (compute) => compute(),
    useLayoutEffect: () => {},
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };

  return {
    React,
    get renders() {
      return renders;
    },
    mount(component) {
      tree = component;
      draw();
    },
    unmount() {
      for (const slot of effects.values()) slot.cleanup?.();
      effects.clear();
    },
  };
}

function mountErrorLog(t) {
  const runtime = createHookRuntime();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => runtime.unmount());
  const { test: api } = loadClientBundle({ react: runtime.React, expose: ["useTransientText", "ERROR_LOG_LINGER_MS"] });
  let pair = ["", () => {}];
  runtime.mount(() => {
    pair = api.useTransientText();
    return null;
  });
  return { api, runtime, text: () => pair[0], write: (value) => pair[1](value) };
}

test("an error log line stays for three seconds and then clears itself", (t) => {
  const log = mountErrorLog(t);
  assert.equal(log.api.ERROR_LOG_LINGER_MS, 3000);
  assert.equal(log.text(), "", "the status bar starts quiet");
  log.write("refused: busy");
  assert.equal(log.text(), "refused: busy");
  t.mock.timers.tick(2999);
  assert.equal(log.text(), "refused: busy", "still readable just before three seconds");
  t.mock.timers.tick(1);
  assert.equal(log.text(), "", "gone at exactly three seconds");
  log.write("another refusal");
  assert.equal(log.text(), "another refusal", "the cleared line can report a later failure");
  t.mock.timers.tick(3000);
  assert.equal(log.text(), "");
});

test("rewriting the same error or a new one restarts the whole three-second clock", (t) => {
  const log = mountErrorLog(t);
  log.write("refused: busy");
  t.mock.timers.tick(2000);
  log.write("refused: busy");
  t.mock.timers.tick(2000);
  assert.equal(log.text(), "refused: busy", "the repeated sentence outlives the first timer");
  t.mock.timers.tick(1000);
  assert.equal(log.text(), "", "and clears three seconds after the repeat");
  log.write("first failure");
  t.mock.timers.tick(1000);
  log.write("second failure");
  t.mock.timers.tick(2999);
  assert.equal(log.text(), "second failure", "the first timer cannot clear a newer message");
  t.mock.timers.tick(1);
  assert.equal(log.text(), "");
});

test("dismissing an error cancels its timer and functional writes update the same line", (t) => {
  const log = mountErrorLog(t);
  log.write("first failure");
  t.mock.timers.tick(1000);
  log.write("");
  assert.equal(log.text(), "", "clicking the chip clears it immediately");
  log.write("second failure");
  t.mock.timers.tick(2999);
  assert.equal(log.text(), "second failure", "the dismissed error's timer was cancelled");
  t.mock.timers.tick(1);
  assert.equal(log.text(), "");
  log.write("detail");
  log.write((previous) => previous + " again");
  assert.equal(log.text(), "detail again");
  t.mock.timers.tick(2999);
  assert.equal(log.text(), "detail again");
  t.mock.timers.tick(1);
  assert.equal(log.text(), "");
});

test("unmounting the panel cancels the pending error timer", (t) => {
  const log = mountErrorLog(t);
  log.write("left open");
  const painted = log.runtime.renders;
  log.runtime.unmount();
  t.mock.timers.tick(3000);
  assert.equal(log.runtime.renders, painted, "a cleared effect never wakes the unmounted panel");
  assert.equal(log.text(), "left open");
});

test("a custom lifetime clears transient text and restarts on every write", (t) => {
  const runtime = createHookRuntime();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => runtime.unmount());
  const { test: api } = loadClientBundle({ react: runtime.React, expose: ["useTransientText"] });
  let pair = ["", () => {}];
  runtime.mount(() => {
    pair = api.useTransientText(1200);
    return null;
  });
  pair[1]("saved");
  t.mock.timers.tick(1199);
  assert.equal(pair[0], "saved", "still shown before the requested lifetime");
  t.mock.timers.tick(1);
  assert.equal(pair[0], "", "cleared after the requested lifetime");
  pair[1]("saved");
  t.mock.timers.tick(1000);
  pair[1]("saved");
  t.mock.timers.tick(1199);
  assert.equal(pair[0], "saved", "a repeated notice receives the full lifetime again");
  t.mock.timers.tick(1);
  assert.equal(pair[0], "");
});

test("the status bar error chip wears the theme accent rather than the danger red", () => {
  const css = read("assets/panel.css");
  const block = (selector) => {
    const at = css.indexOf(selector + "{");
    assert.notEqual(at, -1, "missing rule: " + selector);
    return css.slice(at + selector.length + 1, css.indexOf("}", at));
  };
  const base = block(".se-shell .status .s-item.s-error");
  assert.match(base, /(?:^|;)color:var\(--sm-accent\)(?:;|$)/);
  assert.match(base, /border:1px solid color-mix\(in oklab, var\(--sm-accent\) 45%, transparent\)/);
  assert.match(base, /background:color-mix\(in oklab, var\(--sm-accent\) 10%, transparent\)/);
  assert.doesNotMatch(base, /--sm-danger|#c0392b/);
  const hover = block(".se-shell .status .s-item.s-error:hover");
  assert.match(hover, /background:color-mix\(in oklab, var\(--sm-accent\) 18%, transparent\)/);
  assert.doesNotMatch(hover, /--sm-danger|#c0392b/);
});

test("the native sidebar hint uses the sidebar theme accent and has no danger colour", () => {
  const css = read("assets/panel.css");
  const rule = (selector) => {
    const at = css.indexOf(selector + "{");
    assert.notEqual(at, -1, "missing rule: " + selector);
    return css.slice(at + selector.length + 1, css.indexOf("}", at));
  };
  const tree = rule(".se-sbtree");
  assert.match(tree, /--se-accent:var\(--dsw-alias-state-business-primary,var\(--dsw-alias-brand-primary,#4176e6\)\)/);
  const hint = rule(".se-sbtree-hint");
  assert.match(hint, /(?:^|;)color:var\(--se-accent\)(?:;|$)/);
  assert.doesNotMatch(hint, /state-error-primary|--sm-danger|#f25a5a|#c0392b/);
});
