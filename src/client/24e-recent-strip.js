    // ── recent sessions strip ──────────────────────────────────────────────
    // Switching sessions is the one thing this plugin did not shorten: 100+ sessions mean left rail → workspace →
    // row, or the explorer's tree. The strip is the browser's answer — the last few sessions as tabs, one click
    // each — drawn in DSH's own conversation header, whose single grid row it splits in two.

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

    /** The tabs: first-level, non-blank, unarchived sessions, most recently used first, the open one flagged. Both
     * lists come from the host's hooks, so the strip cannot disagree with DSH's own sidebar about what exists.
     * @param {any} list `useSessions` state — `ids` plus `byId`
     * @param {any} workspaces `useWorkspaces` state — `archivedSessionIds`
     * @returns {{ rows: any[], currentId: string | null }} the sessions to draw, and the one on screen */
    function stripRows(list, workspaces) {
      const archived = new Set(Array.isArray(workspaces?.archivedSessionIds) ? workspaces.archivedSessionIds : []);
      const ids = Array.isArray(list?.ids) ? list.ids : [];
      const byId = list?.byId ?? {};
      const all = ids.map((id) => byId[id]).filter(Boolean);
      // A subagent is part of its parent's run and a blank session holds nothing to read; both match the list's
      // own rules (see domain/settings.js `collapseSubagents` / `hideBlank`).
      const rows = all
        .filter((session) => session.origin !== "subagent" && !session.blank && !archived.has(session.id))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, STRIP_SIZE);
      // `retainedBy.mainView` is how the shell marks the session a main view is showing — the same source the
      // sidebar uses, so several mounted views cannot disagree with the strip.
      const current = all.find((session) => (session.retainedBy?.mainView ?? 0) > 0);
      return { rows, currentId: current?.id ?? null };
    }

    /** One tab: the dot says whether it is the session on screen, the label is the session's title. */
    function stripTab(t, session, currentId) {
      const current = session.id === currentId;
      return h(
        "button",
        {
          key: session.id,
          type: "button",
          className: "se-recent-tab" + (current ? " is-current" : ""),
          title: session.title || t("stripUntitled"),
          "aria-current": current ? "true" : undefined,
          onClick: () => openSessionFromStrip(session.id),
        },
        h("span", { className: "se-recent-dot", "aria-hidden": "true" }),
        h("span", { className: "se-recent-title" }, session.title || t("stripUntitled")),
      );
    }

    /** The strip itself: a row of tabs over the host's live session list. Nothing is stored here — closing a
     * session, renaming one or archiving one arrives through the hooks and the row redraws. @param {any} props slot props */
    function RecentStrip(props) {
      const t = slotT(props);
      const prefs = useSyncExternalStore(stripPrefs.subscribe, stripPrefs.snapshot, stripPrefs.snapshot);
      const list = typeof props?.useSessions === "function" ? props.useSessions((state) => state) : null;
      const workspaces = typeof props?.useWorkspaces === "function" ? props.useWorkspaces((state) => state) : null;
      const stripRef = useRef(null);
      useEffect(() => {
        void refreshStripPrefs();
      }, []);
      const { rows, currentId } = stripRows(list, workspaces);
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
      rows.forEach((session, index) => {
        if (index > 0) children.push(h("span", { key: "sep-" + session.id, className: "se-recent-sep", "aria-hidden": "true" }));
        children.push(stripTab(t, session, currentId));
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
