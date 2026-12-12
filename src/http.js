/**
 * Small host-side HTTP helpers: every endpoint answers with one of two envelopes — `{ ok: true, result }` or
 * `{ ok: false, error, code }`. `code` is what the client branches on; `error` is for people to read.
 */

import { API_PREFIX } from "./constants.js";

/** @typedef {{ ok: true, result: unknown }} OkEnvelope */
/** @typedef {{ ok: false, error: string, code: string }} ErrEnvelope */

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {OkEnvelope | ErrEnvelope} body
 */
export function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(payload);
}

/**
 * @param {import("node:http").ServerResponse} res
 * @param {unknown} result
 */
export function ok(res, result) {
  send(res, 200, { ok: true, result });
}

/**
 * Answer with an error envelope carrying a stable `code`.
 *
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 */
export function fail(res, status, code, message) {
  send(res, status, { ok: false, error: message, code });
}

/**
 * Read and parse a JSON request body; an empty body parses as `{}`. Oversized or non-JSON bodies throw `bad-request`.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {number} [limitBytes]
 * @returns {Promise<any>}
 */
export async function readJsonBody(req, limitBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      const err = new Error("request body too large");
      err.code = "bad-request";
      throw err;
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch (cause) {
    const err = new Error("request body is not valid JSON");
    err.code = "bad-request";
    err.cause = cause;
    throw err;
  }
}

/**
 * Split a request URL into a plugin-relative path and a query; a URL outside this plugin answers `null`.
 *
 * @param {string | undefined} rawUrl
 * @returns {{ path: string, query: URLSearchParams } | null}
 */
export function routeOf(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl ?? "/", "http://localhost");
  } catch {
    // A request target Node's parser accepts but `URL` rejects does not belong to this plugin: a 404 beats throwing
    // an unhandled error outside the dispatcher's try/catch.
    return null;
  }
  if (!url.pathname.startsWith(API_PREFIX)) return null;
  const rest = url.pathname.slice(API_PREFIX.length);
  return { path: rest === "" ? "/" : rest, query: url.searchParams };
}
