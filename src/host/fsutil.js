/**
 * Host-only helpers. `dshHomeOf` is a test seam for DSH's own home, not a
 * duplicate of `paths.js homeOf(env)`, which answers for the OS home directory.
 */

import { dshHome } from "../dsh/home.js";

/** Quote a value for a single-quoted PowerShell literal. */
export function psQuote(value) {
  return String(value ?? "").replace(/'/g, "''");
}

/**
 * DSH's home directory; `dshHome()` unless the host injects `api.dshHome`.
 *
 * @param {any} api
 * @returns {string}
 */
export function dshHomeOf(api) {
  return typeof api.dshHome === "function" ? api.dshHome() : dshHome();
}
