    // ── sessions strip ─────────────────────────────────────────────────────
    // Switching sessions is the one thing this plugin did not shorten: 100+ sessions mean left rail → workspace →
    // row, or the explorer's tree. The strip is the browser's answer — sessions as tabs, one click each — drawn in
    // DSH's own conversation header, whose single grid row it splits in two. Two ways to fill the row: `recent`
    // lists the sessions used last, `opened` the ones this window opened, each with its own close button.

    /** The class the strip puts on the header: the reflow lives in assets/panel.css, and a header without a strip
     * must keep the host's own layout, so the class is added and removed with the strip itself. */
    const STRIP_HEADER_CLASS = "se-recent-header";

    /** Open one session; a host without the workspace surface leaves the tab inert instead of throwing. */
    function openSessionFromStrip(sessionId) {
      try {
        const workspace = serviceOf("uiWorkspace");
        if (workspace && typeof workspace.openSession === "function") {
          workspace.openSession(sessionId);
          return true;
        }
      } catch {
        /* a refused open is the host's call: the strip is a shortcut, not the way in */
      }
      return false;
    }

    /** Ask the host to re-read its session list; the row is a manual nudge for a list the hooks already keep live. */
    function refreshSessionsFromStrip() {
      try {
        const sessions = serviceOf("sessions");
        if (sessions && typeof sessions.refresh === "function") sessions.refresh();
      } catch {
        /* the next live update refreshes the list anyway */
      }
    }

    /** How many tabs `opened` keeps: closing is the user's job, this is only the ceiling that stops a long
     * afternoon of switching from growing the row forever. */
    const STRIP_OPENED_MAX = 20;

    /** The sessions this window opened, left to right in the order they were opened — the strip's `opened`
     * mode. Module state, not storage: a restart starts with an empty row, the way a browser without session
     * restore does, and nothing about the list is worth a settings write. `version` is what a close bumps, so
     * the strip redraws without waiting for the host's hooks to publish a change. `current` is the session the
     * row last saw on screen: switching back to a closed tab re-opens it, closing the tab you are on does not. */
    const openedTabs = {
      ids: [],
      current: null,
      version: 0,
      listeners: new Set(),
      subscribe(listener) {
        openedTabs.listeners.add(listener);
        return () => openedTabs.listeners.delete(listener);
      },
      snapshot() {
        return openedTabs.version;
      },
      bump() {
        openedTabs.version += 1;
        for (const listener of openedTabs.listeners) listener();
      },
      /** Drop one tab from the row. The session itself is untouched: this is a shortcut list, not a session
       * lifecycle. @param {string} id the session to forget */
      close(id) {
        const at = openedTabs.ids.indexOf(id);
        if (at < 0) return;
        openedTabs.ids.splice(at, 1);
        openedTabs.bump();
      },
    };

    /** Close one tab and, when it was the session on screen, walk to the nearest remaining tab: the one on its
     * left first, its right neighbour only when it had no left one — the way a browser picks what to show.
     * Closing a tab behind the current one only shortens the row.
     * @param {string} id the tab to forget
     * @param {string | null} currentId the session on screen
     * @returns {string | null} the session it opened, or null when nothing was switched */
    function closeOpenedTab(id, currentId) {
      const at = openedTabs.ids.indexOf(id);
      if (at < 0) return null;
      const neighbour = openedTabs.ids[at - 1] ?? openedTabs.ids[at + 1] ?? null;
      openedTabs.close(id);
      if (id !== currentId || !neighbour) return null;
      openSessionFromStrip(neighbour);
      return neighbour;
    }

    /** What a tab's dot reports: a session waiting on a person outranks a running turn, which outranks a
     * finished turn nobody has opened, which outranks idle — DSH's own ladder (see `statusOf`). The strip
     * invents no state of its own.
     * @param {any} session
     * @param {Map<string, { running?: boolean, pendingInteraction?: unknown, completionUnread?: boolean }> | null} statuses DSH's live snapshot
     * @returns {"" | "running" | "pending" | "done"} */
    function stripStateOf(session, statuses) {
      const entry = statuses?.get(session.id) ?? null;
      if (pendingKindOf(entry?.pendingInteraction)) return "pending";
      const running = entry ? entry.running === true : session.running === true;
      if (running) return "running";
      // A finished turn stays lit until the session is opened: green and steady, never blinking — nothing is
      // waiting on the person, the session is simply done and unread.
      const done = entry ? entry.completionUnread === true : session.dsh?.completed === true;
      return done ? "done" : "";
    }

    /** The tabs: first-level, non-blank, unarchived sessions — the most recently used ones in `recent` mode, the
     * ones this window opened in `opened` mode. Both lists come from the host's hooks, so the strip cannot
     * disagree with DSH's own sidebar about what exists.
     * @param {any} list `useSessions` state — `ids` plus `byId`
     * @param {any} workspaces `useWorkspaces` state — `archivedSessionIds`
     * @param {{ mode?: string, limit?: number }} [prefs] the strip's own answers
     * @returns {{ rows: any[], currentId: string | null }} the sessions to draw, and the one on screen */
    function stripRows(list, workspaces, prefs) {
      const archived = new Set(Array.isArray(workspaces?.archivedSessionIds) ? workspaces.archivedSessionIds : []);
      const ids = Array.isArray(list?.ids) ? list.ids : [];
      const byId = list?.byId ?? {};
      const all = ids.map((id) => byId[id]).filter(Boolean);
      // `retainedBy.mainView` is how the shell marks the session a main view is showing — the same source the
      // sidebar uses, so several mounted views cannot disagree with the strip.
      const current = all.find((session) => (session.retainedBy?.mainView ?? 0) > 0);
      const currentId = current?.id ?? null;
      // A subagent is part of its parent's run and takes no tab of its own; a blank session holds nothing to
      // read (`domain/settings.js` `collapseSubagents` / `hideBlank`). `opened` keeps the blank ones: a
      // conversation just created is blank until it says something, and a tab that never appears is a session
      // the person can never switch back to.
      const openable = all.filter((session) => session.origin !== "subagent" && !archived.has(session.id));
      const usable = openable.filter((session) => !session.blank || session.id === currentId);

      if (prefs?.mode === "opened") {
        const usableIds = new Set(usable.map((session) => session.id));
        // A tab whose session was deleted, archived or emptied leaves on its own: the row is a shortcut, and a
        // shortcut to nothing is a lie.
        openedTabs.ids = openedTabs.ids.filter((id) => usableIds.has(id));
        // The session on screen is always open, so a switch appends it on the right; the first render after a
        // mount does the same, which is what makes `opened` start with the conversation already on screen.
        if (currentId && currentId !== openedTabs.current) {
          openedTabs.current = currentId;
          if (!openedTabs.ids.includes(currentId)) {
            openedTabs.ids.push(currentId);
            if (openedTabs.ids.length > STRIP_OPENED_MAX) openedTabs.ids.shift();
          }
        }
        return { rows: openedTabs.ids.map((id) => byId[id]).filter(Boolean), currentId };
      }

      const limit = Number.isFinite(prefs?.limit)
        ? Math.min(STRIP_LIMIT_MAX, Math.max(STRIP_LIMIT_MIN, Math.round(prefs.limit)))
        : STRIP_LIMIT_DEFAULT;
      const rows = usable.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit);
      return { rows, currentId };
    }

    /** One tab: the dot says whether it is the session on screen, and — while a turn runs or a person is being
     * waited on — pulses in the state's own colour; a finished turn nobody opened is green and steady.
     * The label is the session's title, and in `opened` mode a
     * close button forgets the tab — never the session, which stays exactly where it was.
     * The tab and its close button are siblings, not nested: a button inside a button is invalid HTML and a
     * press on one would fire both. `onClose` is null when the row has no other tab to fall back to.
     * While it is there the item wears `has-close`, which is what lets the stylesheet lay the × over the chip
     * instead of beside it (assets/panel.css, `.se-recent-item.has-close`).
     * @param {"" | "running" | "pending" | "done"} state the dot's answer, from `stripStateOf` */
    function stripTab(t, session, currentId, state, onClose) {
      const current = session.id === currentId;
      const label = session.title || t("stripUntitled");
      const tab = h(
        "button",
        {
          type: "button",
          className: "se-recent-tab" + (current ? " is-current" : "") + (state ? " is-" + state : ""),
          title: label,
          "aria-current": current ? "true" : undefined,
          onClick: () => openSessionFromStrip(session.id),
        },
        h("span", { className: "se-recent-dot", "aria-hidden": "true" }),
        h("span", { className: "se-recent-title" }, label),
      );
      const close = onClose
        ? h(
            "button",
            {
              type: "button",
              className: "se-recent-close",
              title: t("stripClose"),
              "aria-label": t("stripClose") + ": " + label,
              onClick: onClose,
            },
            "×",
          )
        : null;
      return h("span", { key: session.id, className: "se-recent-item" + (close ? " has-close" : "") }, tab, ...(close ? [close] : []));
    }

    /** The strip itself: a row of tabs over the host's live session list. Nothing is stored here — closing a
     * session, renaming one or archiving one arrives through the hooks and the row redraws. @param {any} props slot props */
    function RecentStrip(props) {
      const t = slotT(props);
      const prefs = useSyncExternalStore(stripPrefs.subscribe, stripPrefs.snapshot, stripPrefs.snapshot);
      // A close is the one change the host's hooks cannot announce, so the strip listens to its own row too.
      useSyncExternalStore(openedTabs.subscribe, openedTabs.snapshot, openedTabs.snapshot);
      const list = typeof props?.useSessions === "function" ? props.useSessions((state) => state) : null;
      const workspaces = typeof props?.useWorkspaces === "function" ? props.useWorkspaces((state) => state) : null;
      const stripRef = useRef(null);
      useEffect(() => {
        void refreshStripPrefs();
      }, []);
      const statuses = useDshSessionStatus();
      const { rows, currentId } = stripRows(list, workspaces, prefs);
      const enabled = prefs.enabled === true && rows.length > 0;
      useEffect(() => {
        const header = stripRef.current?.closest?.("header") ?? null;
        if (!header || !enabled) return () => {};
        header.classList.add(STRIP_HEADER_CLASS);
        return () => {
          header.classList.remove(STRIP_HEADER_CLASS);
        };
      }, [enabled]);
      // Off draws nothing at all, not an empty row: a header that keeps a gap reads as a bug.
      if (!enabled) return null;
      const children = [];
      // Every tab is closable while another remains; the last one keeps its place, since closing it would leave
      // the row with nothing to switch back to.
      const closable = prefs.mode === "opened" && rows.length > 1;
      rows.forEach((session, index) => {
        if (index > 0) children.push(h("span", { key: "sep-" + session.id, className: "se-recent-sep", "aria-hidden": "true" }));
        const state = stripStateOf(session, statuses);
        children.push(stripTab(t, session, currentId, state, closable ? () => closeOpenedTab(session.id, currentId) : null));
      });
      children.push(
        h(
          "button",
          {
            key: "refresh",
            type: "button",
            className: "se-recent-refresh",
            title: t("stripRefresh"),
            "aria-label": t("stripRefresh"),
            onClick: refreshSessionsFromStrip,
          },
          h("span", { "aria-hidden": "true" }, "↻"),
        ),
      );
      // `nav`, not `tablist`: the children are ordinary buttons and the refresh nudge is not a tab, so a
      // tablist role would promise arrow-key movement and a selected tab that do not exist. The button's
      // `aria-current` still names the session on screen.
      return h("nav", { ref: stripRef, className: "se-recent-strip", "aria-label": t("stripLabel") }, ...children);
    }

    /** Register the strip on DSH's conversation header. `inject` rather than `register`: a DSH build without the
     * slot must lose the strip, not fail the plugin load. @param {any} ctx the plugin context */
    function installRecentStrip(ctx) {
      ctx.slots.inject("conversation.header.leading", () =>
        ctx.slots.register(
          {
            name: "conversation.header.leading",
            id: "session-navigator-recent-strip",
            // After the host's own leading content: the strip is the topmost row and the rest follows it.
            order: 80,
            locale: NS,
          },
          RecentStrip,
        ),
      );
    }
