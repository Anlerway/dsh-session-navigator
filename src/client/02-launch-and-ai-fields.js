    // ── Launch surface (默认打开方式) ──────────────────────────────────────
    /**
     * How the explorer opens when it is launched from DSH's sidebar.
     *
     * The sidebar entry mounts outside the panel, so it never sees the panel's
     * `/bootstrap` payload — but it is the *first* thing that runs, and it must
     * already know whether 浮窗 or 独立弹窗 was chosen. `GET /settings` answers
     * exactly that and nothing else (no session scan), so the launch path reads
     * it, caches it here, and the panel's own bootstrap refreshes the same cache
     * on every open; long-lived disagreements are therefore limited to a change
     * made between two launches, which is the next launch.
     */
    const openMode = { mode: "panel", readAt: 0 };

    // Kept in step with OPEN_MODES in src/domain/settings.js. An answer this
    // build does not know — a newer host's fourth mode, or a hand-edited file —
    // lands on 浮窗 instead of reaching the launch path as an unknown word.
    const OPEN_MODE_WORDS = ["panel", "detached", "docked"];
    /** @param {any} mode @returns {string} */
    const normalizeOpenMode = (mode) => (OPEN_MODE_WORDS.includes(mode) ? mode : "panel");

    // Kept in step with ENTRY_MODES in src/domain/settings.js. The client
    // bundle cannot import the domain module, so the words are repeated here
    // — the same way OPEN_MODES is repeated at its use site. `off` is 全部
    // 关闭: no launcher at all, with panel.open left as the way in.
    const ENTRY_MODES = ["sidebar", "ball", "both", "off"];

    // Kept in step with BALL_STYLES in src/domain/settings.js. These names are
    // also file stems under assets/ball, so the client can build the URL
    // without carrying a table of routes.
    const BALL_STYLES = ["folder", "deepseek", "chatgpt", "claude", "grok"];

    /**
     * 入口位置, shared by the sidebar footer and the settings page.
     *
     * The footer mounts outside the panel and never sees `/bootstrap`, so it
     * asks `GET /settings` once on mount — the same small document the launch
     * path already reads — and caches the answer here. A change made in the
     * settings window reaches the footer through `set`, which is how the ball
     * appears without a reload. `readAt` keeps a remount (DSH rebuilds its
     * sidebar footer on layout switches) from paying a request each time.
     */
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

    /**
     * 物理效果, shared by the settings page and the mounted ball.
     *
     * The same GET /settings document carries it, so the ball learns whether it
     * should fall the moment the footer reads 入口位置. Kept apart from
     * entryMode because the two change independently: moving the entry does not
     * decide how the ball moves, and switching gravity off must not hide it.
     */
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

    /**
     * 悬浮球样式, shared by the settings page and the mounted ball.
     *
     * The ball lives in the footer, outside the settings page, so the chosen
     * face has to reach it through a store rather than through props. An
     * absent key (an older host) leaves the last choice alone; an unknown
     * string is treated as folder, which is the one image always served.
     */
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

    /**
     * 会话界面按钮样式, shared by every mount of the header strip.
     *
     * The strip mounts outside the panel and is re-created for each
     * conversation, so the choice lives here instead of in one component's
     * state: a setting changed in the settings window reaches the strip that is
     * already on screen, and a remount does not flash the old layout.
     *
     * `auto` is the shipped behaviour (words, dropped when the bar is narrow);
     * `icon` hides them at every width.
     */
    // The strip's buttons and the row menu's rows, named as the document
    // names them (see HEADER_ACTION_KEYS / MENU_ACTION_KEYS in
    // src/domain/settings.js). Both lists are opt-outs: a key absent from
    // `hidden` is drawn.
    const HEADER_ACTION_KEYS = ["archive", "favorite", "todo", "reveal", "delete"];
    const MENU_ACTION_KEYS = ["reveal", "delete"];

    const headerStyle = {
      style: "auto",
      hidden: [],
      readAt: 0,
      // One snapshot object, replaced only when the answer changes:
      // useSyncExternalStore compares by identity, so a fresh literal per call
      // would re-render the strip on every pass.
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
        // A string is the old call shape (style only); an object is the whole
        // `shell.header` document, which is what every current caller sends.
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

    /**
     * 会话右键菜单 — which of this plugin's rows DSH's session menu draws.
     *
     * The menu mounts in the sidebar, outside the panel, so the choice lives
     * here rather than in props: a checkbox in the settings window reaches a
     * menu that is about to open without a reload.
     */
    const menuPrefs = {
      hidden: [],
      readAt: 0,
      listeners: new Set(),
      subscribe(listener) {
        menuPrefs.listeners.add(listener);
        return () => menuPrefs.listeners.delete(listener);
      },
      snapshot() {
        return menuPrefs.hidden;
      },
      set(next) {
        const list = Array.isArray(next) ? next : Array.isArray(next?.hidden) ? next.hidden : menuPrefs.hidden;
        const hidden = MENU_ACTION_KEYS.filter((key) => list.includes(key));
        if (hidden.join("|") === menuPrefs.hidden.join("|")) return;
        menuPrefs.hidden = hidden;
        for (const listener of menuPrefs.listeners) listener();
      },
    };

    /**
     * 快捷键 — the override map, shared with the surface that opens the panel.
     *
     * The panel recomputes its keymap from /bootstrap, but 打开面板 has to work
     * while the panel is shut, and the sidebar footer never sees a bootstrap
     * payload. This is the smallest thing that closes the gap: the footer reads
     * it from the same /settings document it already fetches, and the settings
     * page writes it back after every save.
     */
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
        // An older host answers without the key; absence is not a reset, so the
        // last map is kept until a document actually carries one.
        if (!next || typeof next !== "object") return;
        keyBindings.bindings = next;
        for (const listener of keyBindings.listeners) listener();
      },
    };

    // ── AI 字段 ───────────────────────────────────────────────────
    /**
     * Progress, totals and stored summaries, shared by every surface that shows
     * them: the settings group, the status bar and the session detail pane.
     *
     * One store, not one poll per surface. A batch is a single host-side queue,
     * so two surfaces polling separately would show two different counts for
     * the same run — and the status bar has to be right while the settings
     * window is shut, which is the only way 累计花费 appears in front of someone
     * who never opened settings.
     *
     * Polling is bounded by construction: a timer exists only while the host
     * says a batch is running, plus one read when a surface first mounts. An
     * idle panel asks the host nothing at all.
     */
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
        // A browser that throttles a background tab must not keep this panel
        // alive: the timer is not a resource the page owes anyone.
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
          // The batch just ended: the ledger and the stored summaries moved, so
          // read them once now instead of polling for them.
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
        // While it runs, the spent total climbs: refresh it every fifth tick
        // (5 s) rather than every second, because that read scans the library.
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
            // A mount is not a reason to re-read the whole library: the listing
            // scan behind /summaries is the expensive half, so a document read
            // less than half a minute ago is reused. The queue state is cheap
            // and is always read, because that is how a running batch is noticed.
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
        /**
         * Queue these sessions, then take the host's answer as the new state.
         *
         * The host returns the queue it accepted, so the panel never has to
         * guess how many of the N ids were already done or already running.
         */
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
        /**
         * Take one generated field over: the title becomes the session's name,
         * or the tags are merged into the user's own list.
         *
         * Two writes, two sidecars behind one route: the panels refresh
         * everything afterwards rather than patching locally, because applying a
         * title also changes the row in the tree and the header in DSH itself.
         */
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

    /**
     * Subscribe one component to the summary store, and keep the poller alive
     * for as long as that component is on screen.
     *
     * @returns {any}
     */
    function useSummaries() {
      const snapshot = useSyncExternalStore(summaryStore.subscribe, summaryStore.snapshot, summaryStore.snapshot);
      useEffect(() => summaryStore.attach(), []);
      return snapshot;
    }

    /**
     * Queue these sessions for summarization, with the titles the panel shows.
     *
     * The titles are passed through because a summary names the session it
     * belongs to, and a renamed row has a name the log does not contain. The
     * caller owns the refusal message: only it has the translator that knows
     * what this build calls 模型不可用.
     *
     * @param {string[]} ids
     * @param {Record<string, string>} titles
     * @param {"zh"|"en"} lang
     */
    async function summarizeSessions(ids, titles, lang) {
      return summaryStore.start(ids, titles, lang);
    }

    /**
     * One entry point for every surface that queues summaries: the context menu
     * (single session and multi-selection) and the detail pane.
     *
     * It dedupes by id, drops rows the store no longer knows, and turns a
     * refused request into a sentence through the caller's `onHint` — the host
     * answers with a code (`llm-unavailable`, `llm/RATE_LIMIT`, …) and only the
     * surface has the translator that knows what this build calls it.
     *
     * @param {{ id: string, title?: string }[]} rows
     * @param {(message: string) => void} [onHint]
     */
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
        onHint?.(ids.length === 1 ? T("开始总结这个会话") : T("开始总结 {0} 个会话", [ids.length]));
      } catch (failure) {
        onHint?.(T("生成没成功：{0}", [failure?.message ?? String(failure)]));
      }
    }

    /**
     * Take one generated field over, with the caller's wording for the result.
     *
     * `done` is already translated by the caller because the three fields mean
     * different things ("renamed", "appended to the note", "tags added"), and
     * only the surface that drew the button knows which one it offered.
     *
     * `onApplied` runs after the host accepted the write: the rename lands in
     * DSH's own session record and the note/tags land in the annotations
     * document, so the list, the tag picker and the detail pane are all stale
     * until the manager re-reads the bootstrap payload.
     *
     * @param {string} sessionId
     * @param {"title"|"description"|"tags"} field
     * @param {string} done
     * @param {(message: string) => void} [onHint]
     * @param {{ tags?: string[], onApplied?: () => void }} [options]
     */
    async function applySummary(sessionId, field, done, onHint, options = {}) {
      try {
        await summaryStore.apply(sessionId, field, options.tags);
        onHint?.(done);
        options.onApplied?.();
      } catch (failure) {
        onHint?.(T("应用失败：{0}", [failure?.message ?? String(failure)]));
      }
    }

    /** Re-read 默认打开方式; a failed read keeps 浮窗, which cannot fail. */
    async function refreshOpenMode() {
      try {
        const payload = await apiGet("/settings");
        const mode = payload?.settings?.shell?.open?.mode;
        openMode.mode = normalizeOpenMode(mode);
        // The same document carries 会话界面按钮样式; reading it here means the
        // strip learns the current choice on its first launch and on every
        // panel launch, without a second round trip.
        headerStyle.set(payload?.settings?.shell?.header?.style);
        headerStyle.readAt = Date.now();
        // The same document carries 入口位置, but only once the host knows the
        // key: an older build answers without it, and that absence must not
        // wipe a choice this session already made.
        const entry = payload?.settings?.shell?.entry?.mode;
        if (entry) entryMode.set(entry);
        entryPhysics.set(payload?.settings?.shell?.entry?.physics);
        entryStyle.set(payload?.settings?.shell?.entry?.style);
        // The same answer carries 快捷键: seeding it here is what makes
        // 打开面板 answer on the first press after a launch.
        keyBindings.set(payload?.settings?.keys?.bindings);
        entryMode.readAt = Date.now();
        openMode.readAt = Date.now();
      } catch {
        /* unreachable host: 浮窗 is the answer that always works */
      }
      return openMode.mode;
    }

    /**
     * Re-read 入口位置 for the footer and its floating ball.
     *
     * Called once when the footer mounts: the first paint must already know
     * which shape to draw, and the store's default is 左下角. A failed read
     * keeps 左下角, which cannot fail; later changes arrive through `set` from
     * the settings page, so this is not polled.
     *
     * @returns {Promise<string>} the shape the footer should draw
     */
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
        /* keep the last known choice: 左下角 is the answer that always works */
      }
      return entryMode.snapshot();
    }

    /**
     * Re-read 会话界面按钮样式 for the header strip.
     *
     * The strip mounts once per conversation, so without a short TTL every
     * conversation switch would cost a settings round trip. Five seconds is
     * short enough that a change made in the settings window is picked up the
     * next time the user looks at a header, and long enough that flicking
     * between sessions does not hammer the route.
     *
     * @returns {Promise<string>} the style the strip should draw
     */
    async function refreshHeaderStyle() {
      if (Date.now() - headerStyle.readAt < 5000) return headerStyle.snapshot();
      try {
        const payload = await apiGet("/settings");
        // One document, three stores: the strip, the row menu and 打开面板 all
        // read the same answer, so a single read keeps them in step and none of
        // them polls on its own.
        headerStyle.set(payload?.settings?.shell?.header);
        menuPrefs.set(payload?.settings?.shell?.menu);
        keyBindings.set(payload?.settings?.keys?.bindings);
        headerStyle.readAt = Date.now();
        menuPrefs.readAt = Date.now();
      } catch {
        /* keep the last known choice: a failed read is not a reset */
      }
      return headerStyle.snapshot();
    }

    /**
     * A hint the launch left for the panel it is about to mount.
     *
     * The launch can fail *outside* the panel (there is no panel yet to put a
     * message in), so the message travels as module state. It is read once at
     * mount and cleared right after — it describes one launch, not a standing
     * condition — and read/clear are separate so a double-invoked state
     * initialiser cannot swallow it.
     */
    let launchHint = "";

    function peekLaunchHint() {
      return launchHint;
    }

    function clearLaunchHint() {
      launchHint = "";
    }

    /**
     * Launch the explorer where 默认打开方式 says.
     *
     * Each mode has one fallback, and every fallback is 浮窗: the detached window
     * needs the Electron component, 右侧栏 needs a host that ships it, and either
     * answer can be "no" on a DSH release older than the key itself. A refused
     * launch names its reason instead of landing nowhere — an entry point that
     * swallows its own failure looks identical to a broken one.
     */
    async function launchExplorer() {
      const mode = await refreshOpenMode();
      if (mode === "docked" && openDockSurface()) return;
      // A docked tab left open from an earlier launch would paint a second
      // explorer over the overlay; the mode change means it is done.
      closeDockSurface();
      if (mode === "detached") {
        try {
          await apiSend("POST", "/detached/open", { lang: uiLang() }, { ifMatch: false });
          panelStore.set(false);
          return;
        } catch (error) {
          // The one failure worth naming: the component is a download, not a
          // bug, and the settings page is where it comes from.
          if (error?.code === "component-not-installed") {
            // 默认打开方式 asked for a window that needs a download first: hand
            // over the installer instead of a sentence, and keep the panel
            // underneath it — the dialog is on top of the panel, so the mode's
            // fallback still holds once the dialog is closed.
            openComponentDialog({ onOpened: () => panelStore.set(false) });
          } else {
            launchHint = T("独立弹窗打不开，已改用浮窗：") + String(error?.message ?? error ?? T("未知原因"));
          }
        }
      }
      panelStore.set(true);
    }

    /**
     * 在独立窗口中打开, from the keyboard.
     *
     * The command names the window, so it opens the window — 默认打开方式 is a
     * decision about the *entry*, not about this key. A missing component hands
     * over the installer instead of a sentence; any other refusal raises the
     * panel with the reason in it, because a shortcut pressed with the panel
     * shut has no other place to report back to.
     */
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
        launchHint = T("独立弹窗打不开，已改用浮窗：") + String(error?.message ?? error ?? T("未知原因"));
      }
      panelStore.set(true);
    }

