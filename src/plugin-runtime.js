// plugin-runtime: cut verbatim out of src/index.js
import { PLUGIN_ID } from "./constants.js";
import { normalizeSettings } from "./domain/settings.js";
import { liveSessions } from "./sources/live.js";
import { officialSearchAvailable, searchOfficialSessionContent, searchOfficialSessionMatches } from "./sources/official-search.js";
import { codedError } from "./store/sidecar.js";

const name = PLUGIN_ID;

/** Write one line through the plugin's logger, never throwing: logging must not break a request.
 * @param {any} ctx
 * @param {"info" | "warn" | "error"} level
 * @param {string} message */
export function log(ctx, level, message) {
  try {
    const logger = typeof ctx.logger === "function" ? ctx.logger(name) : ctx.logger;
    const write = logger?.[level];
    if (typeof write === "function") write.call(logger, message);
  } catch {
    /* logging must never break a request */
  }
}

/**
 * One session as the summarizer sees it: the row the panel draws plus the annotations that reach the prompt (note,
 * tags). The row is that same object, so the title is exactly what the user reads on screen; note and tags come from
 * the annotations sidecar, since DSH knows nothing about them. Both are optional.
 *
 * @param {any} api
 * @param {string} id
 * @returns {Promise<any|null>}
 */
export async function sessionForSummary(api, id) {
  const snapshot = await api.reader.snapshot({});
  const session = snapshot.sessions.find((entry) => entry.id === id) ?? null;
  if (!session) return null;
  const annotations = await api.documents.annotations.read();
  const annotation = annotations.sessions?.[id] ?? null;
  return {
    ...session,
    note: typeof annotation?.note === "string" ? annotation.note : "",
    tags: Array.isArray(annotation?.tags) ? annotation.tags : [],
  };
}

/**
 * The sidecar state a reader needs, in one round trip. `listSettings` comes along because the tree's counts depend on
 * it: a session hidden by the list filter is not a row and must not be a number — a decision kept on the host that
 * builds the tree rather than left to the client subtracting from a finished badge.
 *
 * @param {ReturnType<typeof openDocuments>} documents
 * @returns {Promise<{ userTree: object, trashedIds: Set<string>, annotations: Record<string, any>, listSettings: object }>}
 */
export async function readOverlay(documents) {
  const [tree, annotations, trash, settings] = await Promise.all([
    documents.tree.read(),
    documents.annotations.read(),
    documents.trash.read(),
    documents.settings.read(),
  ]);
  return {
    userTree: {
      revision: tree.revision,
      folders: tree.folders ?? {},
      placement: tree.placement ?? {},
      workspaceOrder: tree.workspaceOrder ?? {},
      shortcuts: tree.shortcuts ?? {},
      pins: tree.pins ?? {},
      quickAccess: tree.quickAccess ?? {},
      sessionPlacement: tree.sessionPlacement ?? {},
      rowOrder: tree.rowOrder ?? {},
    },
    trashedIds: new Set(Object.keys(trash.entries ?? {})),
    annotations: annotations.sessions ?? {},
    listSettings: normalizeSettings(settings).list,
  };
}

/**
 * Session ids an agent is really running right now. `ctx.sessions` will not do (it holds what the process *loaded*,
 * idle ones included): after a restart it would hang "running" on the whole sidebar and make those rows refuse archive
 * and delete. The truth lives in the agent registry; probe order is in src/sources/live.js.
 *
 * @param {any} ctx
 * @returns {Set<string>}
 */
export function runningSessionIds(ctx) {
  return liveSessions(ctx).running;
}
/**
 * Answer GET /search/content from DSH's official index. Only sessions the plugin's reader can show
 * are eligible; text matching, ranking, warm-up and excerpting are all DSH's responsibility.
 *
 * @param {any} api
 * @param {unknown} rawQuery the q parameter
 * @param {{ limit?: unknown, signal?: AbortSignal, continuation?: boolean }} [options]
 */
export async function searchSessionContent(api, rawQuery, options = {}) {
  // Match the service's own contract: only capability-checked DSH calls can receive the query.
  if (typeof rawQuery !== "string" || rawQuery.includes("\0") || rawQuery.trim() === "") {
    throw codedError("SESSION_SEARCH_INVALID_QUERY", "query must be a non-empty string without NUL characters");
  }
  if (!officialSearchAvailable(api.sessionSearch)) {
    throw codedError("SESSION_SEARCH_DISABLED", "DSH session content search is not enabled");
  }
  const snapshot = await api.reader.snapshot({});
  return searchOfficialSessionContent(api.sessionSearch, rawQuery, {
    limit: options.limit,
    includeSessionIds: snapshot.sessions.map((session) => session.id),
    signal: options.signal,
    continuation: options.continuation,
  });
}

/**
 * Related hits inside one visible session. The session id comes from the browser, so membership is
 * checked against the same snapshot that supplies the searchable session list before calling DSH.
 *
 * @param {any} api
 * @param {unknown} rawSessionId
 * @param {unknown} rawQuery
 * @param {{ limit?: unknown, signal?: AbortSignal }} [options]
 */
export async function searchSessionWithin(api, rawSessionId, rawQuery, options = {}) {
  if (typeof rawQuery !== "string" || rawQuery.includes("\0") || rawQuery.trim() === "") {
    throw codedError("SESSION_SEARCH_INVALID_QUERY", "query must be a non-empty string without NUL characters");
  }
  if (!officialSearchAvailable(api.sessionSearch) || typeof api.sessionSearch?.searchSession !== "function") {
    throw codedError("SESSION_SEARCH_DISABLED", "DSH within-session search is not enabled");
  }
  const snapshot = await api.reader.snapshot({});
  if (typeof rawSessionId !== "string" || rawSessionId === "" || !snapshot.sessions.some((session) => session.id === rawSessionId)) {
    throw codedError("SESSION_SEARCH_SESSION_NOT_FOUND", "session was not found");
  }
  return searchOfficialSessionMatches(api.sessionSearch, rawSessionId, rawQuery, { limit: options.limit, signal: options.signal });
}
