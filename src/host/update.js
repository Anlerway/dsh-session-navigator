/**
 * "Is there a newer release?" on the host: npm's registry is the source of truth
 * for the latest published version. One GET, cached for a few minutes.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PLUGIN_ID } from "../constants.js";
import { codedError } from "../store/sidecar.js";

/** How long an answer stays fresh; opening the settings page should not hammer npm. */
const CACHE_TTL_MS = 5 * 60 * 1000;

/** npm gets the same short leash as any other network call here. */
const REQUEST_TIMEOUT_MS = 8_000;

const NPM_REGISTRY = "https://registry.npmjs.org";

/** @type {{ name: string, version: string } | null} */
let packageCache = null;

function readPackage() {
  if (packageCache) return packageCache;
  /** @type {any} */
  let parsed = {};
  try {
    const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // A missing package.json means a source checkout run out of context; the
    // check still works, it just cannot say what "current" is.
  }
  packageCache = {
    name: typeof parsed.name === "string" && parsed.name ? parsed.name : PLUGIN_ID,
    version: typeof parsed.version === "string" && parsed.version ? parsed.version : "0.0.0",
  };
  return packageCache;
}

/**
 * The version this build was packaged as, read from `package.json` rather than
 * duplicated: a second copy is a second thing to forget when bumping.
 *
 * @returns {string}
 */
export function pluginVersion() {
  return readPackage().version;
}

/**
 * Split `v1.2.3-rc.1+build` into comparable parts.
 * @param {unknown} value
 * @returns {{ numbers: number[], pre: string }}
 */
function parseVersion(value) {
  const text = String(value ?? "").trim().replace(/^v/i, "");
  const [core = "", ...prerelease] = text.split("-");
  const numbers = core
    .split("+")[0]
    .split(".")
    .map((part) => {
      const digits = /^\d+/.exec(part);
      return digits ? Number(digits[0]) : 0;
    });
  return { numbers, pre: prerelease.join("-").split("+")[0] };
}

/**
 * Order two versions the way a human reads them.
 *
 * A prerelease sorts before the release it leads to (`1.0.0-rc.1 < 1.0.0`).
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {-1 | 0 | 1}
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.numbers.length, right.numbers.length);
  for (let index = 0; index < length; index += 1) {
    const x = left.numbers[index] ?? 0;
    const y = right.numbers[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre < right.pre ? -1 : 1;
}

/** @type {{ at: number, current: string, result: any } | null} */
let cached = null;

/** Forget the cached answer. Tests only: production lets the TTL do it. */
export function resetUpdateCache() {
  cached = null;
}

/**
 * @param {string} current
 * @param {string | null} latest
 * @param {number} now
 */
function remember(current, latest, now) {
  const result = {
    current,
    latest,
    hasUpdate: latest !== null && compareVersions(latest, current) > 0,
    checkedAt: now,
  };
  cached = { at: now, current, result };
  return result;
}

/**
 * Ask npm for the published `latest` version and compare it with this build.
 *
 * @param {{ force?: boolean, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ current: string, latest: string | null, hasUpdate: boolean, checkedAt: number }>}
 */
export async function checkUpdate(options = {}) {
  const current = pluginVersion();
  const now = Date.now();
  if (!options.force && cached && cached.current === current && now - cached.at < CACHE_TTL_MS) {
    return cached.result;
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw codedError("update-unreachable", "this runtime has no fetch, so the update check cannot run");
  }

  /** @type {any} */
  let response;
  try {
    const name = readPackage().name;
    response = await doFetch(`${NPM_REGISTRY}/${encodeURIComponent(name)}/latest`, {
      headers: {
        accept: "application/json",
        "user-agent": `dsh-session-navigator/${current}`,
      },
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
    });
  } catch (error) {
    throw codedError("update-unreachable", `cannot reach npm registry: ${error?.message ?? error}`);
  }

  // Not published yet is not a failure: it is the normal state before a first release.
  if (response.status === 404) {
    return remember(current, null, now);
  }
  if (response.status < 200 || response.status >= 300) {
    throw codedError("update-unreachable", `npm registry answered HTTP ${response.status}`);
  }
  /** @type {any} */
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw codedError("update-unreachable", "npm registry answered with something that is not JSON");
  }
  const latest = typeof payload?.version === "string" ? payload.version.trim().replace(/^v/i, "") : "";
  if (!latest) {
    throw codedError("update-unreachable", "npm registry answered without a version");
  }
  return remember(current, latest, now);
}
