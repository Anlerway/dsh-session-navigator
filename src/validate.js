/**
 * Request-body validation: routes declare what they want, the checks live here.
 * Failures are `codedError("bad-request", …)`, which src/index.js turns into the
 * 400 envelope; `options.message` overrides sentences the panel or tests match.
 */

import { codedError } from "./store/sidecar.js";

/**
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function badRequest(message) {
  return codedError("bad-request", message);
}

/**
 * The body must be a non-array object: `typeof null === "object"` and a list
 * reads as an object too, so letting either through turns `body.source` into
 * `undefined` and the request looks merely empty.
 *
 * @param {any} value
 * @param {string} [field] name used in the message
 * @param {{ message?: string }} [options]
 * @returns {Record<string, any>}
 */
export function requireObject(value, field = "body", options = {}) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw badRequest(options.message ?? `${field} must be an object`);
  }
  return value;
}

/**
 * An optional body: `undefined` / `null` become `{}` — a button with nothing to
 * configure sends exactly that — but anything present must still be an object.
 *
 * @param {any} value
 * @param {string} [field]
 * @returns {Record<string, any>}
 */
export function optionalObject(value, field = "body") {
  if (value === undefined || value === null) return {};
  return requireObject(value, field);
}

/**
 * A required, non-blank string, returned trimmed: renaming to `"   "` means
 * renaming to nothing, and blanks never belong in a name. `options.message`
 * overrides both sentences ("is a string" and "is not blank") at once.
 *
 * @param {any} value
 * @param {string} field
 * @param {{ message?: string }} [options]
 * @returns {string} the trimmed text
 */
export function requireText(value, field, options = {}) {
  if (typeof value !== "string") throw badRequest(options.message ?? `${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") throw badRequest(options.message ?? `${field} must not be blank`);
  return trimmed;
}

/**
 * One entry of a fixed vocabulary: `options.unknown` supplies the noun used when
 * the value is not recognised, so `unknown install source: ftp` echoes the typo
 * instead of reciting the whole allow-list back at the user.
 *
 * @template T
 * @param {any} value
 * @param {readonly T[]} allowed
 * @param {string} field
 * @param {{ message?: string, unknown?: string }} [options]
 * @returns {T}
 */
export function requireEnum(value, allowed, field, options = {}) {
  if (allowed.includes(value)) return value;
  if (options.unknown) throw badRequest(`unknown ${options.unknown}: ${String(value)}`);
  throw badRequest(options.message ?? `${field} must be one of ${allowed.join(", ")}`);
}

/**
 * A number, or a numeric string: JSON sends a number, forms and query strings
 * send text, and both are the same request. `NaN`, `""`, `null` and `{}` are
 * not — they become `NaN`, and an unsortable order lands in the document.
 *
 * @param {any} value
 * @param {string} field
 * @param {{ message?: string }} [options]
 * @returns {number}
 */
export function requireFiniteNumber(value, field, options = {}) {
  const number =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) throw badRequest(options.message ?? `${field} must be a number`);
  return number;
}

/**
 * A batch of ids. Entries that are not strings, or are blank, are dropped rather
 * than rejected: a selection can carry one stale row, and one stale row must not
 * void the whole gesture.
 *
 * Whether an empty batch is an error, and what counts as empty, is the caller's
 * call:
 * - `emptyWhen: "filtered"` (default) — nothing usable left after filtering is
 *   an error (an `[]` placement).
 * - `emptyWhen: "input"` — the caller only had to name something; ids the domain
 *   cannot resolve are the domain's business (`/trash`).
 *
 * @param {any} value
 * @param {string} [field]
 * @param {{ allowEmpty?: boolean, emptyWhen?: "filtered" | "input", message?: string }} [options]
 * @returns {string[]} the usable ids, in the order they arrived
 */
export function requireIdArray(value, field = "ids", options = {}) {
  const { allowEmpty = false, emptyWhen = "filtered", message } = options;
  if (!Array.isArray(value)) throw badRequest(message ?? `${field} must be an array of ids`);
  const ids = value.filter((id) => typeof id === "string" && id.trim() !== "");
  const counted = emptyWhen === "input" ? value : ids;
  if (!allowEmpty && counted.length === 0) throw badRequest(message ?? `${field} must be a non-empty array`);
  return ids;
}

/**
 * Reject keys nobody reads: ignoring them silently lets the caller believe the
 * choice took effect when nothing was read — a `mirror` URL that never reached
 * the downloader, a re-run install that restarts an already finished component.
 *
 * @param {Record<string, any>} value
 * @param {readonly string[]} allowed
 * @param {string} label noun for the message, e.g. "install option"
 * @returns {Record<string, any>} the same object, for chaining
 */
export function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value ?? {})) {
    if (!allowed.includes(key)) throw badRequest(`unknown ${label}: ${key}`);
  }
  return value;
}
