    // ── Panel hook: the live data feed ─────────────────────────────────────
    // The panel is never right by itself: DSH creates sessions while it is open and the other window
    // writes, so the row list must catch up without the user pressing anything. This hook owns the
    // feed: first load, pushed `sessions-changed` events, the peer's refresh, and the minute tick.

    /** What one pushed `sessions-changed` payload costs this window: a badge flip (`cosmetic`) is
     * already applied from the payload; `refresh: false` uses the size+mtime caches, `refresh: true`
     * walks the logs, and a Host that sends no `cosmetic` reads the same way.
     * @param {any} payload
     * @returns {{ reload: boolean, refresh: boolean }} */
    function liveAnswer(payload) {
      if (!payload) return { reload: false, refresh: false };
      const cosmetic = payload.cosmetic === true || (payload.cosmetic === undefined && payload.refresh === false);
      if (cosmetic) return { reload: false, refresh: false };
      return { reload: true, refresh: payload.refresh === true };
    }

    /** The panel's data feed. `revisions`, `openMode` and the update streams are factory-scope, so the
     * hook only needs the three setters Panel owns; `load` goes back out because every write reloads
     * through this one callback — one path, one place where the revision numbers are folded in. */
    function useLiveRefresh({ setBoot, setComponentReady, setNow }) {
      const load = useCallback(async (refresh) => {
        setBoot((previous) => ({ ...previous, phase: previous.data ? "refreshing" : "loading", error: null }));
        try {
          const data = await apiGet("/bootstrap" + (refresh ? "?refresh=1" : ""));
          // Every write cites the revision of the store it touches, so the
          // numbers this window last saw have to travel with the payload.
          revisions.tree = data?.revisions?.tree ?? null;
          revisions.annotations = data?.revisions?.annotations ?? null;
          revisions.settings = data?.revisions?.settings ?? null;
          // The component phase is what enables the detached window, and the settings page can install
          // it while the panel is open, so every reload folds the host's answer in.
          setComponentReady((data?.capabilities?.component ?? "absent") === "ready");
          // Same for the default open mode: the next launch must read what the settings page wrote.
          const mode = data?.settings?.shell?.open?.mode;
          openMode.mode = normalizeOpenMode(mode);
          // And the entry point: a write made while the panel was closed reaches the footer here.
          const entry = data?.settings?.shell?.entry?.mode;
          if (entry) entryMode.set(entry);
          entryStyle.set(data?.settings?.shell?.entry?.style);
          setBoot({ phase: "ready", data, error: null });
        } catch (error) {
          setBoot({ phase: "error", data: null, error: String(error?.message ?? error) });
        }
      }, []);

      useEffect(() => {
        load(false);
      }, [load]);

      // Every `sessions-changed` event that is not a badge flip costs one reload, debounced at 300 ms
      // (one turn arrives as several events). The refresh flag is sticky upward: one event asking for
      // the log walk makes the single reload answer all of them.
      const liveReload = useRef({ timer: 0, refresh: false });
      const reloadFromLive = useCallback(
        (refresh = true) => {
          const pending = liveReload.current;
          pending.refresh = pending.refresh || refresh === true;
          if (pending.timer) return;
          pending.timer = setTimeout(() => {
            const forced = pending.refresh;
            pending.timer = 0;
            pending.refresh = false;
            void load(forced);
          }, 300);
        },
        [load],
      );
      useEffect(() => {
        const unsubscribe = subscribeLiveUpdates((payload) => {
          if (!payload) return;
          if (Array.isArray(payload.running)) {
            const running = new Set(payload.running.map(String));
            setBoot((previous) => (previous?.data ? { ...previous, data: withRunning(previous.data, running) } : previous));
          }
          // The event only moved the running set, which the lines above already applied.
          const answer = liveAnswer(payload);
          if (!answer.reload) return;
          reloadFromLive(answer.refresh);
        });
        // A panel hidden while DSH changed (second window, minimised app) must be right the moment it is
        // looked at again, not one debounce later. A write made in the other window (delete, move,
        // rename) never reaches DSH, so no event fires for it and the peer has to say so itself.
        const unsubscribePeer = subscribePeer((message) => {
          if (message?.kind === "refresh") reloadFromLive();
        });
        const onVisible = () => {
          if (typeof document === "undefined" || document.visibilityState === "visible") reloadFromLive();
        };
        try {
          document?.addEventListener?.("visibilitychange", onVisible);
          window?.addEventListener?.("focus", onVisible);
        } catch {
          /* a document without events still gets the bridge's updates */
        }
        return () => {
          unsubscribe();
          unsubscribePeer();
          try {
            document?.removeEventListener?.("visibilitychange", onVisible);
            window?.removeEventListener?.("focus", onVisible);
          } catch {
            /* nothing was added */
          }
          if (liveReload.current.timer) {
            clearTimeout(liveReload.current.timer);
            liveReload.current = { timer: 0, refresh: false };
          }
        };
      }, [reloadFromLive]);

      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(timer);
      }, []);
      return { load };
    }
