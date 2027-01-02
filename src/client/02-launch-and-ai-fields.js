    // ── Launch surface (the default open mode) ─────────────────────────────
    // How the explorer opens when launched from DSH's sidebar. The sidebar entry mounts outside the panel and
    // never sees `/bootstrap`, but it runs first and must already know floating panel from detached window:
    // `GET /settings` answers exactly that (no session scan), so the launch path reads it and caches it here.
    const openMode = { mode: "panel", readAt: 0 };

    // Kept in step with OPEN_MODES in src/domain/settings.js; an unknown answer — a newer host's fourth
    // mode, a hand-edited file — lands on the floating panel instead of reaching the launch path as unknown.
    const OPEN_MODE_WORDS = ["panel", "detached", "docked"];
        /**
     * @param {any} mode
     * @returns {string}
     */
    const normalizeOpenMode = (mode) => (OPEN_MODE_WORDS.includes(mode) ? mode : "panel");

    // Kept in step with ENTRY_MODES in src/domain/settings.js: the client bundle cannot import the
    // domain module, so the words are repeated here. `off` means "all off" — no launcher, panel.open is the way in.
    const ENTRY_MODES = ["sidebar", "ball", "both", "off"];

    // Kept in step with BALL_STYLES in src/domain/settings.js; the names are also file stems under
    // assets/ball, so the client builds the URL without carrying a table of routes.
    const BALL_STYLES = ["folder", "deepseek", "chatgpt", "claude", "grok"];

    // The entry position, shared by the sidebar footer and the settings page. The footer mounts outside the
    // panel and asks `GET /settings` once; `set` is how a change in the settings window reaches it without a
    // reload, and `readAt` keeps a DSH sidebar remount from paying a request each time.
    const entryMode = {
      mode: "sidebar",
      readAt: 0,
      listeners: new Set(),
      subscribe(listener) {
        entryMode.listeners.add(listener);
        return () => entryMode.listeners.delete(listener);
      },
      snapshot() {
        return entryMode.mode;
      },
      set(next) {
        const mode = ENTRY_MODES.includes(next) ? next : "sidebar";
        if (mode === entryMode.mode) return;
        entryMode.mode = mode;
        for (const listener of entryMode.listeners) listener();
      },
    };

    // The ball's physics, shared by the settings page and the mounted ball: the ball learns whether it should
    // fall from the same GET /settings document. Apart from entryMode because the two change independently —
    // gravity off must not hide the ball, moving the entry does not decide how it moves.
    const entryPhysics = {
      on: true,
      listeners: new Set(),
      subscribe(listener) {
        entryPhysics.listeners.add(listener);
        return () => entryPhysics.listeners.delete(listener);
      },
      snapshot() {
        return entryPhysics.on;
      },
      set(next) {
        // An older host answers without the key; absence is not "off".
        if (typeof next !== "boolean" || next === entryPhysics.on) return;
        entryPhysics.on = next;
        for (const listener of entryPhysics.listeners) listener();
      },
    };

    // The floating ball's style, shared by the settings page and the mounted ball: the ball lives in the footer,
    // outside the settings page, so the face reaches it through a store. An absent key (older host) keeps the
    // last choice; an unknown string is folder, the one image always served.
    const entryStyle = {
      style: "folder",
      listeners: new Set(),
      subscribe(listener) {
        entryStyle.listeners.add(listener);
        return () => entryStyle.listeners.delete(listener);
      },
      snapshot() {
        return entryStyle.style;
      },
      set(next) {
        if (next === undefined || next === null) return;
        const style = BALL_STYLES.includes(next) ? next : "folder";
        if (style === entryStyle.style) return;
        entryStyle.style = style;
        for (const listener of entryStyle.listeners) listener();
      },
    };

    // The header strip's style: the strip mounts outside the panel and is re-created per conversation, so the
    // choice lives in a store; `auto` is the shipped behaviour (words, dropped when the bar is narrow),
    // `icon` hides them at every width.
    // The strip's buttons and the row menu's rows, named as src/domain/settings.js names them
    // (HEADER_ACTION_KEYS / MENU_ACTION_KEYS); both lists are opt-outs — absent from `hidden` is drawn.
    const HEADER_ACTION_KEYS = ["archive", "favorite", "todo", "reveal", "delete"];
    const MENU_ACTION_KEYS = ["reveal", "delete"];

    const headerStyle = {
      style: "auto",
      hidden: [],
      readAt: 0,
      // One snapshot object, replaced only when the answer changes: useSyncExternalStore compares by
      // identity, so a fresh literal per call would re-render the strip on every pass.
      view: { style: "auto", hidden: [] },
      listeners: new Set(),
      subscribe(listener) {
        headerStyle.listeners.add(listener);
        return () => headerStyle.listeners.delete(listener);
      },
      snapshot() {
        return headerStyle.view;
      },
      set(next) {
        // A string is the legacy call shape (style only); an object is the whole `shell.header` document,
        // which every current caller sends.
        const header = next && typeof next === "object" ? next : { style: next };
        const style = header.style === "icon" ? "icon" : header.style === "off" ? "off" : "auto";
        const hidden = Array.isArray(header.hidden)
          ? header.hidden.filter((key) => HEADER_ACTION_KEYS.includes(key))
          : headerStyle.hidden;
        if (style === headerStyle.style && hidden === headerStyle.hidden) return;
        headerStyle.style = style;
        headerStyle.hidden = hidden;
        headerStyle.view = { style, hidden };
        for (const listener of headerStyle.listeners) listener();
      },
    };

    // The session context menu — which of this plugin's rows DSH's session menu draws. The menu mounts in the
    // sidebar, outside the panel, so the choice lives here rather than in props: a checkbox in the settings
    // window reaches a menu that is about to open, without a reload.
    const menuPrefs = {
      hidden: [],
      hideOfficialDelete: true,
      view: { hidden: [], hideOfficialDelete: true },
      readAt: 0,
      listeners: new Set(),
      subscribe(listener) {
        menuPrefs.listeners.add(listener);
        return () => menuPrefs.listeners.delete(listener);
      },
      snapshot() {
        return menuPrefs.view;
      },
      set(next) {
        const list = Array.isArray(next) ? next : Array.isArray(next?.hidden) ? next.hidden : menuPrefs.hidden;
        const hidden = MENU_ACTION_KEYS.filter((key) => list.includes(key));
        // An older host answers without the new key; that keeps the default (hidden), never turns it off.
        const hideOfficialDelete = typeof next?.hideOfficialDelete === "boolean" ? next.hideOfficialDelete : menuPrefs.hideOfficialDelete;
        if (hidden.join("|") === menuPrefs.hidden.join("|") && hideOfficialDelete === menuPrefs.hideOfficialDelete) return;
        menuPrefs.hidden = hidden;
        menuPrefs.hideOfficialDelete = hideOfficialDelete;
        menuPrefs.view = { hidden, hideOfficialDelete };
        for (const listener of menuPrefs.listeners) listener();
        syncNativeMenuVisibility();
      },
    };

    // The sessions strip: a row above the conversation, drawn in DSH's own header — outside the panel and
    // remounted per conversation. Its three answers (switch, mode, limit) therefore live in a store, and one read
    // of /settings feeds it, so a change made in the settings window reaches a strip that is already on screen.
    // The strip's three answers travel together: whether it draws, what it lists (recent / opened) and how
    // many tabs `recent` may draw. The bounds are the domain's (STRIP_LIMIT_MIN / MAX), repeated here because
    // the client bundle does not import the server's settings module.
    const STRIP_MODES = ["recent", "opened"];
    const STRIP_LIMIT_MIN = 3;
    const STRIP_LIMIT_MAX = 20;
    const STRIP_LIMIT_DEFAULT = 12;

    const stripPrefs = {
      enabled: false,
      mode: "opened",
      limit: STRIP_LIMIT_DEFAULT,
      readAt: 0,
      // One snapshot object, replaced only when the answer changes: useSyncExternalStore compares by identity.
      view: { enabled: false, mode: "opened", limit: STRIP_LIMIT_DEFAULT },
      listeners: new Set(),
      subscribe(listener) {
        stripPrefs.listeners.add(listener);
        return () => stripPrefs.listeners.delete(listener);
      },
      snapshot() {
        return stripPrefs.view;
      },
      set(next) {
        // A bare boolean is the legacy call shape (the switch alone); an object is the whole `shell.strip`
        // document. A missing or hand-edited field falls back to the shipped answer instead of the last one,
        // because the settings page always sends the full document and a partial answer means "nothing set".
        const enabled = next === true || (Boolean(next) && next.enabled === true);
        const mode = next && typeof next === "object" && STRIP_MODES.includes(next.mode) ? next.mode : "opened";
        const raw = next && typeof next === "object" ? Number(next.limit) : NaN;
        const limit = Number.isFinite(raw)
          ? Math.min(STRIP_LIMIT_MAX, Math.max(STRIP_LIMIT_MIN, Math.round(raw)))
          : STRIP_LIMIT_DEFAULT;
        if (enabled === stripPrefs.enabled && mode === stripPrefs.mode && limit === stripPrefs.limit) return;
        stripPrefs.enabled = enabled;
        stripPrefs.mode = mode;
        stripPrefs.limit = limit;
        stripPrefs.view = { enabled, mode, limit };
        for (const listener of stripPrefs.listeners) listener();
      },
    };

    // The key bindings override map, shared with the surface that opens the panel. The panel recomputes its
    // keymap from /bootstrap, but "open panel" must work while the panel is shut and the footer never sees a
    // bootstrap payload: the footer reads this from /settings, the settings page writes it back on save.
    const keyBindings = {
      bindings: null,
      listeners: new Set(),
      subscribe(listener) {
        keyBindings.listeners.add(listener);
        return () => keyBindings.listeners.delete(listener);
      },
      snapshot() {
        return keyBindings.bindings;
      },
      set(next) {
        // An older host answers without the key; absence is not a reset, so the last map stays.
        if (!next || typeof next !== "object") return;
        keyBindings.bindings = next;
        for (const listener of keyBindings.listeners) listener();
      },
    };

    // ── AI fields ─────────────────────────────────────────────────
    // Progress, totals and stored summaries for the settings group, the status bar and the detail pane:
    // one store, not one poll per surface — a batch is a single host-side queue, so separate polls would
    // show different counts. A timer exists only while the host says a batch runs, plus one read per mount.
    const summaryStore = (() => {
      const listeners = new Set();
      /** @type {any} */
      let value = {
        loaded: false,
        error: "",
        // GET /summarize/state — the queue, not the document.
        state: null,
        // GET /summaries — what is stored, and what it cost.
        sessions: {},
        spend: null,
        pending: [],
        choice: null,
      };
      /** @type {any} */
      let timer = null;
      let ticks = 0;
      let watchers = 0;

      function emit(patch) {
        value = { ...value, ...patch };
        for (const listener of listeners) listener();
      }

      function stopTimer() {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      }

      function ensureTimer() {
        if (timer !== null || watchers === 0) return;
        if (!value.state?.running) return;
        timer = setTimeout(tick, 1000);
        // A throttled background tab must not keep the panel alive: the timer is no resource the page owes.
        timer?.unref?.();
      }

      async function refreshDocument() {
        try {
          const data = await apiGet("/summaries");
          emit({
            loaded: true,
            readAt: Date.now(),
            error: "",
            sessions: data?.sessions ?? {},
            spend: data?.spend ?? null,
            pending: Array.isArray(data?.pending) ? data.pending : [],
            choice: data?.choice ?? null,
          });
          return data;
        } catch (failure) {
          emit({ loaded: true, error: String(failure?.message ?? failure) });
          return null;
        }
      }

      async function refreshState() {
        try {
          const data = await apiGet("/summarize/state");
          const before = value.state;
          emit({ state: data });
          // The batch just ended: the ledger and stored summaries moved, so read them once now.
          if (before?.running && !data?.running) await refreshDocument();
          return data;
        } catch (failure) {
          emit({ error: String(failure?.message ?? failure) });
          return null;
        }
      }

      async function tick() {
        timer = null;
        if (watchers === 0) return;
        const state = await refreshState();
        if (!state?.running) {
          stopTimer();
          return;
        }
        // The spent total climbs while a batch runs: refresh it every fifth tick (5 s), not every second,
        // because that read scans the library.
        ticks += 1;
        if (ticks % 5 === 0) await refreshDocument();
        ensureTimer();
      }

      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        snapshot() {
          return value;
        },
        /** Called once per mounting surface; the last one out stops the timer. */
        attach() {
          watchers += 1;
          if (watchers === 1) {
            // A mount is no reason to re-read the library: the listing scan behind /summaries is the
            // expensive half, so a document read less than half a minute ago is reused; the queue state is
            // cheap and always read, because that is how a running batch is noticed.
            if (!value.loaded || Date.now() - (value.readAt ?? 0) > 30000) refreshDocument();
            refreshState().then(ensureTimer, () => {});
          }
          return () => {
            watchers = Math.max(0, watchers - 1);
            if (watchers === 0) stopTimer();
          };
        },
        refresh() {
          return Promise.all([refreshDocument(), refreshState()]);
        },
        /** Queue these sessions, then take the host's answer as the new state: it returns the queue it
         * accepted, so the panel never has to guess which of the N ids were done or already running. */
        async start(ids, titles, lang) {
          const state = await apiSend("POST", "/summarize", { ids, titles, lang }, { ifMatch: false });
          emit({ state, error: "" });
          ensureTimer();
          return state;
        },
        async startPending(lang) {
          const state = await apiSend("POST", "/summarize/pending", { lang }, { ifMatch: false });
          emit({ state, error: "" });
          ensureTimer();
          return state;
        },
        async cancel() {
          const state = await apiSend("POST", "/summarize/cancel", {}, { ifMatch: false });
          emit({ state });
          stopTimer();
          return state;
        },
        async forget(sessionId) {
          await apiSend("DELETE", `/summaries/${encodeURIComponent(sessionId)}`, {}, { ifMatch: false });
          await refreshDocument();
        },
        /** Take one generated field over: the title becomes the session's name, or tags merge into the
         * user's list. Two writes, two sidecars behind one route — the panels re-read everything after,
         * because a title also changes the tree row and DSH's own header. */
        async apply(sessionId, field, tags) {
          const body = tags === undefined ? { field } : { field, tags };
          const result = await apiSend("POST", `/summaries/${encodeURIComponent(sessionId)}/apply`, body, { ifMatch: false });
          await refreshDocument();
          return result;
        },
        /** Local-only: surfaces report a refused request without re-reading. */
        noteError(message) {
          emit({ error: String(message ?? "") });
        },
        clearError() {
          emit({ error: "" });
        },
      };
    })();

    /** Subscribe one component to the summary store and keep the poller alive while it is on screen.
     * @returns {any} */
    function useSummaries() {
      const snapshot = useSyncExternalStore(summaryStore.subscribe, summaryStore.snapshot, summaryStore.snapshot);
      useEffect(() => summaryStore.attach(), []);
      return snapshot;
    }

    /** Queue these sessions for summarization, with the titles the panel shows: a summary names its session,
     * and a renamed row has a name the log does not contain; the caller owns the refusal message.
     * @param {string[]} ids
     * @param {Record<string, string>} titles
     * @param {"zh"|"en"} lang */
    async function summarizeSessions(ids, titles, lang) {
      return summaryStore.start(ids, titles, lang);
    }

    /** One entry point for every surface that queues summaries: dedupes by id and turns a refusal into a
     * sentence through the caller's `onHint`, which has the translator for the host's code (`llm/RATE_LIMIT`).
     * @param {{ id: string, title?: string }[]} rows
     * @param {(message: string) => void} [onHint] */
    async function startSummary(rows, onHint) {
      /** @type {string[]} */
      const ids = [];
      /** @type {Record<string, string>} */
      const titles = {};
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (id === "" || ids.includes(id)) continue;
        ids.push(id);
        titles[id] = typeof row.title === "string" && row.title !== "" ? row.title : id;
      }
      if (ids.length === 0) return;
      try {
        await summarizeSessions(ids, titles, aiLang());
        onHint?.(ids.length === 1 ? T("launch.summarizingSession") : T("launch.summarizingSessions", [ids.length]));
      } catch (failure) {
        onHint?.(T("common.work", [failure?.message ?? String(failure)]));
      }
    }

        /**
     * @param {string} sessionId
     * @param {"title"|"description"|"tags"} field
     * @param {string} done
     * @param {(message: string) => void} [onHint]
     * @param {{ tags?: string[], onApplied?: () => void }} [options]
     * `done` arrives already translated; onApplied runs after the write, when bootstrap must be re-read.
     */
    async function applySummary(sessionId, field, done, onHint, options = {}) {
      try {
        await summaryStore.apply(sessionId, field, options.tags);
        onHint?.(done);
        options.onApplied?.();
      } catch (failure) {
        onHint?.(T("launch.apply", [failure?.message ?? String(failure)]));
      }
    }

    /** Re-read the default open mode; a failed read keeps the floating panel, which cannot fail. */
    async function refreshOpenMode() {
      try {
        const payload = await apiGet("/settings");
        const mode = payload?.settings?.shell?.open?.mode;
        openMode.mode = normalizeOpenMode(mode);
        // The same document carries the header strip's style, so the strip learns it without a second trip.
        headerStyle.set(payload?.settings?.shell?.header?.style);
        stripPrefs.set(payload?.settings?.shell?.strip);
        headerStyle.readAt = Date.now();
        // The entry position only once the host knows the key: an older build answers without it, and that absence
        // must not wipe a choice this session already made.
        const entry = payload?.settings?.shell?.entry?.mode;
        if (entry) entryMode.set(entry);
        entryPhysics.set(payload?.settings?.shell?.entry?.physics);
        entryStyle.set(payload?.settings?.shell?.entry?.style);
        // Seeding the key bindings here is what makes "open panel" answer on the first press after a launch.
        keyBindings.set(payload?.settings?.keys?.bindings);
        entryMode.readAt = Date.now();
        openMode.readAt = Date.now();
      } catch {
        /* unreachable host: the floating panel is the answer that always works */
      }
      return openMode.mode;
    }

    /** Re-read the entry position for the footer and its floating ball: the first paint must know which shape
     * to draw, and the bottom-left corner cannot fail. Later changes arrive through `set`, so this is not polled.
     * @returns {Promise<string>} the shape the footer should draw */
    async function refreshEntryMode() {
      if (Date.now() - entryMode.readAt < 5000) return entryMode.snapshot();
      try {
        const payload = await apiGet("/settings");
        const entry = payload?.settings?.shell?.entry?.mode;
        if (entry) entryMode.set(entry);
        entryPhysics.set(payload?.settings?.shell?.entry?.physics);
        entryStyle.set(payload?.settings?.shell?.entry?.style);
        entryMode.readAt = Date.now();
      } catch {
        /* keep the last known choice: bottom-left is the answer that always works */
      }
      return entryMode.snapshot();
    }

    /** Re-read the header strip's style for the strip: it mounts once per conversation, so the TTL keeps a
     * session switch from costing a round trip while still picking up a settings change.
     * @returns {Promise<string>} the style the strip should draw */
    async function refreshHeaderStyle() {
      if (Date.now() - headerStyle.readAt < 5000) return headerStyle.snapshot();
      try {
        const payload = await apiGet("/settings");
        // One document, three stores: the strip, the row menu and "open panel" all read this answer, so one read
        // keeps them in step and none of them polls on its own.
        headerStyle.set(payload?.settings?.shell?.header);
        menuPrefs.set(payload?.settings?.shell?.menu);
        stripPrefs.set(payload?.settings?.shell?.strip);
        keyBindings.set(payload?.settings?.keys?.bindings);
        headerStyle.readAt = Date.now();
        menuPrefs.readAt = Date.now();
      } catch {
        /* keep the last known choice: a failed read is not a reset */
      }
      return headerStyle.snapshot();
    }

    /** Re-read the strip's switch for the strip itself: it mounts once per conversation, so the TTL keeps a
     * session switch from costing a round trip while still picking up a settings change.
     * @returns {Promise<{ enabled: boolean, mode: string, limit: number }>} the strip's answers as last read */
    async function refreshStripPrefs() {
      if (Date.now() - stripPrefs.readAt < 5000) return stripPrefs.snapshot();
      try {
        const payload = await apiGet("/settings");
        stripPrefs.set(payload?.settings?.shell?.strip);
        stripPrefs.readAt = Date.now();
      } catch {
        // A failed read is not a reset: the last choice stands, and an older host answers without the key.
      }
      return stripPrefs.snapshot();
    }

    // A hint the launch left for the panel it is about to mount: the launch can fail outside the panel, so
    // the message travels as module state, read once at mount and cleared right after. Read and clear are
    // separate so a double-invoked state initialiser cannot swallow it.
    let launchHint = "";

    function peekLaunchHint() {
      return launchHint;
    }

    function clearLaunchHint() {
      launchHint = "";
    }

    // Launch the explorer where the default open mode says. Every fallback is the floating panel: the detached
    // window needs the Electron component, the right sidebar needs a host that ships it, and both can be "no" on
    // an older DSH. A refused launch names its reason — an entry point that swallows its failure looks broken.
    async function launchExplorer() {
      const mode = await refreshOpenMode();
      if (mode === "docked" && openDockSurface()) return;
      // A docked tab left open from an earlier launch would paint a second explorer over the overlay.
      closeDockSurface();
      if (mode === "detached") {
        try {
          await apiSend("POST", "/detached/open", { lang: uiLang() }, { ifMatch: false });
          panelStore.set(false);
          return;
        } catch (error) {
          // The one failure worth naming: the component is a download, not a bug.
          if (error?.code === "component-not-installed") {
            // Hand over the installer instead of a sentence, keeping the panel underneath: the dialog sits
            // on top of it, so the mode's fallback still holds once the dialog closes.
            openComponentDialog({ onOpened: () => panelStore.set(false) });
          } else {
            launchHint = T("launch.separateWindowOpenPanelUsedInstead") + String(error?.message ?? error ?? T("common.unknownReason"));
          }
        }
      }
      panelStore.set(true);
    }

    // "Open in detached window", from the keyboard: the command names the window, so it opens the window —
    // the default open mode is a decision about the entry, not this key. Any refusal other than a missing component
    // raises the panel with the reason, because a shortcut pressed with the panel shut has nowhere else.
    async function detachExplorer() {
      if (windowHost()) return;
      try {
        await apiSend("POST", "/detached/open", { lang: uiLang() }, { ifMatch: false });
        panelStore.set(false);
        return;
      } catch (error) {
        if (error?.code === "component-not-installed") {
          openComponentDialog({ onOpened: () => panelStore.set(false) });
          return;
        }
        launchHint = T("launch.separateWindowOpenPanelUsedInstead") + String(error?.message ?? error ?? T("common.unknownReason"));
      }
      panelStore.set(true);
    }
