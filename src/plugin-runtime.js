// plugin-runtime: cut verbatim out of src/index.js
import { PLUGIN_ID } from "./constants.js";
import { normalizeSettings } from "./domain/settings.js";
import { MAX_HITS, MAX_NEEDLE } from "./sources/content.js";
import { liveSessions } from "./sources/live.js";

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
 * Background build of the content index. The index itself is lazy (sources/content.js): one slice per search, then ask
 * again — right for a user who is waiting, wrong for one who has not asked yet (a first content search would pay 6.5s
 * in 700 ms slices), and the idle-build setting is the choice to pay early. Four properties: **idle** (wait
 * idleDelayMs after the last request, so the first slice does not compete with the panel's own log reads),
 * **single-flight** (`nudge` does nothing while running or queued; `token` invalidates work scheduled before a cache
 * delete or rebuild), **stoppable** (a cache delete sets `paused` and nudging stays quiet until something re-arms it),
 * and **converging** (an empty queue is not the end: sessions keep growing, and moved or restored ones change
 * `logPath`, so each run schedules a `recheckDelayMs` check that queues only sessions whose sig changed).
 *
 * @param {{ idleDelayMs?: number, idleSliceMs?: number, rebuildSliceMs?: number, recheckDelayMs?: number }} [options]
 */
export function createIndexBuilder(options = {}) {
  const idleDelayMs = options.idleDelayMs ?? 1200;
  const idleSliceMs = options.idleSliceMs ?? 250;
  const rebuildSliceMs = options.rebuildSliceMs ?? 900;
  /** How long to wait after a finished run before looking for changes again: one header scan (the panel refresh
   * already does one), and only sessions whose sig changed get their logs read. */
  const recheckDelayMs = options.recheckDelayMs ?? 15000;

  /** The queued slice, or null. */
  let timer = null;
  /** What the timer is for: real work ("work") or watching for changes ("recheck"). */
  let timerKind = null;
  /** stop()/rebuild() increment it, so steps scheduled by an older round return early. */
  let token = 0;
  /** True while a slice is being spent. */
  let busy = false;
  /** A cache delete sets it; resume() clears it. */
  let paused = false;

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
    timerKind = null;
  }

  function later(api, mine, forced, delay, kind = "work") {
    cancel();
    timerKind = kind;
    timer = setTimeout(() => {
      timer = null;
      timerKind = null;
      step(api, mine, forced).catch(() => {});
    }, delay);
    // A queued index build must not hold the host process: it has to be able to leave after DSH exits.
    if (typeof timer.unref === "function") timer.unref();
  }

  /** Spend one slice and, if the queue is not empty, schedule the next. */
  async function step(api, mine, forced) {
    if (mine !== token) return null;
    if (!forced) {
      const settings = normalizeSettings(await api.documents.settings.read());
      if (!settings.search.indexIdle) return null;
    }
    busy = true;
    try {
      const snapshot = await api.reader.snapshot({});
      await api.content.open();
      api.content.sync(snapshot.sessions);
      const before = api.content.state();
      if (before.pending === 0) {
        await api.content.flush();
        // Caught up is not done: schedule a check so sessions still growing while the panel idles re-enter the index.
        // A rebuild (forced) round has no queue to revisit; the idle switch decides what happens next.
        if (!forced && mine === token) later(api, mine, forced, recheckDelayMs, "recheck");
        return before;
      }
      await api.content.work(forced ? rebuildSliceMs : idleSliceMs);
      const after = api.content.state();
      if (mine !== token) return after;
      if (after.pending > 0) later(api, mine, forced, forced ? 30 : 400);
      else if (!forced) later(api, mine, forced, recheckDelayMs, "recheck");
      return after;
    } finally {
      busy = false;
    }
  }

  /** Called after every request: schedule a slice while nothing else is going on. A queued *recheck* is only "look
   * again in 15s", so a request that just landed (move, restore, turn end) shortens it instead of being ignored —
   * re-indexing what that request changed is the whole point. */
  function nudge(api) {
    if (paused || busy) return;
    if (timer && timerKind !== "recheck") return;
    later(api, token, false, idleDelayMs);
  }

  /** Rebuild: the user pressed it, so the idle switch does not apply. */
  function rebuild(api) {
    token += 1;
    paused = false;
    cancel();
    return step(api, token, true);
  }

  /** Clear cache: drop the queue and stay quiet until something re-arms it. */
  function stop() {
    token += 1;
    paused = true;
    cancel();
  }

  /** The user did something, which means "an index may exist". */
  function resume(api) {
    paused = false;
    nudge(api);
  }

  return { nudge, rebuild, stop, resume, busy: () => busy };
}

/**
 * The answer behind `GET /search/content`. The content search scope is the one the panel cannot answer from the rows it
 * holds — the words are in the session logs, so the host keeps an index — and building it is lazy and bounded on
 * purpose: one call advances one slice and answers `ready: false`, the caller asks again; reading 63 logs inside one
 * request would stall someone's typing. An empty needle only plans: it reports the index size and spends no budget.
 *
 * @param {PluginApi} api
 * @param {string | null | undefined} rawQuery the `q` parameter, before trimming
 * @param {{ limit?: unknown }} [options] `limit` caps the hits drawn
 */
export async function searchSessionContent(api, rawQuery, options = {}) {
  const text = String(rawQuery ?? "").trim();
  const snapshot = await api.reader.snapshot({});
  // Ask the cache first: without it a cold process would queue every session for reading, the very work it saves.
  await api.content.open();
  api.content.sync(snapshot.sessions);
  // A content search is the clearest "I want this index", so it also lifts the pause a cache delete set.
  api.indexBuilder?.resume?.(api);
  if (text) await api.content.work();
  const state = api.content.state();
  const wanted = Number(options.limit);
  const limit = Number.isFinite(wanted) && wanted > 0 ? Math.min(Math.floor(wanted), MAX_HITS) : MAX_HITS;
  const found = text ? api.content.search(text) : [];
  return {
    query: text,
    ready: state.pending === 0,
    indexed: state.indexed,
    total: state.total,
    // Echo the needle: a late answer for a needle the user already replaced can be dropped rather than drawn.
    hits: found.slice(0, limit),
    matched: found.length,
    // Reporting these two limits is what keeps the answer honest: a 5000-character needle and a set cut to 200 both
    // look like "that is all there is".
    truncated: found.length > limit,
    needleTruncated: text.length > MAX_NEEDLE,
  };
}
