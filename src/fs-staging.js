/**
 * A re-staged trash payload lives where DSH expects its session long enough for DSH's own deletion to take it.
 * The sibling marker both claims that copy and tells the plugin's directory walk to leave it out of snapshots.
 */

import { resolve } from "node:path";

/** Prefix of the marker kept beside a session directory while its official deletion is in flight. */
export const STAGING_MARKER_PREFIX = ".session-navigator-staging.";

/** @type {Set<string>} */
const active = new Set();

/** @param {string} dir @returns {string} */
function keyOf(dir) {
  const resolved = resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** @param {string} dir */
export function markStagingDir(dir) {
  active.add(keyOf(dir));
}

/** @param {string} dir */
export function unmarkStagingDir(dir) {
  active.delete(keyOf(dir));
}

/** @param {string} dir @returns {boolean} */
export function isStagingDir(dir) {
  return active.has(keyOf(dir));
}
