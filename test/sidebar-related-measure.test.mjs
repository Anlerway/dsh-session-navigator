/**
 * The mounted related-results panel measures its own node after each commit. A bottom-row hover
 * must lift a short stack only as far as needed, then follow it as cards arrive or disappear.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadClientBundle, recordingFetch } from "./support/client-bundle.mjs";
import { makeReact } from "./support/settings-harness.mjs";

const { React, render, settle } = makeReact();
const { test: api } = loadClientBundle({
  react: React,
  fetch: recordingFetch(async () => ({ ok: true, result: { items: [], complete: true, hasMore: false } })),
  expose: ["SidebarRelatedResults", "SidebarRelatedPanelView"],
});

const listeners = new Map();
globalThis.window.addEventListener = (type, listener) => listeners.set(type, listener);
globalThis.window.removeEventListener = (type) => listeners.delete(type);

const byClass = (node, name) => {
  if (!node || typeof node !== "object") return [];
  const found = String(node.props?.className ?? "").split(" ").includes(name) ? [node] : [];
  for (const child of node.children ?? []) found.push(...byClass(child, name));
  return found;
};

test("the mounted panel follows its rendered height and the viewport instead of staying at the maximum-height position", async () => {
  const props = {
    sessionId: "s-1", query: "alpha", anchor: { left: 280, right: 560, top: 900, bottom: 952 },
    onPointerEnter() {}, onPointerLeave() {}, onActivate() {},
  };
  // Invoke the hook-bearing component through the renderer, so its hooks run inside this root scope.
  const Root = () => api.SidebarRelatedResults(props);
  const draw = () => render(React.createElement(Root));
  const panel = (tree) => byClass(tree, "se-sbrelated-panel")[0];
  let tree = await settle(draw);
  assert.equal(typeof panel(tree).props.ref, "function", "the host node receives a measuring callback");
  assert.equal(typeof listeners.get("resize"), "function", "layout changes are observed through a passive window listener");
  assert.equal(panel(tree).props.style.top, "352px", "only the unmeasured first paint uses the 440px reserve");

  const node = { height: 160, getBoundingClientRect() { return { height: this.height }; } };
  const commitHeight = async (height) => {
    node.height = height;
    panel(tree).props.ref(node);
    tree = await settle(draw);
    return panel(tree).props.style;
  };
  let style = await commitHeight(160);
  assert.equal(style.top, "632px", "a single short reply card sits just above the bottom, beside its row");
  assert.equal(style.left, "570px");
  assert.equal(style.width, "380px");
  style = await commitHeight(240);
  assert.equal(style.top, "552px", "new cards grow the reserve upward while keeping an 8px bottom margin");
  style = await commitHeight(100);
  assert.equal(style.top, "692px", "collapsing to a notice or empty state lowers the panel again");

  globalThis.window.innerWidth = 900;
  globalThis.window.innerHeight = 500;
  listeners.get("resize")();
  tree = await settle(draw);
  assert.equal(panel(tree).props.style.top, "392px", "shrinking the viewport re-clamps the measured panel");
  assert.equal(panel(tree).props.style.left, "512px", "the right edge stays inside the narrower viewport");
  style = await commitHeight(260);
  assert.equal(style.top, "232px");
  assert.equal(style.left, "512px");

  panel(tree).props.ref(null);
  tree = await settle(draw);
  assert.equal(panel(tree).props.style.top, "232px", "a detach callback leaves the last measured height intact");
});
