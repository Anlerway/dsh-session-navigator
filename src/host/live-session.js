/**
 * Taking a session away from the running host. An open session is a second owner of its directory — live agent,
 * registry row, buffered write-behind — so a bare rename leaves "deleted, but now in ungrouped": stopSession →
 * releaseWriters → flushSession before the move, detachSession after it, each step best effort.
 */

import { getService } from "../capabilities.js";

/** How long a teardown may take before the session counts as unstoppable. */
const TEARDOWN_TIMEOUT_MS = 3000;

/** Grace period for the host's write-behind to finish after `detach()`. */
const SETTLE_MS = 200;

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * Every host call here is a courtesy: a wedged agent must not hold the delete dialog open.
 * @template T
 * @param {Promise<T> | T} value
 * @param {number} timeoutMs
 * @returns {Promise<{ done: boolean, value?: T }>}
 */
async function bounded(value, timeoutMs) {
  try {
    const settled = await Promise.race([
      Promise.resolve(value).then((result) => ({ done: true, value: result })),
      sleep(Math.max(0, timeoutMs)).then(() => ({ done: false })),
    ]);
    return settled;
  } catch {
    return { done: false };
  }
}

/**
 * `agents.store` holds carrier entries `{ id, agent, … }` while the accessor may answer the agent itself; unwrap both.
 * @param {any} agents
 * @param {string} id
 * @returns {any}
 */
function agentOf(agents, id) {
  try {
    if (typeof agents?.get === "function") {
      const found = agents.get(id);
      if (found) return found.agent ?? found;
    }
    const entry = agents?.store?.get?.(id);
    if (entry) return entry.agent ?? entry;
    const list = agents?.list?.();
    if (!Array.isArray(list)) return null;
    return list.find((agent) => agent?.id === id || agent?.sessionId === id)?.agent ?? null;
  } catch {
    return null;
  }
}

/**
 * `detachEntered` is exact-identity and refuses a stale entry, so it is re-read right before use.
 * @param {any} agents
 * @param {string} id
 * @returns {any}
 */
function entryOf(agents, id) {
  try {
    return agents?.store?.get?.(id) ?? null;
  } catch {
    return null;
  }
}

/**
 * `get(id)` answers the session, `store.get(id)` a carrier entry: `detach()` hangs off the entry, and `flush()` throws on one.
 * @param {any} sessions
 * @param {string} id
 * @returns {any}
 */
function sessionOf(sessions, id) {
  try {
    if (typeof sessions?.get === "function") {
      const found = sessions.get(id);
      if (found) return found.session ?? found;
    }
    const store = sessions?.store;
    if (typeof store?.get === "function") {
      const entry = store.get(id);
      if (entry) return entry.session ?? entry;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Only a streaming agent is a reason to refuse a move: it holds a writer and would
 * keep appending to the old path. An idle session appends nothing, so its log can
 * be relocated once the caller flushes it.
 *
 * @param {any} ctx plugin context; a missing `agents` service answers "no"
 * @param {string} sessionId
 * @returns {boolean}
 */
export function isSessionRunning(ctx, sessionId) {
  const id = String(sessionId ?? "");
  if (!ctx || id === "") return false;
  const agent = agentOf(getService(ctx, "agents"), id);
  if (!agent) return false;
  // Registries in the wild spell the same fact two ways: `status` on the agent
  // record, and a boolean on an inner run. Either one claiming "running" wins.
  return agent.status === "running" || agent.running === true;
}

/**
 * Stop a live session before its directory moves; safe for a session not open.
 *
 * Never dispose the agent's fiber: `scope.dispose()` unloads the agent loop's
 * Cordis scope, which the plugin instance that creates agents shares, and the next
 * create fails with `cannot create effect on inactive context` ("new session failed" until
 * a restart). The supported teardown is DSH's own — cancel, wait for idle, drop the
 * registry row — and the writer outliving that row is closed by {@link releaseWriters}.
 *
 * @param {any} ctx plugin context; missing services are skipped
 * @param {string} sessionId
 * @param {{ disposeTimeoutMs?: number, teardownTimeoutMs?: number }} [options]
 * @returns {Promise<{ wasRunning: boolean, stillRunning: boolean, released: boolean }>}
 */
export async function stopSession(ctx, sessionId, options = {}) {
  const id = String(sessionId ?? "");
  if (!ctx || id === "") return { wasRunning: false, stillRunning: false, released: true };
  const timeoutMs = Number.isFinite(options.teardownTimeoutMs)
    ? Number(options.teardownTimeoutMs)
    : Number.isFinite(options.disposeTimeoutMs)
      ? Number(options.disposeTimeoutMs)
      : TEARDOWN_TIMEOUT_MS;

  const agents = getService(ctx, "agents");
  const agent = agentOf(agents, id);
  if (!agent) return { wasRunning: false, stillRunning: false, released: true };
  const wasRunning = agent.status === "running" || agent.running === true;
  try {
    await agent.cancel?.({ kind: "disposed" });
  } catch {
    /* already gone, or the agent refuses to cancel; the re-read decides */
  }
  // `whenIdle()` is the contract that says "the run stopped and the unstored
  // suffix is appended"; it is what a dispose would have waited for anyway.
  const idle = typeof agent.whenIdle === "function" ? agent.whenIdle.bind(agent) : null;
  if (idle) await bounded(Promise.resolve().then(idle), timeoutMs);
  // Drop the registry row, preferring the exact-identity detach; a registry without
  // it falls back to removing the id.
  const entry = entryOf(agents, id);
  let detached = false;
  try {
    if (entry && typeof agents.detachEntered === "function") {
      agents.detachEntered(entry);
      detached = true;
    }
  } catch {
    /* an entry that is not the live row is refused; the fallback below runs */
  }
  if (agentOf(agents, id)) {
    try {
      agents?.store?.delete?.(id);
      detached = true;
    } catch {
      /* older registries have no delete; detaching the session still helps */
    }
  }
  const after = agentOf(agents, id);
  return {
    wasRunning,
    stillRunning: after?.status === "running" || after?.running === true,
    released: after === null && (detached || entry === null),
  };
}

/**
 * How long a single handle close may take before the writer counts as stuck.
 */
const CLOSE_TIMEOUT_MS = 2000;

/** A move calls {@link releaseWriters} twice; closing a retired handle twice can error, so the second call is free. */
const CLOSED_HANDLES = new WeakSet();

/**
 * Only `access === "write"` handles block a rename (read handles open delete-sharing); no tracker means an empty list.
 * @param {any} persistence
 * @param {string} id
 * @returns {any[]}
 */
function writeHandlesOf(persistence, id) {
  /** @type {Set<any>} */
  const handles = new Set();
  const tracker = persistence?.tracker;
  const direct = tracker?.writers?.get?.(id);
  if (direct) handles.add(direct);
  const all = tracker?.openHandles;
  if (all && typeof all[Symbol.iterator] === "function") {
    for (const handle of all) {
      const owner = handle?.id ?? handle?.sessionId;
      if (owner === id && handle?.access === "write") handles.add(handle);
    }
  }
  return [...handles];
}

/**
 * Close the write handle a stopped agent leaves behind — the difference between "the
 * session is stopped" and "the session can be moved": Windows refuses to rename a
 * directory holding an open file, and nothing is racing, so retrying never helps.
 * Per-handle, so unlike a scope dispose it unloads nothing else. Never throws.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @param {{ closeTimeoutMs?: number }} [options]
 * @returns {Promise<{ closed: number, stillOwned: boolean }>}
 */
export async function releaseWriters(ctx, sessionId, options = {}) {
  const id = String(sessionId ?? "");
  const persistence = ctx ? getService(ctx, "sessionPersistence") : undefined;
  if (!persistence || id === "") return { closed: 0, stillOwned: false };
  const timeoutMs = Number.isFinite(options.closeTimeoutMs)
    ? Number(options.closeTimeoutMs)
    : CLOSE_TIMEOUT_MS;
  let closed = 0;
  for (const handle of writeHandlesOf(persistence, id)) {
    const close = handle?.close;
    if (typeof close !== "function") continue;
    if (CLOSED_HANDLES.has(handle)) continue;
    const result = await bounded(Promise.resolve().then(() => close.call(handle)), timeoutMs);
    if (result.done) {
      CLOSED_HANDLES.add(handle);
      closed += 1;
    }
  }
  // A close retires asynchronously: the file is released only once queued writes
  // land, and waiting for that is what makes the rename reliable.
  const retirement = persistence?.coordinator?.retirements?.get?.(id);
  if (retirement) await bounded(Promise.resolve(retirement), timeoutMs);
  let stillOwned = false;
  try {
    stillOwned = persistence?.coordinator?.states?.get?.(id)?.owner !== undefined;
  } catch {
    stillOwned = false;
  }
  return { closed, stillOwned };
}

/**
 * Write out whatever the session has buffered, so the move takes every event with it.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<void>}
 */
export async function flushSession(ctx, sessionId) {
  const sessions = getService(ctx, "sessions");
  if (!sessions || typeof sessions.flush !== "function") return;
  const session = sessionOf(sessions, String(sessionId ?? ""));
  // Nothing live means nothing buffered: a detached session has already had its
  // writer drained and closed by the host, and flushing by id alone would throw.
  if (!session) return;
  try {
    await sessions.flush(session);
  } catch {
    /* a flush that throws is the host's business; the move is still attempted */
  }
}

/**
 * Take the file locks off a session a move is about to relocate: "open it once and
 * it can never be moved again" is the write-behind re-creating the log at the old
 * path. Dropping the agent's registry row would release it too, but `detach()` emits
 * `session/disposed` and every client drops the row the user is looking at, so the
 * row stands; a caller that still cannot rename goes one step further by itself.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<void>}
 */
export async function releaseForMove(ctx, sessionId) {
  // Buffered events first, then the handle: the flush appends through the
  // writer, so it has to happen before the writer goes away.
  await flushSession(ctx, sessionId);
  await releaseWriters(ctx, sessionId);
}
/**
 * Point the in-memory copies at the header the payload now carries. The write
 * handle's `header` decides where the next append reopens the log — left alone, the
 * next turn recreates the old project directory and splits the conversation across
 * a ghost log. DSH hands out a deep-frozen header, so these are replaced rather than
 * mutated, each assignment in its own try/catch: a refused write on a frozen carrier
 * is not a reason to abandon a finished move.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @param {any} header the header the payload now stores
 * @returns {{ writer: boolean, live: boolean }} what was actually repointed
 */
export function repointSession(ctx, sessionId, header) {
  const id = String(sessionId ?? "");
  const outcome = { writer: false, live: false };
  if (!ctx || id === "" || !header || typeof header !== "object") return outcome;
  const persistence = getService(ctx, "sessionPersistence");
  for (const handle of writeHandlesOf(persistence, id)) {
    try {
      handle.header = { ...(handle.header ?? {}), ...header, id };
      outcome.writer = true;
    } catch {
      /* a frozen handle keeps the old cwd; the move itself still stands */
    }
  }
  const live = sessionOf(getService(ctx, "sessions"), id);
  if (live) {
    try {
      live.header = { ...(live.header ?? {}), ...header, id };
      outcome.live = true;
    } catch {
      /* same: a frozen session object is not a failed move */
    }
  }
  return outcome;
}
/**
 * `detach()` emits `session/disposed`, which makes every client drop the row and the
 * persistence layer do its last drain; the short settle lets that land.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @param {{ settleMs?: number }} [options]
 * @returns {Promise<boolean>} whether anything was detached
 */
export async function detachSession(ctx, sessionId, options = {}) {
  const id = String(sessionId ?? "");
  const sessions = getService(ctx, "sessions");
  const settleMs = Number.isFinite(options.settleMs) ? Number(options.settleMs) : SETTLE_MS;
  let detached = false;
  try {
    // `detach` lives on the carrier entry, not on the session; a host that exposes it
    // on the session itself is served by the second lookup.
    const entry = sessions?.store?.get?.(id) ?? null;
    const target = typeof entry?.detach === "function" ? entry : (sessionOf(sessions, id) ?? null);
    const detach = target?.detach;
    if (typeof detach === "function") {
      detach.call(target);
      detached = true;
    }
  } catch {
    /* no detach on this profile: the move has already happened */
  }
  // Only wait when there is something to wait for: a profile that never lent a
  // session store must not pay 200 ms per id in a batch delete.
  if (detached && settleMs > 0) await sleep(settleMs);
  return detached;
}

/**
 * Tell the clients a session is gone. DSH relays `api-session/removed` from
 * `session/disposed`, which only a live session emits: a cold session — a row the
 * sidebar renders from the persisted list — has no instance to dispose, so its
 * deletion is silent and the row survives until a reload, opening into "invalid".
 * Emitting the event by hand is what DSH's own session manager does for that case.
 *
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {boolean} whether the event went out
 */
export function announceSessionRemoved(ctx, sessionId) {
  const id = String(sessionId ?? "");
  if (!ctx || id === "" || typeof ctx.emit !== "function") return false;
  try {
    ctx.emit("api-session/removed", id);
    return true;
  } catch {
    return false;
  }
}
