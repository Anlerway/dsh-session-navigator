import { getService } from "../capabilities.js";

/**
 * Flush DSH's L1 projection cache for one session, when this build exposes one. A rename has already
 * succeeded in the session log: a cache write that cannot run or fails costs a stale row until the
 * host writes again, and must never turn that successful rename into a failed request or hide its feed event.
 * @param {any} ctx
 * @param {string} sessionId
 * @param {any} [sessionOverride] the event's session snapshot, when the listener already holds it
 */
export async function flushSessionProjection(ctx, sessionId, sessionOverride) {
  try {
    const cache = getService(ctx, "sessionProjectionCache");
    const sessions = getService(ctx, "sessions");
    const session = sessionOverride ?? (sessions && typeof sessions.get === "function" ? sessions.get(sessionId) : null);
    if (!cache || typeof cache.write !== "function" || !session) return;
    await cache.write(session);
  } catch {
    /* see above: the title event is in the log; the cache is allowed to catch up later */
  }
}
