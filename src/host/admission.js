/**
 * Host route admission for `/session-navigator/api`: the route keeps the host's default `required` policy, and this
 * module registers the plugin as a Connection authentication provider. The detached window (another Electron process
 * and Chromium profile) cannot hold DSH's cookie, so it presents a token cookie minted by the plugin as an owner Peer.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";

import { getService } from "../capabilities.js";

/** The cookie the detached helper writes and this provider accepts. `src/detached/main.cjs` keeps its own copy because
 * it ships inside the downloaded runtime without this module; test/admission.test.mjs keeps the two equal. */
export const ADMISSION_COOKIE = "dsh-se-session";

/** The route prefix this credential admits; the provider never admits the helper's cookie on any other Host path. */
const API_PREFIX = "/session-navigator/api";

/**
 * A fresh credential for the API routes' detached window, minted once per plugin load.
 * @returns {string} 48 hex characters
 */
export function createApiToken() {
  return randomBytes(24).toString("hex");
}

/**
 * A request header as a string, whether the admission request carries a `Headers` object or a plain Node header
 * record.
 * @param {unknown} headers
 * @param {string} name lower-case header name
 * @returns {string | undefined}
 */
function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return undefined;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return typeof value === "string" ? value : undefined;
  }
  const direct = headers[name] ?? headers[name.replace(/^./, (letter) => letter.toUpperCase())];
  if (typeof direct === "string") return direct;
  return Array.isArray(direct) ? direct.join("; ") : undefined;
}

/**
 * One named value out of a `Cookie` header. A name sent twice has no identity: the caller gets undefined rather than
 * the first or last copy, so two different values are never mistaken for one. An empty value is not an identity
 * either.
 * @param {string | null | undefined} header
 * @param {string} name
 * @returns {string | undefined}
 */
export function cookieValue(header, name) {
  if (typeof header !== "string" || header === "") return undefined;
  let found;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    if (found !== undefined) return undefined;
    found = part.slice(index + 1).trim();
  }
  return found === undefined || found === "" ? undefined : found;
}

/**
 * Whether the request target is inside the plugin's API prefix. The request URL is supplied by the Host's HTTP
 * carrier; a request without one is refused rather than treated as the API.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isApiRequest(url) {
  if (typeof url !== "string" || url === "") return false;
  try {
    const path = new URL(url, "http://127.0.0.1").pathname;
    return path === API_PREFIX || path.startsWith(`${API_PREFIX}/`);
  } catch {
    return false;
  }
}

/**
 * Constant-time comparison of a presented credential with the one minted for the detached window.
 * @param {string} expected
 * @param {string | undefined} actual
 * @returns {boolean}
 */
export function matchesAdmissionToken(expected, actual) {
  if (typeof expected !== "string" || expected === "" || typeof actual !== "string" || actual === "") return false;
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Register the API's authentication provider on a scope that has `connection`. The provider returns an owner Peer
 * only for a request inside the API prefix carrying the exact cookie this load minted, and undefined (no provider
 * admits it) for anything else; the credential never grants its owner Peer on another Host route. The registration is an effect of the calling scope: Cordis removes the provider when that scope is disposed,
 * which is why callers pass the child context of `ctx.inject(['connection', 'connection.authentication'], ...)`, not the plugin's own context.
 * @param {any} scope
 * @param {{ token: string, log?: (level: "info" | "warn" | "error", message: string) => void }} options
 * @returns {boolean} whether a provider was registered
 */
export function registerAdmission(scope, options) {
  const token = options?.token;
  const log = options?.log ?? (() => {});
  if (typeof token !== "string" || token === "") return false;
  const connection = getService(scope, "connection");
  const authentication = getService(scope, "connection.authentication");
  if (
    typeof connection?.createPeer !== "function" ||
    !authentication ||
    typeof authentication.register !== "function"
  ) {
    log("warn", "api: no Connection authentication service on this host; the detached window cannot be admitted");
    return false;
  }
  try {
    const peer = connection.createPeer({ principal: { kind: "owner" } });
    authentication.register({
      authenticate(request) {
        if (!isApiRequest(request?.url)) return undefined;
        const header = headerValue(request?.headers, "cookie");
        const cookie = cookieValue(header, ADMISSION_COOKIE);
        return matchesAdmissionToken(token, cookie) ? peer : undefined;
      },
    });
  } catch (error) {
    log("warn", `api: could not register the detached-window authentication provider (${error?.message ?? error})`);
    return false;
  }
  return true;
}
