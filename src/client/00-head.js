/**
 * dsh-session-navigator — client half: one browser bundle, no build step, loaded through
 * `window.__ModuleLoader__.load` like every out-of-tree DSH client plugin, its `require` resolving
 * host modules. Rows and counts arrive computed (`src/domain/tree.js`); writes go to the API.
 */
window.__ModuleLoader__.load({
  id: "dsh-session-navigator",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;

    const h = (type, props, ...children) => React.createElement(type, props, ...children);
