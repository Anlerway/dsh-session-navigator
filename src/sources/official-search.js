/**
 * Adapter for DSH's ctx.sessionSearch (since 0.4.0-rc.1). DSH owns its index, warm-up, rebuilds
 * and eviction. This plugin only limits the search to prompt/response and to visible sessions,
 * preserving the official { items, hasMore, complete, progress } result so callers can poll.
 */
import { codedError } from "../store/sidecar.js";

export const CONTENT_FIELDS = Object.freeze(["prompt", "response"]);

/** Default page size for the panel; DSH may have a smaller maxLimit. */
export const DEFAULT_CONTENT_LIMIT = 200;

/** Whether a live service can search both sides of a conversation. */
export function officialSearchAvailable(service) {
  try {
    if (typeof service?.stream !== "function" || typeof service.capabilities !== "function") return false;
    const capabilities = service.capabilities();
    return (
      capabilities?.enabled === true &&
      Number.isInteger(capabilities.maxLimit) &&
      capabilities.maxLimit > 0 &&
      Array.isArray(capabilities.indexedFields) &&
      CONTENT_FIELDS.every((field) => capabilities.indexedFields.includes(field))
    );
  } catch {
    return false;
  }
}

/** A search failure in the official SESSION_SEARCH_* vocabulary. */
function searchError(code, message) {
  return codedError(code, message);
}

function contentQueryText(rawQuery) {
  if (typeof rawQuery !== "string" || rawQuery.includes("\0") || rawQuery.trim() === "") {
    throw searchError("SESSION_SEARCH_INVALID_QUERY", "query must be a non-empty string without NUL characters");
  }
  return rawQuery.trim();
}

function contentLimit(service, rawLimit) {
  let capabilities;
  try {
    capabilities = service.capabilities();
  } catch (error) {
    throw searchError("SESSION_SEARCH_DISABLED", "DSH session content search capabilities are unavailable: " + String(error?.message ?? error));
  }
  const maxLimit = capabilities.maxLimit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") return Math.min(DEFAULT_CONTENT_LIMIT, maxLimit);
  const requested = Number(rawLimit);
  if (!Number.isInteger(requested) || requested <= 0 || requested > maxLimit) {
    throw searchError("SESSION_SEARCH_INVALID_LIMIT", "limit must be a positive integer no greater than " + maxLimit);
  }
  return requested;
}

/**
 * Run one official content search and collect its frames through the terminal done frame.
 *
 * @param {any} service DSH's ctx.sessionSearch
 * @param {unknown} rawQuery
 * @param {{ limit?: unknown, includeSessionIds?: string[], signal?: AbortSignal, continuation?: boolean }} [options]
 * @returns {Promise<{ items: any[], hasMore: boolean, complete: boolean, progress: { state: string, counts?: { indexed: number, total: number } } | null }>}
 */
export async function searchOfficialSessionContent(service, rawQuery, options = {}) {
  const queryText = contentQueryText(rawQuery);
  if (!officialSearchAvailable(service)) {
    throw searchError("SESSION_SEARCH_DISABLED", "DSH session content search is not enabled");
  }
  const limit = contentLimit(service, options.limit);
  const query = { query: queryText, fields: [...CONTENT_FIELDS], limit };
  if (Array.isArray(options.includeSessionIds)) query.includeSessionIds = [...options.includeSessionIds];
  const streamOptions = { preferContentExcerpt: true };
  if (options.signal !== undefined) streamOptions.signal = options.signal;
  if (options.continuation === true) streamOptions.continuation = true;

  const items = [];
  let done = null;
  try {
    for await (const frame of service.stream(query, streamOptions)) {
      if (frame?.type === "matches") {
        if (Array.isArray(frame.items)) items.push(...frame.items);
      } else if (frame?.type === "done") {
        done = frame;
        break;
      }
    }
  } catch (error) {
    if (typeof error?.code === "string" && error.code !== "") throw error;
    throw searchError("SESSION_SEARCH_INDEX_FAILED", "DSH session search failed: " + String(error?.message ?? error));
  }

  if (!done) {
    throw searchError("SESSION_SEARCH_INDEX_FAILED", "DSH session search ended without a done frame");
  }
  const progress = done.progress && typeof done.progress === "object" ? done.progress : null;
  const complete = done.complete === true;
  const indexing = !complete && progress?.state === "indexing";
  if (progress?.state === "failed" || (!complete && !indexing)) {
    throw searchError("SESSION_SEARCH_INDEX_FAILED", "DSH session search ended without complete results");
  }
  return {
    items: items.slice(0, limit),
    hasMore: done.hasMore === true,
    complete,
    progress,
  };
}

/**
 * Find every prompt/response hit in one already-indexed session through DSH's within-session search.
 * DSH supplies relevance order, excerpts and highlights; the adapter only limits fields and calls the service.
 * Unlike stream(), this API reports completeness without progress; incomplete answers are partial results to poll again.
 *
 * @param {any} service DSH's ctx.sessionSearch
 * @param {unknown} rawSessionId
 * @param {unknown} rawQuery
 * @param {{ limit?: unknown, signal?: AbortSignal }} [options]
 * @returns {Promise<{ sessionId: string, cwd?: string, items: any[], hasMore: boolean, complete: boolean }>}
 */
export async function searchOfficialSessionMatches(service, rawSessionId, rawQuery, options = {}) {
  const queryText = contentQueryText(rawQuery);
  if (!officialSearchAvailable(service) || typeof service.searchSession !== "function") {
    throw searchError("SESSION_SEARCH_DISABLED", "DSH within-session search is not enabled");
  }
  if (typeof rawSessionId !== "string" || rawSessionId.includes("\0") || rawSessionId.trim() === "") {
    throw searchError("SESSION_SEARCH_SESSION_NOT_FOUND", "session was not found");
  }
  const limit = contentLimit(service, options.limit);
  const query = { sessionId: rawSessionId, query: queryText, fields: [...CONTENT_FIELDS], limit };
  const callOptions = options.signal === undefined ? undefined : { signal: options.signal };
  let result;
  try {
    result = await service.searchSession(query, callOptions);
  } catch (error) {
    if (typeof error?.code === "string" && error.code !== "") throw error;
    throw searchError("SESSION_SEARCH_INDEX_FAILED", "DSH within-session search failed: " + String(error?.message ?? error));
  }
  if (!result || !Array.isArray(result.items)) {
    throw searchError("SESSION_SEARCH_INDEX_FAILED", "DSH within-session search returned no match list");
  }
  const normalized = {
    sessionId: typeof result.sessionId === "string" && result.sessionId !== "" ? result.sessionId : rawSessionId,
    items: result.items.slice(0, limit),
    hasMore: result.hasMore === true,
    complete: result.complete === true,
  };
  if (typeof result.cwd === "string") normalized.cwd = result.cwd;
  return normalized;
}
