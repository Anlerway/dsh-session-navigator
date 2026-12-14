    // ── Panel store ────────────────────────────────────────────────────────
    // A single boolean living outside React, so the sidebar button and the panel both
    // drive it without a context provider. A close carries why: in DSH's overlay it costs
    // nothing, but in detached-window mode it takes the window with it, so the window must
    // tell a close the user asked for (`user`) from one the code performed (`auto`).
    const panelStore = (() => {
      let open = false;
      let reason = "user";
      const listeners = new Set();
      const emit = () => {
        for (const listener of listeners) listener(reason);
      };
      const set = (next, why = "auto") => {
        if (open === next) return;
        open = next;
        // An open has no reason to give; a close does, and it is the only one the window reads.
        reason = next ? "open" : why;
        emit();
      };
      return {
        getSnapshot: () => open,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set,
        // The footer button is a user gesture whichever way it flips.
        toggle() {
          set(!open, "user");
        },
      };
    })();

    // ── Settings store ─────────────────────────────────────────────────────
    // The settings page writes the document and gets the host's normalised answer back; the panel is
    // another component that read its copy once, at mount, and may still be mounted behind the
    // settings surface. Carrying that answer here is what makes a size choice land on the card that
    // is already on screen; a reload would cost a bootstrap, so the document travels, not a request.
    const settingsStore = (() => {
      let doc = null;
      let version = 0;
      const listeners = new Set();
      return {
        getSnapshot: () => version,
        get: () => doc,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(next) {
          if (!next || typeof next !== "object") return;
          doc = next;
          version += 1;
          for (const listener of listeners) listener(version);
        },
      };
    })();

    // ── Bridge (panel ↔ detached window) ─────────────────────────────────
    /** How often the poll asks the Host for anything the stream did not deliver. */
    const BRIDGE_POLL_MS = 4000;

    /** The burst flushers of every live bridge subscription. Nothing in the product reads this —
     * a test delivers its frames and then asks for the burst directly, the only way to assert on
     * it without sleeping past BURST_MS. */
    const burstFlushers = new Set();

    /** Apply every bridge burst still being gathered. */
    function flushBridgeBursts() {
      for (const flush of [...burstFlushers]) {
        try {
          flush();
        } catch {
          /* one subscription's bad frame must not stop the others */
        }
      }
    }

    /** Beat that survives a hidden document (Chromium throttles `setInterval` in one, and the
     * detached window lives hidden): the timer runs in a Worker, falling back to a plain timer.
     * @param {number} everyMs
     * @param {() => void} tick
     * @returns {() => void} stop */
    function startBeat(everyMs, tick) {
      let fromWorker = null;
      let fallback = null;
      try {
        if (typeof Worker === "function" && typeof Blob === "function" && typeof URL?.createObjectURL === "function") {
          const url = URL.createObjectURL(new Blob(["setInterval(function () { postMessage(0); }, " + Math.max(50, everyMs) + ");"], { type: "text/javascript" }));
          const worker = new Worker(url);
          worker.onmessage = () => tick();
          // A CSP refusal surfaces here, after the constructor already returned.
          worker.onerror = () => {
            if (fallback) return;
            try {
              worker.terminate();
            } catch {
              /* gone already */
            }
            fallback = setInterval(tick, everyMs);
          };
          fromWorker = () => {
            try {
              worker.terminate();
            } catch {
              /* gone already */
            }
            URL.revokeObjectURL(url);
          };
        }
      } catch {
        fromWorker = null;
      }
      if (!fromWorker) {
        const timer = setInterval(tick, everyMs);
        timer?.unref?.();
        fallback = timer;
      }
      return () => {
        if (fallback) clearInterval(fallback);
        fallback = null;
        fromWorker?.();
        fromWorker = null;
      };
    }


    /** The Host's command bus (src/host/bridge.js): EventSource is the fast path, and the poll asks
     * the same bus because a throttled or restarted stream dies silently; `seq` covers the overlap.
     * @param {(command: { kind: string, payload: any }) => void} onCommand
     * @returns {() => void} unsubscribe */
    function subscribeBridge(onCommand) {
      let source = null;
      /** Highest sequence number this document has acted on. */
      let cursor = 0;
      /** Whether the first `ready` frame has been folded in. */
      let settled = false;
      let closed = false;

      /** How long a burst of commands is collected before it is applied. One turn ending
       * announces three commands milliseconds apart, and a render per command walked the badge
       * through states faster than they could be read; 50 ms is under a reader's notice. */
      const BURST_MS = 50;

      /** Commands collected in the burst still being gathered. */
      let queued = [];
      /** Null when no burst is being gathered. */
      let burstTimer = null;

      /** Apply the burst, oldest first. */
      const flushBurst = () => {
        if (burstTimer !== null) {
          clearTimeout(burstTimer);
          burstTimer = null;
        }
        const batch = queued;
        queued = [];
        for (const command of batch) dispatch(command);
      };
      burstFlushers.add(flushBurst);

      /** Hold one command until its burst is over: nothing is lost or reordered, only the drawing waits. */
      const enqueue = (command) => {
        if (closed || !command || typeof command.kind !== "string") return;
        queued.push(command);
        if (burstTimer !== null) return;
        burstTimer = setTimeout(flushBurst, BURST_MS);
      };

      /** Hand one command on, unless it is one of the frames already seen. */
      const dispatch = (command) => {
        if (closed || !command || typeof command.kind !== "string") return;
        if (Number.isFinite(command.seq)) {
          if (command.seq <= cursor) return;
          cursor = command.seq;
        }
        try {
          onCommand(command);
        } catch {
          /* one bad command must not stop the stream */
        }
      };

      /** The opening frame replays up to 30 s of live traffic, including an "open session" the
       * user clicked before this document existed; a mounting panel must not act on it. */
      const onReady = (event) => {
        let payload = null;
        try {
          payload = JSON.parse(event.data);
        } catch {
          /* a malformed frame is not worth tearing the stream down for */
          return;
        }
        if (!Number.isFinite(payload?.cursor)) return;
        if (payload.cursor < cursor) {
          // The Host restarted: the bus starts over at zero and everything that moved while this
          // document was away was never announced, so reload — anything else stays wrong.
          cursor = payload.cursor;
          settled = true;
          try {
            onCommand({ kind: "sessions-changed", payload: { reason: "host-restart", refresh: true, structural: true } });
          } catch {
            /* a handler that throws on a reload hint loses only the hint */
          }
          return;
        }
        if (!settled) {
          cursor = Math.max(cursor, payload.cursor);
          settled = true;
        }
      };

      /** One command frame from the bus. */
      const onFrame = (event) => {
        let command = null;
        try {
          command = JSON.parse(event.data);
        } catch {
          return;
        }
        enqueue(command);
      };

      /** Open the stream at this document's position. From here a closed stream looks exactly like
       * an idle one, so it is reopened on the two signals that exist: an error leaving
       * `readyState` CLOSED, and the poll tick. */
      const openStream = () => {
        if (typeof EventSource !== "function") return;
        try {
          source = new EventSource(API + "/bridge/events?since=" + cursor);
        } catch {
          source = null;
          return;
        }
        source.addEventListener("ready", onReady);
        source.addEventListener("command", onFrame);
        source.onerror = (event) => {
          const target = event?.currentTarget;
          // 2 is EventSource.CLOSED; CONNECTING (0) is the browser retrying on
          // its own, which a second stream would only fight.
          if (target && target === source && target.readyState === 2) reopenStream();
        };
      };

      /** Replace a stream that will not come back, keeping the position. */
      const reopenStream = () => {
        if (closed) return;
        const dead = source;
        source = null;
        try {
          dead?.close();
        } catch {
          /* already closed */
        }
        openStream();
      };

      openStream();

      /** @param {boolean} baseline take the bus’s position without replaying it */
      const poll = async (baseline) => {
        if (closed) return;
        try {
          const response = await fetch(API + "/bridge/poll?since=" + cursor, {
            credentials: "same-origin",
            headers: { accept: "application/json" },
          });
          const payload = await response.json();
          if (!payload || payload.ok !== true) return;
          const commands = payload.result?.commands ?? [];
          if (baseline && !settled) {
            // No ready frame yet, so this answer is all history: take the position, do not act on it.
            settled = true;
            let at = Number(payload.result?.cursor);
            if (!Number.isFinite(at)) {
              at = 0;
              for (const command of commands) {
                if (Number.isFinite(command?.seq) && command.seq > at) at = command.seq;
              }
            }
            cursor = Math.max(cursor, at);
            return;
          }
          for (const command of commands) enqueue(command);
        } catch {
          /* a failed poll is retried on the next tick; the stream may still work */
        }
      };
      const stopPolling = typeof setInterval === "function" ? startBeat(BRIDGE_POLL_MS, () => {
          // The detached window is a monitor by design: the user is looking elsewhere while it
          // runs, so only a page in a browser tab may idle while hidden.
          if (!windowHost()) {
            try {
              if (document.visibilityState === "hidden") return;
            } catch {
              /* no document: nothing to be hidden */
            }
          }
          // A stream that died did not say so (see openStream): the tick is the
          // one place that can tell "quiet" from "closed".
          if (source && source.readyState === 2) reopenStream();
          void poll(!settled);
      }) : () => {};

      return () => {
        closed = true;
        stopPolling();
        burstFlushers.delete(flushBurst);
        if (burstTimer !== null) {
          clearTimeout(burstTimer);
          burstTimer = null;
        }
        queued = [];
        try {
          source?.close();
        } catch {
          /* already closed */
        }
      };
    }
