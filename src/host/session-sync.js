/**
 * Keeping the panel in step with DSH through Cordis events (`session/created`,
 * `session/disposed`, `agent/*`, `session/event`) instead of a second-long filesystem
 * walk; a batch is structural, content or cosmetic, and is coalesced into one answer.
 */

/** How long events are collected before the Host answers them once. */
const DEBOUNCE_MS = 300;

/** The session events this module listens to and what each implies: content (read the row again through the cache) unless it says `cosmetic`; `turn/start` is cosmetic because the log tail has not settled yet.
 * @type {Readonly<Record<string, { reason: string, cosmetic?: boolean }>>}
 */
const SESSION_EVENT_RULES = Object.freeze({
  "session/title": { reason: "title" },
  "turn/start": { reason: "turn", cosmetic: true },
  "turn/end": { reason: "turn" },
  "user/message": { reason: "message" },
});

/**
 * Start watching. Returns a controller; `dispose()` unsubscribes everything.
 *
 * @param {object} options
 * @param {any} options.ctx the plugin context (needs `on`)
 * @param {any} [options.bridge] the panel ↔ window bus
 * @param {any} [options.reader] the snapshot reader, for `invalidate()`
 * @param {() => Set<string>} [options.runningIds] the live running set
 * @param {number} [options.debounceMs]
 * @param {(level: string, message: string) => void} [options.log]
 */
export function createSessionSync(options = {}) {
  const { ctx, bridge, reader, runningIds, log } = options;
  const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs >= 0 ? options.debounceMs : DEBOUNCE_MS;

  /** @type {Set<() => void>} */
  const disposers = [];
  /** @type {NodeJS.Timeout | number | null} */
  let timer = null;
  /** @type {{ reason: string, reasons: Set<string>, refresh: boolean, structural: boolean, cosmetic: boolean } | null} */
  let pending = null;
  let disposed = false;

  /** Record one event; the first reason in a batch names it, because that is the event the user caused.
   * @param {string} reason
   * @param {{ refresh?: boolean, structural?: boolean, cosmetic?: boolean }} [effect]
   */
  function mark(reason, effect = {}) {
    if (disposed) return;
    if (!pending) pending = { reason, reasons: new Set(), refresh: false, structural: false, cosmetic: true };
    pending.reasons.add(reason);
    pending.refresh = pending.refresh || effect.refresh === true;
    pending.structural = pending.structural || effect.structural === true;
    // One content event in the batch makes the whole batch worth reading.
    pending.cosmetic = pending.cosmetic && effect.cosmetic === true;
    if (timer) return;
    try {
      timer = setTimeout(flush, debounceMs);
      timer?.unref?.();
    } catch {
      // A host without timers (a unit test) still gets the batch on `flush()`.
      timer = null;
    }
  }

  /** Answer everything recorded so far, once. @returns {{ reason: string, reasons: string[], refresh: boolean, structural: boolean, cosmetic: boolean, running: string[], published: boolean } | null} */
  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const batch = pending;
    pending = null;
    if (!batch || disposed) return null;

    // Only a changed session set drops the header cache: a title or a finished turn lives
    // in the log and projection cache, both keyed by size+mtime, so the walk is still right.
    if (batch.structural) {
      try {
        reader?.invalidate?.();
      } catch (error) {
        log?.("warn", "session sync: invalidate failed: " + (error?.message ?? error));
      }
    }

    const running = liveRunningIds();
    const payload = {
      reason: batch.reason,
      reasons: [...batch.reasons],
      refresh: batch.refresh,
      structural: batch.structural,
      cosmetic: batch.cosmetic,
      running,
    };

    // Published even with no SSE listener attached: a document that cannot hold a stream
    // open polls /bridge/poll; the bus is a 64-slot ring with a 30 s lifetime, not a leak.
    let published = false;
    if (typeof bridge?.publish === "function") {
      try {
        bridge.publish("sessions-changed", payload);
        published = true;
      } catch (error) {
        log?.("warn", "session sync: publish failed: " + (error?.message ?? error));
      }
    }
    return { ...payload, published };
  }

  /** @returns {string[]} */
  function liveRunningIds() {
    try {
      const ids = runningIds?.();
      return ids instanceof Set ? [...ids] : [];
    } catch {
      return [];
    }
  }

    /**
   * @param {string} name
   * @param {(...args: any[]) => void} handler
   */
  function on(name, handler) {
    if (!ctx || typeof ctx.on !== "function") return;
    // `global: true` first: the dispatch scope carrier filters listeners, and an engine
    // that does not take the option is answered by the plain overload (`events.ts:173`).
    for (const options of [{ global: true }, null]) {
      try {
        const off = options === null ? ctx.on(name, handler) : ctx.on(name, handler, options);
        if (typeof off === "function") disposers.push(off);
        return;
      } catch {
        /* try the next registration shape */
      }
    }
    log?.("warn", "session sync: cannot listen to " + name);
  }

  on("session/created", () => mark("created", { refresh: true, structural: true }));
  on("session/disposed", () => mark("disposed", { refresh: true, structural: true }));
  // An agent appearing or going away moves the session in or out of the running
  // set only; the row itself is already in the listing.
  on("agent/created", () => mark("agent", { cosmetic: true }));
  on("agent/disposed", () => mark("agent", { cosmetic: true }));
  on("agent/status", (payload) => {
    const status = payload?.status;
    // Starting is cosmetic (the payload carries the running set already); finishing is
    // content, since the log has just settled — the debounce folds it with `turn/end`.
    mark(status === "running" ? "running" : "idle", status === "running" ? { cosmetic: true } : {});
  });
  on("session/event", (session, event) => {
    const rule = SESSION_EVENT_RULES[event?.type];
    if (!rule) return;
    mark(rule.reason, { refresh: rule.refresh, cosmetic: rule.cosmetic });
  });

  return {
    /** Answer the pending batch now (tests, and the API's own writes). */
    flush,
    /** What is waiting, without answering it. */
    get pending() {
      return pending ? { ...pending, reasons: [...pending.reasons] } : null;
    },
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
      for (const off of disposers.splice(0)) {
        try {
          off();
        } catch {
          /* one failing disposer must not leak the others */
        }
      }
    },
  };
}
