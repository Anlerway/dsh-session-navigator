/**
 * DSH home resolution, matching the kernel's `@deepseek-ai/dsh-home-paths` order: an
 * explicit configured path, then `$DSH_HOME` (blank counts as unset), then `~/.dsh`. The
 * helper is not re-exported at runtime, so the rule is reproduced rather than imported.
 */

import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";

/** Environment variable that relocates the whole DSH home. */
const DSH_HOME_ENV = "DSH_HOME";

/** Default directory name under the user's home. */
const DSH_HOME_DIR_NAME = ".dsh";

/**
 * Resolve the DSH home directory: configured path, then `$DSH_HOME`, then `~/.dsh`.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [configured] explicit override, highest precedence
 * @returns {string} absolute path
 */
export function dshHome(env = process.env, configured) {
  const candidate = typeof configured === "string" && configured.trim() ? configured.trim() : env?.[DSH_HOME_ENV];
  if (typeof candidate === "string" && candidate.trim() !== "") {
    const abs = resolve(candidate.trim());
    if (parse(abs).root !== abs) return abs;
  }
  return join(homedir(), DSH_HOME_DIR_NAME);
}
