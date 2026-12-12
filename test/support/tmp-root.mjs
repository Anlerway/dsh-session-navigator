/**
 * A temp dir spelled the way DSH spells directories: on Windows %TEMP% (RUNNER~1)
 * and realpath (runneradmin) name one folder differently, and every stored path
 * went through realpath — the short spelling asserts a path no registry holds.
 */

import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * @param {string} prefix
 * @returns {Promise<string>} the realpath of a newly made directory
 */
export async function canonicalRoot(prefix) {
  return await realpath(await mkdtemp(join(tmpdir(), prefix)));
}
