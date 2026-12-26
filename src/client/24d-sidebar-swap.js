    // ── sidebar ───  the plugin's tree drawn *in DSH's own left rail* (issue #2: the panel was
    // three clicks from the conversation, the rail is one). The swap is a slot shadow, not a
    // fork: `sidebar.workspaces` is single-occupant and the lowest-`priority` entry wins, so
    // nothing in the host is patched and native is exactly DSH's own list. The tree arrives
    // computed (/bootstrap → nodes/children + each session's `home`); expansion is local state.
    const SE_SIDEBAR_MODES = ["native", "tree"];
    const seSidebarModeOf = (mode) => (SE_SIDEBAR_MODES.includes(mode) ? mode : "native");

    // The View menu's choices (domain/settings.js SIDEBAR_LAYOUTS / SIDEBAR_ARCHIVE_FILTERS).
    // Repeated as bare lists: this file draws before any settings page opens, and an unknown
    // stored value must fall back to the shipped default rather than blanking the tree.
    const SE_SIDEBAR_LAYOUTS = ["tree", "list"];
    const SE_SIDEBAR_ARCHIVE = ["hide", "all", "only"];

    // Whose browser the rail draws: read from /settings on first paint (the footer mounts
    // before any settings page), written back by the footer button and the settings page.
    const sidebarMode = {
      mode: "native",
      // tree-sidebar toggle — whether the switch shows in the host's workspace header, independent of
      // the mode: someone who has made their choice may not want it in the host's chrome.
      entry: true,
      readAt: 0,
      listeners: new Set(),
      subscribe(listener) {
        sidebarMode.listeners.add(listener);
        return () => sidebarMode.listeners.delete(listener);
      },
      snapshot() {
        return sidebarMode.mode;
      },
      entrySnapshot() {
        return sidebarMode.entry;
      },
      setEntry(next) {
        const on = next !== false;
        if (on === sidebarMode.entry) return;
        sidebarMode.entry = on;
        for (const listener of sidebarMode.listeners) listener();
      },
      set(next) {
        const mode = seSidebarModeOf(next);
        if (mode === sidebarMode.mode) return;
        sidebarMode.mode = mode;
        for (const listener of sidebarMode.listeners) listener();
      },
    };

    async function refreshSidebarMode() {
      try {
        const payload = await apiGet("/settings");
        sidebarMode.set(payload?.settings?.shell?.sidebar?.mode);
        sidebarMode.setEntry(payload?.settings?.shell?.sidebar?.entry !== false);
        sidebarMode.readAt = Date.now();
      } catch {
        // A host that cannot answer keeps native: guessing "tree" would replace a list the user
        // never asked us to replace.
      }
      return sidebarMode.snapshot();
    }

    async function setSidebarMode(next) {
      const mode = seSidebarModeOf(next);
      const result = await apiSend("PUT", "/settings", { shell: { sidebar: { mode, entry: sidebarMode.entry } } });
      const saved = result?.settings?.shell?.sidebar;
      sidebarMode.set(saved?.mode ?? mode);
      if (typeof saved?.entry === "boolean") sidebarMode.setEntry(saved.entry);
      sidebarMode.readAt = Date.now();

      return sidebarMode.snapshot();
    }

    // Put the host's search box away when native comes back: its "search was requested" counter
    // outlives the component and a fresh mount replays the last request, so every return lands
    // with the box open. The counter is not exposed, so the replay is undone where it is visible
    // — Escape on an empty expanded input, in a few spaced attempts (the mount follows the flip).
    function collapseReplayedSearch() {
      if (typeof document === "undefined" || !document.querySelector) return;
      let done = false;
      const collapse = () => {
        if (done) return true;
        const input = document.querySelector("[data-sidebar-workspace-header] input");
        if (!input) return false;
        const rect = typeof input.getBoundingClientRect === "function" ? input.getBoundingClientRect() : null;
        // Expanded means on screen: the host keeps the element mounted while collapsed, hidden
        // by width.
        const visible = input.tabIndex === 0 || (rect && rect.width > 24);
        if (!visible || input.value !== "") return false;
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        if (typeof input.blur === "function") input.blur();
        done = true;
        return true;
      };
      // Watch the commit, not the next frame: React writes the expanded header before paint and
      // this callback runs before that paint.
      const observer = typeof MutationObserver === "function"
        ? new MutationObserver(() => { if (collapse()) observer.disconnect(); })
        : null;
      if (observer) {
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "tabindex"] });
      }
      if (typeof setTimeout !== "function") return;
      let tries = 0;
      const attempt = () => {
        tries += 1;
        if (collapse()) return;
        if (tries < 8) setTimeout(attempt, 40);
        else if (observer) observer.disconnect();
      };
      setTimeout(attempt, 0);
    }

    // The status dot one Session row draws, or "" for a quiet row. The order is the host's own:
    // pending outranks live work, which outranks the unread reminder — a dot on every row would
    // be a second colour with no meaning.
        /**
     * @param {object} session
     * @returns {"" | "warn" | "run" | "done"}
     */
    function dotOf(session) {
      const dsh = session?.dsh ?? null;
      if (dsh?.pending) return "warn";
      if (dsh?.running ?? session?.running === true) return "run";
      if ((dsh?.subagents ?? 0) > 0) return "run";
      if (dsh?.completed) return "done";
      return "";
    }

    // The epoch a Session was last active: the one expression every row sorts and prints by.
    function activityAtOf(session) {
      return session?.activityAt ?? session?.lastPromptAt ?? session?.createdAt ?? 0;
    }

    // The compact relative time the host's rows print. The words are this plugin's own, not the
    // host's `time.*` keys: those are younger than the hosts we support, so a slot asking for
    // them draws the key itself ("time.minutes") on an older build.
        /**
     * @param {number} at
     * @param {number} now
     * @returns {string}
     */
    function timeLabelOf(at, now) {
      if (!Number.isFinite(at) || at <= 0) return "";
      const minutes = Math.max(0, Math.floor((now - at) / 60000));
      if (minutes < 1) return T("sidebar.now");
      if (minutes < 60) return T("sidebar.min", { 0: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return T("sidebar.h", { 0: hours });
      const days = Math.floor(hours / 24);
      if (days < 30) return T("sidebar.d", { 0: days });
      return T("sidebar.mo", { 0: Math.floor(days / 30) });
    }

    // The newest activity under each container: every session's `at` is folded onto its
    // home and on up through its ancestors, so a Workspace reads the newest Session in its
    // folders. An empty container has no time and draws none.
    function latestTimesOf(byHome, nodes) {
      const out = new Map();
      for (const [home, list] of byHome) {
        if (!home || !nodes?.[home]) continue;
        let newest = 0;
        for (const row of list) {
          const at = Number(row?.at);
          if (Number.isFinite(at) && at > newest) newest = at;
        }
        if (newest <= 0) continue;
        let cursor = home;
        const seen = new Set();
        while (cursor && nodes[cursor] && !seen.has(cursor)) {
          seen.add(cursor);
          if ((out.get(cursor) ?? 0) < newest) out.set(cursor, newest);
          cursor = nodes[cursor].parent ?? "";
        }
      }
      return out;
    }

    // The time a container row prints: its own newest Session, or a shortcut's target — a
    // session pointer reads that session's activity, a folder/Workspace pointer the target's
    // own newest. A dead pointer has no time.
    function containerAt(id, nodes, times, sessionAt) {
      const node = nodes?.[id] ?? null;
      if (node?.kind === "shortcut") {
        if (node.shortcutKind === "session") return sessionAt(String(node.targetId ?? "")) ?? 0;
        const target = String(node.targetId ?? "");
        const resolved = nodes[target] ? target : nodes["w-" + target] ? "w-" + target : "";
        return resolved ? times.get(resolved) ?? 0 : 0;
      }
      return times.get(id) ?? 0;
    }

    // A folder is a plugin-owned container, so its menu is a public contribution to DSH's own
    // context-menu registry. The tree keeps using the host trigger and button for it: the popup,
    // placement, icons, keyboard navigation and dismissal all stay native.
    const SIDEBAR_FOLDER_MENU_KIND = "session-navigator.folder";
    const sidebarFolderRenameHandlers = new Set();

    const isSidebarFolderRow = (row) => Boolean(row) && row.type === "node" && row.kind === "folder" && row.shortcut !== true && row.fixed !== true && typeof row.id === "string" && row.id.length > 0;

    // The host menu target one row describes: sessions and Workspaces use the host's built-ins,
    // real folders its menu plus this plugin's rename contribution. References have no target of
    // their own. The same object feeds the right-click binding and the More button.
        /**
     * @param {object} row
     * @returns {{ kind: string, value: object } | null}
     */
    function targetOf(row) {
      if (row.type === "session") {
        return { kind: "session", value: { sessionId: row.id, displayTitle: row.title } };
      }
      if (row.workspaceId) {
        return { kind: "workspace", value: { workspaceId: row.workspaceId, path: row.path, displayTitle: row.title } };
      }
      if (isSidebarFolderRow(row)) {
        return { kind: SIDEBAR_FOLDER_MENU_KIND, value: { folderId: row.id, displayTitle: row.title } };
      }
      return null;
    }

    /** Only a real Workspace row (not a shortcut that merely points at one) owns the host's rename/delete actions. */
    function isWorkspaceRow(row) {
      return Boolean(row) && row.type === "node" && row.kind === "workspace" && row.shortcut !== true && typeof row.workspaceId === "string" && row.workspaceId.length > 0;
    }

    /**
     * Recognize the native Rename/Delete entries of an OPEN Workspace context menu. DSH's public
     * menu service can contribute entries but cannot replace its built-ins; their handlers write to
     * the private request store of the WorkspaceBrowser this plugin shadows. Its public names are
     * already on screen, so match the released item against a fresh resolution by BOTH its visible
     * label and its semantic icon key. An unknown/reworded/duplicate item is never intercepted.
     * @returns {{ action: "rename" | "delete", workspace: { workspaceId: string, title: string } } | null}
     */
    function nativeWorkspaceMenuAction(contextMenus, event) {
      try {
        const active = contextMenus?.active?.getSnapshot?.();
        if (!active || active.kind !== "workspace") return null;
        const origin = event?.target;
        if (!origin || typeof origin.closest !== "function") return null;
        const item = origin.closest('[data-context-menu] [role="menuitem"]');
        if (!item) return null;
        const label = String(item.textContent ?? "").trim();
        const workspace = active.value;
        const workspaceId = workspace?.workspaceId;
        if (!label || typeof workspaceId !== "string" || !workspaceId) return null;
        const occurrence = contextMenus.resolve(active);
        let views = [];
        try {
          views = occurrence?.source?.getSnapshot?.() ?? [];
        } finally {
          occurrence?.dispose?.();
        }
        const matches = views.filter((view) => String(view?.label ?? "").trim() === label);
        if (matches.length !== 1) return null;
        const view = matches[0];
        const icon = view?.icon?.key;
        if (view.children !== undefined || (icon !== "workspace.rename" && icon !== "workspace.delete")) return null;
        const title = String(workspace.displayTitle ?? workspace.title ?? "");
        return { action: icon === "workspace.rename" ? "rename" : "delete", workspace: { workspaceId, title } };
      } catch {
        return null;
      }
    }

    // ── dragging and search ─────────────────────────────────────────────────────────
    // A sidebar that cannot file things is a table of contents. Drops go through the panel's
    // own routes (/sessions/placement for a virtual re-home, /nodes/:id/move for a real move).
    const SIDEBAR_DRAG_TYPE = "application/x-dsh-session-ids";
    // The payload of the drag in flight, kept where a drop can still see it: a native drop may
    // carry no data, and the pointer gesture has no `dataTransfer` at all.
    let sidebarDrag = null;
    // A press that became a drag must not also read as a click: it arrives right after pointerup.
    let lastDragAt = 0;
    const CLICK_AFTER_DRAG_MS = 400;

    // What one row carries when dragged. A container is a *node*: publishing a folder or
    // workspace id under `sessions` made every container drag answer as a session drag, and the
    // drop then discarded it as "a session that is also a node" — dragging a folder did nothing.
    function dragPayloadFor(row) {
      if (row && row.type === "session") return { sessions: [String(row.id)], nodes: [] };
      return { sessions: [], nodes: [String(row.id)] };
    }

    // Normalise whatever a drop carries: the panel publishes a bare id array on the same MIME
    // type, this file publishes { sessions, nodes }, and a synthetic event may carry nothing —
    // the module copy is then the only witness.
    function sidebarDragOf(event) {
      let carried = null;
      try {
        const raw = event?.dataTransfer?.getData?.(SIDEBAR_DRAG_TYPE) ?? "";
        if (raw) carried = JSON.parse(raw);
      } catch {
        carried = null;
      }
      const source = carried ?? sidebarDrag;
      const bare = Array.isArray(source) ? source : [];
      const sessions = Array.isArray(source?.sessions) ? source.sessions : [];
      const nodes = Array.isArray(source?.nodes) ? source.nodes : [];
      return {
        ids: [...bare, ...sessions, ...nodes].map(String).filter(Boolean),
        sessions: sessions.map(String),
        nodes: nodes.map(String),
      };
    }

    // ungrouped / todo / pinned exist in every install and rank above the workspaces, the order the
    // panel's rail already uses. Everything else keeps the host's order — Array#sort is stable,
    // so a manual pin / order must not be reshuffled.
    const SIDEBAR_SPECIAL_ORDER = [FIXED.ungrouped, FIXED.todos, FIXED.favorites];
    const specialRankOf = (id) => {
      const at = SIDEBAR_SPECIAL_ORDER.indexOf(id);
      return at < 0 ? SIDEBAR_SPECIAL_ORDER.length : at;
    };

    // One glyph per node kind, shapes not labels (an icon never needs translating): a Workspace
    // is a real directory DSH knows, the reference containers wear the host's own icons.
    const NODE_GLYPHS = { workspace: "monitor", ungrouped: "chat", todos: "todo", favorites: "star" };
    const glyphOf = (kind) => NODE_GLYPHS[kind] ?? "folder";

    // One row of the tree. Containers carry a chevron and a count, sessions the host's own
    // activity — the row open in the conversation is the row that looks open. Both kinds drag,
    // only containers accept: a session is not somewhere to put things.
    function SidebarRow(props) {
      const {
        row, depth, open, onToggle, onOpen, activeId,
        onDragStart, onDragOver, onDragLeave, onDrop, dropReady, dropGuide, dragSource,
        inPath, trigger, menuButton, onNewSession, onPin, onArchive, onReveal, flashed,
      } = props;
      // The indent is a custom property so the host's own row padding keeps driving the leading
      // edge: a literal padding-left would double up with `--dsh-sidebar-row-padding`.
      const indent = { "--se-depth": String(depth) };
      // No `draggable`: inside the host's sidebar the browser's own drag never reliably starts
      // (the press belongs to the host's row handlers and a cancelled mousedown kills the native
      // drag), so the tree owns the gesture as a pointer drag; `data-se-rowid` resolves a pointer
      // position back to the row under it.
      const press = {
        "data-se-rowid": row.id,
        onPointerDown: (event) => onDragStart(event, row),
      };
      // The two states a drag puts a row in: the box it would land in, the row in the air.
      const mark = (dropReady ? " is-drop" : "") + (dragSource ? " is-drag-source" : "");
      // One opener per row is what lets the host mark the row while its menu is up.
      const menu = typeof trigger === "function" ? trigger(row) : null;
      // A session shortcut uses this same row face, dot, time and row verbs as a real session.
      // Only its identity stays `s-…`: opening, pinning and archiving act on the target session.
      const sessionFace = row.type === "session" || (row.shortcut === true && row.shortcutKind === "session");
      if (sessionFace) {
        const sessionId = row.type === "session" ? row.id : String(row.targetId ?? "");
        const isActive = sessionId === activeId;
        return h("div", {
          className: "se-sbtree-row se-sbtree-session"
            + (isActive ? " is-active" : "")
            + (row.archived ? " is-archived" : "")
            + mark,
          style: indent,
          // The preview card replaces the browser's own title tooltip on rows that have one.
          title: row.preview ? undefined : row.title,
          role: "treeitem",
          tabIndex: 0,
          "aria-selected": isActive ? "true" : undefined,
          "aria-current": isActive ? "true" : undefined,
          ...press,
          ...(menu ?? null),
          onClick: () => onOpen(sessionId),
        },
        // The slot keeps titles aligned; its dot is the shared StateDot geometry and clock.
        h("span", {
          className: "se-sbtree-dot" + (row.dot ? " is-" + row.dot : ""),
          "aria-hidden": "true",
        }, row.dot ? sidebarHoverDot(row.dot) : null),
        h("span", { className: "se-sbtree-name" }, row.title),
        // The time is the host's resting trailing cell: it yields to the actions on hover.
        row.time ? h("span", { className: "se-sbtree-time" }, row.time) : null,
        // pinned is a state, not a verb: the mark borrows the time's cell and yields it back on
        // hover, so a pinned row says so without claiming a second trailing slot.
        row.pinned
          ? h("span", { className: "se-sbtree-pinned", title: T("common.pinned"), "aria-hidden": "true" },
            h(Icon, { name: "pin", size: 11 }))
          : null,
        // pin and archive are the host's own row verbs; the strip swallows the press so it
        // never also opens the Session. Order is the host's: the verb nearest the resting pointer
        // changes the row least, so pin — reversible, purely ordinal — sits outermost.
        h("span", { className: "se-sbtree-actions", onClick: (event) => { event?.stopPropagation?.(); } },
          menuButton ?? null,
          h("button", {
            type: "button",
            className: "se-sbtree-act" + (row.archived ? " is-on" : ""),
            title: row.archived ? T("common.unarchive") : T("common.archive"),
            "aria-label": row.archived ? T("common.unarchive") : T("common.archive"),
            "aria-pressed": row.archived ? "true" : "false",
            onClick: () => onArchive(row),
          }, h(Icon, { name: "archive", size: 14 })),
          h("button", {
            type: "button",
            className: "se-sbtree-act" + (row.pinned ? " is-on" : ""),
            title: row.pinned ? T("common.unpin") : T("common.pin"),
            "aria-label": row.pinned ? T("common.unpin") : T("common.pin"),
            "aria-pressed": row.pinned ? "true" : "false",
            onClick: () => onPin(row),
          }, h(Icon, { name: "pin", size: 14 }))));
      }
      // A shortcut never unfolds: tree.js mirrors the target's count onto the reference, so
      // `count > 0` drew a chevron on a row with no branch — pressing it opened nothing.
      const expandable = !row.shortcut && (row.count > 0 || row.hasChildren);
      return h("div", {
        className: "se-sbtree-row se-sbtree-node"
          + ((row.presentationKind ?? row.kind) === "workspace" ? " is-workspace" : "")
          + (row.shortcut ? " is-shortcut" : "")
          + (flashed ? " is-flash" : "")
          + (inPath ? " is-in-path" : "")
          + (dropGuide ? " is-drop-guide" : "")
          + mark,
        style: indent,
        title: row.preview ? undefined : row.title,
        role: "treeitem",
        tabIndex: 0,
        "aria-expanded": expandable ? open : undefined,
        ...press,
        ...(menu ?? null),
        onDragOver: (event) => onDragOver(event, row),
        onDragLeave: () => onDragLeave(row),
        onDrop: (event) => onDrop(event, row),
        // A reference is not a place and has no branch: a session shortcut opens that session, a
        // folder or Workspace one jumps to the real row (ancestors unfold, it scrolls in, flashes).
        onClick: () => {
          // A container found by a flat search has no branch on screen: its press goes to the real
          // row in the tree instead of toggling a branch this layout will not draw.
          if (row.reveal === true && typeof onReveal === "function") return onReveal(row.id);
          if (!row.shortcut) return onToggle(row.id);
          if (row.shortcutKind === "session") return onOpen(row.targetId);
          return onReveal(row.revealId || row.targetId);
        },
      },
      expandable
        ? h(Icon, { name: open ? "chevdown" : "chevright", size: 12 })
        : h("span", { className: "se-sbtree-chev-gap" }),
      // The glyph sits in its own span so a Workspace wears the accent and a folder stays quiet —
      // the only thing telling the two kinds apart at 15px.
      h("span", { className: "se-sbtree-glyph" },
        // A shortcut wears its target's glyph, so the row still reads as "a conversation".
        h(Icon, { name: row.glyph ?? glyphOf(row.kind), size: 15 })),
      // A container's aggregate status hugs the end of its title. Keeping the name shrinkable
      // inside this group lets a long title ellipsize without ever pushing the dot out of reach.
      // Orange pending outranks green completed, which outranks the spinning running ring.
      // A container shortcut uses the same title group even while idle: its only extra mark is
      // the small jump icon after the title. It wears the target's normal glyph and typography,
      // so a workspace shortcut looks like a workspace and a folder shortcut like a folder.
      row.status || row.shortcut
        ? h("span", { className: "se-sbtree-label" },
          h("span", { className: "se-sbtree-name" }, row.title),
          row.status ? h("span", {
            className: "se-sbtree-dot se-sbtree-rollup is-" + row.status,
            role: "img",
            "aria-label": (row.preview?.statuses ?? []).map((status) => status.label).join(" · "),
          }, sidebarHoverDot(row.status)) : null,
          row.shortcut
            ? h("span", { className: "se-sbtree-jump", role: "img", "aria-label": T("common.shortcut") },
              h(Icon, { name: "external", size: 11 }))
            : null)
        : h("span", { className: "se-sbtree-name" }, row.title),
      row.count > 0 ? h("span", { className: "se-sbtree-count" }, "(" + row.count + ")") : null,
      // The newest Session under this folder / Workspace, where the host's rows put their time.
      row.time ? h("span", { className: "se-sbtree-time" }, row.time) : null,
      // The host's Workspace row carries More and new-session in the same strip; both act without
      // toggling the branch, hence the stopped click.
      h("span", { className: "se-sbtree-actions", onClick: (event) => { event?.stopPropagation?.(); } },
        menuButton,
        row.draftable && typeof onNewSession === "function"
          ? h("button", {
            type: "button",
            className: "se-sbtree-act",
            title: T("common.newSession"),
            "aria-label": T("common.newSession"),
            onClick: (event) => {
              event?.stopPropagation?.();
              onNewSession(row);
            },
          }, h(Icon, { name: "chatplus", size: 14 }))
          : null));
    }

    // The rows both layouts draw. Split out of the component so the search rule is testable without a
    // React harness: the tree nests containers, the flat list ranks sessions until a search finds a
    // container, and both read one predicate for "found".
    function sidebarRowsOf(input) {
      const { data, dshStatuses, query, layout, archive, openIds, now } = input;
      const nodes = data?.tree?.nodes ?? {};
      const children = data?.tree?.children ?? {};
      // `withDshStatus` is the panel's projection of the host's status map, so the rail's dot
      // and the panel's badge come from one answer, not two guesses at the same fact.
      const sessions = withDshStatus(Array.isArray(data?.sessions) ? data.sessions : [], dshStatuses);
      // A session shortcut has no tree node to ask for its label, so build the lookup once and
      // hand it to the panel's own resolver (src/client/08-presentation-and-status.js).
      const sessionById = new Map(sessions.map((session) => [session.id, session]));
      const sessionOf = (sid) => sessionById.get(sid) ?? null;
      // Workspace creation stamps live on the raw registry entries, not tree nodes: join them
      // here for the hover preview without changing the domain tree shape or its snapshots.
      const workspaceList = Array.isArray(data?.workspaces) ? data.workspaces : Array.isArray(data?.workspaces?.workspaces) ? data.workspaces.workspaces : [];
      const workspaceById = new Map(workspaceList.map((workspace) => [workspace.id, workspace]));
      const tree = { nodes, children };
      const needle = String(query ?? "").trim().toLowerCase();
      // The normal session face: a real session row and a shortcut to that session both use it.
      const sessionPresentationOf = (session) => {
        const title = session.displayTitle ?? session.title ?? session.id;
        const at = activityAtOf(session);
        return {
          type: "session",
          id: session.id,
          title,
          dot: dotOf(session),
          at,
          time: timeLabelOf(at, now),
          // Both flags live on the session (src/domain/sessions.js:140-141, from the
          // registry's pinnedSessionIds / archivedSessionIds): the row reads them, never a copy.
          pinned: session.pinned === true,
          archived: session.archived === true,
          preview: sidebarHoverPreviewOfSession(session),
        };
      };
      const byHome = new Map();
      for (const session of sessions) {
        if (session?.blank === true || session?.isSubagent === true) continue;
        // the View menu's archive filter — the host's three states, applied where rows are built so both
        // layouts and the container counts agree.
        if (archive === "hide" && session?.archived === true) continue;
        if (archive === "only" && session?.archived !== true) continue;
        const home = session.home ?? "";
        if (!byHome.has(home)) byHome.set(home, []);
        const presentation = sessionPresentationOf(session);
        byHome.get(home).push({
          ...presentation,
          matches: needle === "" || String(presentation.title).toLowerCase().includes(needle),
        });
      }
      // pin sorts first inside its own container, as the host's list ranks: a pin is an
      // order, not a move, so no row changes parent.
      for (const list of byHome.values()) {
        list.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || (b.at ?? 0) - (a.at ?? 0));
      }
      // Counts come from the rows that survived the filter: the host's tree counts archived
      // sessions too, and a folder that says 4 while drawing two rows is a visible lie.
      const visibleCounts = new Map();
      // Reference rows count as one visible row inside their container, just as the domain tree
      // counts them (src/domain/tree.js:290-305). Favorites and To-dos are not session homes:
      // their effective sessions exist only through these pointers. Fold a session pointer's
      // target facts into the same maps as a home session so those fixed folders do not draw a
      // confident "0 sessions / no activity / no status" beside a list of live conversations.
      const shortcutRows = Object.values(nodes).filter((node) => node?.kind === "shortcut" && typeof node.parent === "string" && Boolean(nodes[node.parent]));
      const effectiveSessionShortcuts = [];
      for (const node of shortcutRows) {
        if (node.shortcutKind !== "session") continue;
        const session = sessionOf(String(node.targetId ?? ""));
        if (!session || session.blank === true || session.isSubagent === true) continue;
        if (archive === "hide" && session.archived === true) continue;
        if (archive === "only" && session.archived !== true) continue;
        effectiveSessionShortcuts.push({ node, presentation: sessionPresentationOf(session) });
      }
      for (const node of shortcutRows) {
        let cursor = node.parent;
        const seen = new Set();
        while (cursor && nodes[cursor] && !seen.has(cursor)) {
          seen.add(cursor);
          visibleCounts.set(cursor, (visibleCounts.get(cursor) ?? 0) + 1);
          cursor = nodes[cursor].parent ?? "";
        }
      }
      for (const [home, list] of byHome) {
        if (!home || list.length === 0) continue;
        let cursor = home;
        const seen = new Set();
        while (cursor && nodes[cursor] && !seen.has(cursor)) {
          seen.add(cursor);
          visibleCounts.set(cursor, (visibleCounts.get(cursor) ?? 0) + list.length);
          cursor = nodes[cursor].parent ?? "";
        }
      }
      // The payloads behind the same visible rows feed the container status rollup. Unlike the
      // count, a shortcut only mirrors the target's aggregate on its own hover preview below.
      const visiblePreviews = new Map();
      for (const [home, list] of byHome) {
        if (!home || list.length === 0) continue;
        let cursor = home;
        const seen = new Set();
        while (cursor && nodes[cursor] && !seen.has(cursor)) {
          seen.add(cursor);
          if (!visiblePreviews.has(cursor)) visiblePreviews.set(cursor, []);
          for (const row of list) visiblePreviews.get(cursor).push(row.preview);
          cursor = nodes[cursor].parent ?? "";
        }
      }
      const shortcutTimes = new Map();
      for (const { node, presentation } of effectiveSessionShortcuts) {
        const at = Number(presentation.at);
        let cursor = node.parent;
        const seen = new Set();
        while (cursor && nodes[cursor] && !seen.has(cursor)) {
          seen.add(cursor);
          if (presentation.preview) {
            if (!visiblePreviews.has(cursor)) visiblePreviews.set(cursor, []);
            visiblePreviews.get(cursor).push(presentation.preview);
          }
          if (Number.isFinite(at) && at > 0 && at > (shortcutTimes.get(cursor) ?? 0)) shortcutTimes.set(cursor, at);
          cursor = nodes[cursor].parent ?? "";
        }
      }
      const countOf = (id) => {
        const node = nodes[id];
        if (node?.kind === "shortcut") {
          // A reference mirrors its target's count (src/domain/tree.js); a Workspace target
          // wears the host's "w-" prefix.
          const target = String(node.targetId ?? "");
          const resolved = nodes[target] ? target : nodes["w-" + target] ? "w-" + target : "";
          return resolved ? visibleCounts.get(resolved) ?? 0 : 0;
        }
        return visibleCounts.get(id) ?? 0;
      };
      const latestAt = latestTimesOf(byHome, nodes);
      for (const [id, at] of shortcutTimes) if (at > (latestAt.get(id) ?? 0)) latestAt.set(id, at);
      const sessionAt = (sid) => {
        const session = sessionOf(sid);
        return session ? activityAtOf(session) : 0;
      };
      // One container row, shared by both layouts: a flat search result only adds `reveal`, the
      // flag that sends its press to the real row instead of a branch it cannot unfold.
      const sidebarRowOf = (id, depth, reveal = false) => {
        const node = nodes[id];
        const nested = Array.isArray(children[id]) ? children[id] : [];
        const title = nodeLabel(node, tree, sessionOf);
        const shortcut = node?.kind === "shortcut";
        const shortcutKind = shortcut ? String(node.shortcutKind ?? "") : "";
        const targetId = shortcut ? String(node.targetId ?? "") : "";
        // A session shortcut is a pointer, not another kind of conversation: present the live
        // target with its real dot, time, pin/archive state and hover card. Identity stays the
        // shortcut node so it keeps its own key and drag rules.
        if (shortcut && shortcutKind === "session") {
          const targetSession = sessionOf(targetId);
          const base = targetSession
            ? sessionPresentationOf(targetSession)
            : { type: "session", id: targetId, title, dot: "", at: 0, time: "", pinned: false, archived: false, preview: null };
          return {
            ...base,
            type: "node",
            id,
            title,
            // Like container pointers, a renamed alias is what the row and its card both say.
            preview: base.preview ? { ...base.preview, title } : null,
            shortcut: true,
            shortcutKind,
            targetId,
            kind: "shortcut",
            fixed: false,
            workspaceId: "",
            path: "",
            depth,
          };
        }
        // Container shortcuts wear their target node's face: workspace glyph and accent for a
        // Workspace, quiet folder glyph for a folder, including the fixed Favorites/To-dos views.
        // Follow refs first, then the raw stored target (Workspace ids need the host's w- prefix).
        let targetNode = null;
        if (shortcut && shortcutKind !== "session") {
          targetNode = shortcutTarget(node, tree) ?? nodes[targetId] ?? nodes["w-" + targetId] ?? null;
          const followed = new Set([id]);
          while (targetNode?.kind === "shortcut" && !followed.has(targetNode.id)) {
            followed.add(targetNode.id);
            const hop = String(targetNode.targetId ?? "");
            targetNode = shortcutTarget(targetNode, tree) ?? nodes[hop] ?? nodes["w-" + hop] ?? null;
          }
          if (targetNode?.kind === "shortcut") targetNode = null;
        }
        const previewNode = shortcut ? targetNode : node;
        const count = countOf(id);
        // The newest Session anywhere under this row, including through a shortcut.
        const at = containerAt(id, nodes, latestAt, sessionAt);
        let containerPreview = previewNode?.kind === "workspace"
          ? sidebarHoverPreviewOfWorkspace(previewNode, workspaceById.get(previewNode.workspaceId))
          : previewNode
            ? sidebarHoverPreviewOfFolder(previewNode, { count, at })
              ?? sidebarHoverPreviewOfSpecialFolder(previewNode, { count, at, title })
            : null;
        if (containerPreview && shortcut) containerPreview = { ...containerPreview, title };
        // A shortcut mirrors its target's rollup; real containers aggregate their own visible
        // descendants. Fixed folders are described by the same helpers as plugin/Workspace rows.
        const rollupKey = shortcut ? targetNode?.id ?? "" : id;
        const preview = containerPreview
          ? { ...containerPreview, statuses: sidebarAggregateStatusesOf(rollupKey ? visiblePreviews.get(rollupKey) ?? [] : []) }
          : null;
        const status = preview ? sidebarRollupKindOf(preview.statuses) : "";
        return {
          type: "node",
          id,
          // A shortcut stores no name of its own (src/domain/shortcuts.js): it draws the
          // target's label through the tree pane's resolver, and `node.name ?? id` is what
          // put a raw `s-…` on the rail for every shortcut.
          title,
          glyph: iconOfNode(node, tree),
          shortcut,
          shortcutKind,
          targetId,
          kind: node.kind ?? "folder",
          // Visual face only; `kind` stays "shortcut" so drag rules keep treating it as a pointer.
          presentationKind: previewNode?.kind === "workspace" ? "workspace" : containerPreview?.kind === "folder" ? "folder" : "",
          // The actual row a container shortcut unfolds and flashes in the tree.
          revealId: shortcut ? targetNode?.id ?? "" : "",
          count,
          time: timeLabelOf(at, now),
          hasChildren: nested.length > 0,
          accepts: node.accepts ?? {},
          fixed: node.fixed === true,
          // Only a Workspace node can be described to the host's workspace menu: it wants
          // the registry id and the directory.
          workspaceId: node.workspaceId ?? "",
          // new-session wherever the answer is unambiguous: a Workspace, or a folder inside one
          // (`homeWorkspaceId`, src/domain/tree-rules.js).
          draftable: Boolean(node.homeWorkspaceId),
          path: node.path ?? "",
          depth,
          ...(status ? { status } : {}),
          ...(preview ? { preview } : {}),
          ...(reveal ? { reveal: true } : {}),
        };
      };
      // Search asks one question of a container: does its label — a shortcut's target label
      // included — or the directory it stands for contain the needle? The tree and the flat list
      // share this, so they cannot disagree about what "found" means.
      const searchTextOf = (id) => {
        const node = nodes[id];
        if (!node) return "";
        const target = node.kind === "shortcut" ? shortcutTarget(node, tree) : null;
        return `${nodeLabel(node, tree, sessionOf)}\n${node.path ?? ""}\n${target?.path ?? ""}`.toLowerCase();
      };
      const nodeMatchCache = new Map();
      const nodeMatches = (id) => {
        if (needle === "") return false;
        const cached = nodeMatchCache.get(id);
        if (cached !== undefined) return cached;
        const match = searchTextOf(id).includes(needle);
        nodeMatchCache.set(id, match);
        return match;
      };
      // flat list — every session in one flat ranked list: no containers, so nothing is indented.
      // A search adds the containers it found: "where it is" answers before "which one", and a
      // query that names only a folder still returns a row instead of the empty state.
      if (layout === "list") {
        const found = [];
        if (needle !== "") {
          const visit = (id) => {
            const node = nodes[id];
            // all-sessions / bin are panel pages: a branch listing every session in the account is
            // the opposite of navigation.
            if (!node || node.kind === "all" || node.kind === "trash") return;
            // A shortcut still points at its target: only a real container needs the reveal press.
            if (nodeMatches(id)) found.push(sidebarRowOf(id, 0, node.kind !== "shortcut"));
            const kids = Array.isArray(children[id]) ? children[id] : [];
            for (const kid of kids) visit(kid);
          };
          const roots = [...(Array.isArray(children[FIXED.root]) ? children[FIXED.root] : [])]
            .sort((a, b) => specialRankOf(a) - specialRankOf(b));
          for (const id of roots) visit(id);
        }
        const flat = [];
        for (const list of byHome.values()) {
          for (const row of list) {
            if (needle !== "" && !row.matches) continue;
            flat.push({ ...row, depth: 0 });
          }
        }
        flat.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || (b.at ?? 0) - (a.at ?? 0));
        return [...found, ...flat];
      }
      const ownedCache = new Map();
      const ownedMatches = (id) => {
        if (ownedCache.has(id)) return ownedCache.get(id);
        const match = (byHome.get(id) ?? []).some((session) => session.matches);
        ownedCache.set(id, match);
        return match;
      };
      // A branch stays while anything under it matches, and the branch's own label counts: a
      // Workspace or folder is a search result in its own right, not only a way to its sessions.
      const subtreeCache = new Map();
      const subtreeMatches = (id) => {
        if (needle === "") return true;
        if (subtreeCache.has(id)) return subtreeCache.get(id);
        let match = ownedMatches(id) || nodeMatches(id);
        if (!match) {
          const kids = Array.isArray(children[id]) ? children[id] : [];
          match = kids.some((kid) => Boolean(nodes[kid]) && subtreeMatches(kid));
        }
        subtreeCache.set(id, match);
        return match;
      };
      const out = [];
      const walk = (nodeId, depth) => {
        const kids = Array.isArray(children[nodeId]) ? children[nodeId] : [];
        // Only the top level is ranked: inside a container the user's order is the order.
        const ids = depth === 0 ? [...kids].sort((a, b) => specialRankOf(a) - specialRankOf(b)) : kids;
        for (const id of ids) {
          const node = nodes[id];
          // all-sessions / bin are panel pages: a branch listing every session in the account is
          // the opposite of navigation.
          if (!node || node.kind === "all" || node.kind === "trash") continue;
          if (!subtreeMatches(id)) continue;
          out.push(sidebarRowOf(id, depth));
          if (needle !== "" || openIds.has(id)) {
            walk(id, depth + 1);
            for (const session of byHome.get(id) ?? []) {
              if (needle !== "" && !session.matches) continue;
              // session rows sit flush: a session is its container's content, not another tree level, and
              // the host's rows keep that leading edge clear.
              out.push({ ...session, depth: 0 });
            }
          }
        }
      };
      walk(FIXED.root, 0);
      return out;
    }

    // The tree itself, rendered where DSH's workspace browser was. `props.t` is the host's
    // translator, but every string here is a key in this plugin's dictionary, so `T()` resolves it.
    function SidebarTree(props) {
      const [boot, setBoot] = useState({ data: null, error: "", busy: false });
      // Seeded from the live record: a remount in this page restores branches before the first paint.
      const [openIds, setOpenIds] = useState(() => sidebarExpansion.snapshot());
      const [activeId, setActiveId] = useState("");
      const [query, setQuery] = useState("");
      const [dropId, setDropId] = useState("");
      // Non-null while a row is carried: every container that would take it wears its guide box.
      const [drag, setDrag] = useState(null);
      // Rows a pointer resolves against, and the chip that follows it — refs, because a pointer
      // move must not re-render the tree.
      const rowsRef = useRef(new Map());
      const ghostRef = useRef(null);
      // The scrolling box: revealing a shortcut's target must bring a row that may still be
      // folded away into view.
      const rowsBoxRef = useRef(null);
      // Sidebar notices (including failed writes) use the theme accent and clear after three seconds.
      const [hint, setHint] = useTransientText();
      // The row a reveal just uncovered, flashed so "jumped there" and "nothing happened" differ.
      const [flashId, setFlashId] = useState("");
      // Search is a control in the header, not a box above the tree: the host's header is one
      // 36px row, and a second full-width box reads as a form bolted onto the rail.
      const [searchOpen, setSearchOpen] = useState(false);
      const searchInputRef = useRef(null);
      // Opening the pill is the command: put the caret in the box, so a click is not just a prelude to a
      // second click. Focus waits for the render that gives the input its tab stop back.
      useEffect(() => {
        if (searchOpen) searchInputRef.current?.focus();
      }, [searchOpen]);
      // View — tree / flat-list layouts and the three archive states, persisted beside the sidebar mode
      // (domain/settings.js), so the choice survives a restart.
      const [layout, setLayout] = useState("tree");
      const [archive, setArchive] = useState("hide");
      const [viewMenu, setViewMenu] = useState(false);
      const treeRef = useRef(null);
      // One warm-up group per mounted tree: after the first preview is shown, sibling rows
      // open immediately; the active card owns the grace while the pointer crosses the gap.
      const hoverGroupRef = useRef(null);
      if (hoverGroupRef.current === null) hoverGroupRef.current = createSidebarHoverGroup();
      // Relative times age while the page is open; a tick a minute keeps "5 minutes" honest.
      const [now, setNow] = useState(() => Date.now());
      const dialogs = useDialogs();
      // The native menu is drawn by DSH, outside this tree's React node. These refs let its
      // public menu contribution and its click land in the latest mounted tree.
      const sidebarWorkspaceActionRef = useRef(null);
      const sidebarFolderRenameRef = useRef(null);
      // DSH's client status is what its own rows draw; reading the service keeps the rail's dots
      // in step with the panel's.
      const dshStatuses = useDshSessionStatus();
      // The host hands every slot its context-menu bindings; one without the menu plugin has no
      // `useContextMenu` and the rows open nothing.
      const menuHook = props?.useContextMenu;
      const menuBindings = typeof menuHook === "function" ? menuHook() : null;

      // Read once on mount: the row filter must be right on the first paint.
      useEffect(() => {
        let alive = true;
        void (async () => {
          try {
            const payload = await apiGet("/settings");
            const shell = payload?.settings?.shell?.sidebar ?? {};
            if (!alive) return;
            if (SE_SIDEBAR_LAYOUTS.includes(shell.layout)) setLayout(shell.layout);
            if (SE_SIDEBAR_ARCHIVE.includes(shell.archive)) setArchive(shell.archive);
          } catch {
            // A host that cannot answer keeps the shipped pair: tree layout and hide-archived.
          }
        })();
        return () => {
          alive = false;
        };
      }, []);

      // Folded/expanded branches are a host preference, so a fresh port restores them too. The first
      // mount of a page reads the record; subsequent mounts already have the live copy and need no wait.
      // A failed write stays dirty and reports through the tree's hint; the next gesture or mount retries.
      useEffect(() => {
        const receive = (next) => setOpenIds(next);
        const failed = (message) => setHint(message);
        sidebarExpansion.listeners.add(receive);
        sidebarExpansion.errorListeners.add(failed);
        if (sidebarExpansion.lastError) setHint(sidebarExpansion.lastError);
        void sidebarExpansion.hydrate();
        sidebarExpansion.retry();
        return () => {
          sidebarExpansion.listeners.delete(receive);
          sidebarExpansion.errorListeners.delete(failed);
        };
      }, []);

      const saveView = (patch) => {
        if (patch.layout) setLayout(patch.layout);
        if (patch.archive) setArchive(patch.archive);
        const next = { layout, archive, ...patch };
        // All three fields go together: the store replaces the group, so a patch carrying one
        // would reset the other two.
        void apiSend("PUT", "/settings", { shell: { sidebar: { mode: sidebarMode.snapshot(), entry: sidebarMode.entry, ...next } } })
          .catch((error) => setHint(String(error?.message ?? error)));
      };

      // An open menu reads as part of the tree, so the next press elsewhere closes it — and Esc.
      useEffect(() => {
        if (!viewMenu) return;
        const close = (event) => {
          const target = event?.target;
          if (target && typeof target.closest === "function" && target.closest(".se-sbtree-menu, [data-se-viewmenu]")) return;
          setViewMenu(false);
        };
        const onKey = (event) => {
          if (event?.key === "Escape") setViewMenu(false);
        };
        document.addEventListener("pointerdown", close);
        document.addEventListener("keydown", onKey);
        return () => {
          document.removeEventListener("pointerdown", close);
          document.removeEventListener("keydown", onKey);
        };
      }, [viewMenu]);


      const load = useCallback(async (refresh) => {
        setBoot((previous) => ({ ...previous, busy: true }));
        try {
          const data = await apiGet(refresh ? "/bootstrap?refresh=1" : "/bootstrap");
          setBoot({ data, error: "", busy: false });
        } catch (error) {
          setBoot((previous) => ({ ...previous, error: String(error?.message ?? error), busy: false }));
        }
      }, []);

      useEffect(() => {
        void load(false);
      }, [load]);

      // DSH is never still: a conversation appears, the model writes a title, a turn ends, another
      // window deletes a row. The panel follows that stream; a tree that did not read it was only
      // right after refresh, and its rows disagreed with the panel's until someone pressed it.
      const liveReload = useRef({ timer: 0, refresh: false });
      const reloadFromLive = useCallback(
        (refresh = true) => {
          const pending = liveReload.current;
          // Sticky one way: if any event inside the window asked for the walk, the single reload
          // that answers them all takes it.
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
          // A badge flip names the live set and nothing else: re-stamp the dots instead of
          // spending a reload on rows the event did not touch.
          if (Array.isArray(payload.running)) {
            const running = new Set(payload.running.map(String));
            setBoot((previous) => (previous?.data ? { ...previous, data: withRunning(previous.data, running) } : previous));
          }
          const answer = liveAnswer(payload);
          if (answer.reload) reloadFromLive(answer.refresh);
        });
        // A hidden window that missed changes must be right the moment it is looked at again.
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
          if (liveReload.current.timer) clearTimeout(liveReload.current.timer);
          liveReload.current = { timer: 0, refresh: false };
          try {
            document?.removeEventListener?.("visibilitychange", onVisible);
            window?.removeEventListener?.("focus", onVisible);
          } catch {
            /* nothing was added */
          }
        };
      }, [load, reloadFromLive]);

      // Which row is open is the host's fact: the panel polls the same reference for its
      // highlight, and there is no event — the object is replaced, not mutated.
      useEffect(() => {
        const read = () => {
          const uiWorkspace = serviceOf("uiWorkspace");
          setActiveId(uiWorkspace?.mainReference?.sessionId ?? "");
        };
        read();
        // A quarter second separates "follows the conversation" from "lags the click"; the read
        // is one property, so the cost is a timer wake, not a scan.
        const timer = setInterval(read, 250);
        return () => clearInterval(timer);
      }, []);

      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
      }, []);

      const nodes = boot.data?.tree?.nodes ?? {};
      const children = boot.data?.tree?.children ?? {};
      const rows = useMemo(
        () => sidebarRowsOf({ data: boot.data, dshStatuses, query, layout, archive, openIds, now }),
        [boot.data, openIds, query, layout, archive, dshStatuses, now],
      );

      // A drag resolves the row under the pointer from the DOM, so rows are read off a ref, never
      // recomputed per pointer move.
      useEffect(() => {
        rowsRef.current = new Map(rows.map((row) => [row.id, row]));
      }, [rows]);

      // Containers on the open Session's path: the open row fills, its folders carry a quieter
      // mark — "where am I" is the question a sidebar answers first.
      const pathIds = useMemo(() => {
        const out = new Set();
        if (!activeId) return out;
        const sessions = Array.isArray(boot.data?.sessions) ? boot.data.sessions : [];
        const home = sessions.find((session) => session?.id === activeId)?.home;
        if (!home) return out;
        const parentOf = new Map();
        for (const [parent, kids] of Object.entries(children)) {
          for (const kid of Array.isArray(kids) ? kids : []) parentOf.set(kid, parent);
        }
        let cursor = home;
        while (cursor && !out.has(cursor)) {
          out.add(cursor);
          cursor = parentOf.get(cursor);
        }
        return out;
      }, [activeId, boot.data, children]);

      // The host's own right-click menu, bound to its row: a Session target is what every host
      // menu knows, a Workspace node carries the registry id its menu needs.
      const triggerFor = (row) => {
        if (!menuBindings || typeof menuBindings.getTriggerProps !== "function") return null;
        const target = targetOf(row);
        if (target === null) return null;
        try {
          return menuBindings.getTriggerProps(target);
        } catch {
          return null;
        }
      };

      // The More button is the host's own factory, so the menu is the host's: same entries.
      const menuButtonFor = (row) => {
        const render = props?.renderFactorySlot;
        const target = targetOf(row);
        if (typeof render !== "function" || target === null) return null;
        try {
          return render("contextMenu.button", { target, label: row.title, size: "row", opener: null });
        } catch {
          return null;
        }
      };

      // new-session goes through the host's service, not a slot prop: no host slot hands
      // `startSession` down, so asking props meant the button could only say "not supported".
      // The workspace is `homeWorkspaceId` — a folder never stores the one it sits in, and reading
      // `node.workspaceId` sent every draft made inside a folder to the default workspace. A
      // folder is not a place DSH knows, so the draft is armed on the host first, then filed.
      const startSession = async (row) => {
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.startSession !== "function") {
          setHint(T("common.dshVersionExposesNewSessionApi"));
          return;
        }
        const node = nodes[row.id] ?? null;
        const workspaceId = node?.homeWorkspaceId ?? row.workspaceId ?? "";
        if (!workspaceId) {
          setHint(T("common.newSessionHasStartedInsideWorkspace"));
          return;
        }
        if (node && node.kind === "folder" && node.fixed !== true) {
          try {
            await apiSend("POST", "/sessions/placement/pending", { parent: node.id }, { ifMatch: false });
          } catch {
            // A draft opening at the workspace root is what happened before this hop; it must
            // never stop the draft.
          }
        }
        try {
          uiWorkspace.startSession(workspaceId);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      // new folder: the name comes from the plugin's dialog because `window.prompt` is disabled
      // in Electron and answers null.
      const newFolder = async () => {
        const name = await dialogs.ask({
          title: T("common.newFolder"),
          message: T("sidebar.folderCreatedTopLevelDragAnywhereElse"),
          placeholder: T("common.newFolder"),
          value: T("common.newFolder"),
          confirmLabel: T("common.created"),
          maxLength: 64,
        });
        if (name === null) return;
        const trimmed = String(name).trim();
        if (!trimmed) return;
        try {
          await apiSend("POST", "/folders", { name: trimmed, parent: FIXED.root });
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      // Right-click and More on a Workspace now stay entirely native. Its built-in Rename/Delete
      // write to the replaced WorkspaceBrowser's private dialog store, so catch only those two
      // native selections in the capture phase before the overlay's own onClick can select them.
      // Closing the overlay first frees the keyboard and pointer for the plugin's dialog channel.
      useEffect(() => {
        if (typeof document?.addEventListener !== "function") return;
        const onClick = (event) => {
          const contextMenus = serviceOf("contextMenus");
          const hit = nativeWorkspaceMenuAction(contextMenus, event);
          if (!hit) return;
          event.preventDefault?.();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          try {
            contextMenus.close?.();
          } catch {
            /* the request below still reaches the host if the overlay was already closing */
          }
          void sidebarWorkspaceActionRef.current?.(hit);
        };
        document.addEventListener("click", onClick, true);
        return () => document.removeEventListener("click", onClick, true);
      }, []);

      // DSH's registry owns the menu. This contribution supplies only the folder action and calls
      // back into the mounted tree, keeping that tree out of application-global state.
      useEffect(() => {
        const handler = (folder) => {
          if (typeof sidebarFolderRenameRef.current !== "function") return false;
          void sidebarFolderRenameRef.current(folder);
          return true;
        };
        sidebarFolderRenameHandlers.add(handler);
        return () => {
          sidebarFolderRenameHandlers.delete(handler);
        };
      }, []);

      // The native dialogs lived in the replaced browser. These two prompts use the plugin's dialog
      // channel and the host routes, which own the registry writes and invalidate the sidebar.
      const renameWorkspace = async (workspace) => {
        const name = await dialogs.ask({
          title: T("menu.renameWorkspace"),
          placeholder: T("common.workspace"),
          value: workspace.title,
          confirmLabel: T("common.rename"),
          cancelLabel: T("common.cancel"),
          maxLength: 64,
          validate: (text) => Boolean(String(text ?? "").trim()) || T("dialogs.invalidInput"),
        });
        if (name === null) return;
        const trimmed = String(name).trim();
        if (!trimmed || trimmed === String(workspace.title ?? "").trim()) return;
        try {
          const result = await apiSend("POST", "/workspaces/" + encodeURIComponent(workspace.workspaceId) + "/rename", { title: trimmed });
          const stored = typeof result?.title === "string" && result.title ? result.title : trimmed;
          setHint(T("rename.workspaceRenamed", [stored]));
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      const deleteWorkspace = async (workspace) => {
        const confirmed = await dialogs.confirm({
          title: T("common.deleteWorkspace"),
          message: T("export.removeWorkspaceRegistrationFolderSessionsStayReturn", [workspace.title]),
          confirmLabel: T("common.delete"),
          cancelLabel: T("common.cancel"),
          danger: true,
        });
        if (!confirmed) return;
        try {
          await apiSend("POST", "/workspaces/" + encodeURIComponent(workspace.workspaceId) + "/delete", {});
          setHint(T("export.workspaceRemovedSessionsUngrouped"));
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      // A real folder belongs to this plugin's tree. Its contribution is rendered by DSH's native
      // context menu for both right-click and More, and PATCH validates the name and revision.
      const renameFolder = async (folder) => {
        const folderId = String(folder?.folderId ?? "");
        if (!folderId) return;
        const current = String(folder?.displayTitle ?? "");
        const name = await dialogs.ask({
          title: T("menu.renameFolder"),
          placeholder: T("common.folder"),
          value: current,
          confirmLabel: T("common.rename"),
          cancelLabel: T("common.cancel"),
          maxLength: 64,
          validate: (text) => Boolean(String(text ?? "").trim()) || T("dialogs.invalidInput"),
        });
        if (name === null) return;
        const trimmed = String(name).trim();
        if (!trimmed || trimmed === current.trim()) return;
        try {
          const result = await apiSend("PATCH", "/folders/" + encodeURIComponent(folderId), { name: trimmed });
          setHint(T("rename.renamed"));
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      sidebarWorkspaceActionRef.current = (hit) => (hit.action === "delete" ? deleteWorkspace(hit.workspace) : renameWorkspace(hit.workspace));
      sidebarFolderRenameRef.current = renameFolder;


      // new workspace is the host's flow in the host's order: pick a directory, then register it. A
      // Workspace is a real folder on disk — the one thing this rail cannot mint itself.
      const newWorkspace = async () => {
        if (typeof props?.requestAddWorkspace === "function") {
          props.requestAddWorkspace();
          return;
        }
        const uiWorkspace = serviceOf("uiWorkspace");
        let registry = null;
        for (const name of ["workspaces", "workspaceRegistry"]) {
          const service = serviceOf(name);
          // Probed, not declared: on 0.3.0 an undeclared service is a guard whose property read
          // throws, so `typeof service.create` would escape `apply()`.
          const create = serviceProperty(name, "create");
          if (service && typeof create === "function") {
            registry = service;
            break;
          }
        }
        if (!uiWorkspace || typeof uiWorkspace.pickDirectory !== "function" || registry === null) {
          setHint(T("sidebar.dshBuildCannotAddWorkspaces"));
          return;
        }
        let target = "";
        try {
          target = await uiWorkspace.pickDirectory();
        } catch (error) {
          setHint(String(error?.message ?? error));
          return;
        }
        // A dismissed dialog is a no-op, not an error.
        if (typeof target !== "string" || target === "") return;
        try {
          await registry.create({ path: target });
          setHint("");
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      const toggle = (id) => {
        // A press that became a drag is not a click: toggling would close the branch the user
        // just carried something out of.
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        sidebarExpansion.change((previous) => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };

      // pin / archive are host writes (POST /sessions/:id/pin|unpin|archive|unarchive,
      // src/routes/sessions.js:69-96), so the answer is the host's list and load() re-reads.
      // An archived row stays dimmed so the same button takes it back: this rail has no show-archived.
      const runSessionAction = async (id, action, note) => {
        setHint("");
        try {
          await apiSend("POST", "/sessions/" + encodeURIComponent(id) + "/" + action, {}, { ifMatch: false });
          setHint(note);
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      const pinSessionRow = (row) => {
        const id = row.type === "session" ? row.id : String(row.targetId ?? "");
        if (!id) return;
        void runSessionAction(id, row.pinned ? "unpin" : "pin", row.pinned ? T("common.unpin") : T("common.pinned"));
      };

      const archiveSessionRow = (row) => {
        const id = row.type === "session" ? row.id : String(row.targetId ?? "");
        if (!id) return;
        void runSessionAction(id, row.archived ? "unarchive" : "archive", row.archived ? T("common.unarchive") : T("common.archived"));
      };

      const openSession = (id) => {
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") return;
        // The row highlights on the click, not on the next poll: the gesture is the evidence.
        setActiveId(id);
        try {
          uiWorkspace.openSession(id);
        } catch {
          // A session the host already dropped throws; the next scan removes its row.
        }
      };

      // jump to the real folder: a container shortcut's target already has a row, so the click belongs
      // there — every ancestor unfolds, the row scrolls in and flashes. Opening the reference
      // unfolded an empty branch and read as a dead row.
      const revealNode = (id) => {
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        const requested = String(id ?? "");
        // A workspace reference stores the host's registry id; its tree node owns the `w-` prefix.
        const target = nodes[requested] ? requested : nodes["w-" + requested] ? "w-" + requested : "";
        if (!target) return;
        // The flat list draws one row per match and no branches: revealing a container there means
        // showing it in the tree. The choice is not saved, so the View setting stays as it was.
        if (layout === "list") setLayout("tree");
        const chain = [];
        const seen = new Set([target]);
        let cursor = nodes[target]?.parent ?? "";
        while (cursor && !seen.has(cursor)) {
          seen.add(cursor);
          chain.push(cursor);
          cursor = nodes[cursor]?.parent ?? "";
        }
        sidebarExpansion.change((previous) => {
          const next = new Set(previous);
          next.add(FIXED.root);
          for (const key of chain) next.add(key);
          next.add(target);
          return next;
        });
        setFlashId(target);
      };

      // The flash is also the scroll: the row only reaches the DOM once its ancestors rendered.
      useEffect(() => {
        if (!flashId) return;
        const box = rowsBoxRef.current;
        const element = box && typeof box.querySelector === "function"
          ? box.querySelector('[data-se-rowid="' + flashId + '"]')
          : null;
        if (element && typeof element.scrollIntoView === "function") {
          element.scrollIntoView({ block: "nearest" });
        }
        const timer = setTimeout(() => setFlashId(""), 1400);
        return () => clearTimeout(timer);
      }, [flashId]);
      // ── dragging:one gesture, two entry points ──────────────────────────────────────────
      // The gesture is a POINTER drag: a native dragstart is unreliable inside the host's sidebar.
      // Native drag events are still honoured — those arrive from the panel, the one crossing
      // whose press this tree never sees.
      const rowAtPoint = (x, y) => {
        if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
        const hit = document.elementFromPoint(x, y);
        const element = hit && typeof hit.closest === "function" ? hit.closest("[data-se-rowid]") : null;
        const id = element ? element.getAttribute("data-se-rowid") : "";
        return id ? rowsRef.current.get(id) ?? null : null;
      };

      // Only containers take a drop, and only the kind they advertise. The rules are not derived
      // here: `canDropInTree` (src/client/10-breadcrumbs-and-rows.js) already answers it for the
      // panel — fixed nodes, `accepts.folder`, workspace-in-workspace, subtree cycle — and a
      // second copy is what once turned every drop into a shortcut. The host re-checks on the
      // wire (`canMove`), so a guide on a target the server will refuse is a promise we cannot keep.
      const canMoveInto = (nodeId, parentId) => {
        const node = nodes[nodeId];
        if (!node || nodeId === parentId) return false;
        // A shortcut is a pointer, not a thing: moving it would relocate the pointer while the
        // target stayed put (one user report: "why did you move my shortcut away"). References are made and
        // removed from the row menu, never dragged.
        if (node.kind === "shortcut") return false;
        // Already there: the host accepts and rewrites nothing, so a guide would be noise.
        if ((node.parent ?? "") === parentId) return false;
        return canDropInTree(nodeId, parentId, nodes, children);
      };

      // pinned / todo are reference containers (`accepts.session` false, `accepts.shortcut` true,
      // src/domain/tree-rules.js, src/domain/shortcuts.js), so a drop there stores a shortcut and
      // the guide promises what the release does. `accepts.shortcut` alone is not the signal —
      // every node but root / all / bin has it, and keying the route on it turned "move this in
      // here" into "add a shortcut" while the node itself never moved.
      const takesReference = (row) =>
        row?.accepts?.shortcut === true
        && row?.accepts?.folder !== true
        && row?.accepts?.session !== true;

      const dropReadyFor = (row, carried) => {
        if (!row || row.type !== "node" || !carried) return false;
        const sessions = carried.sessions ?? [];
        const nodeIds = carried.nodes ?? [];
        if (nodeIds.length > 0) {
          // ungrouped is a fixed row that files real sessions. A fixed row that takes references
          // (pinned / todo) still takes a *container* as one: that is all such a row can hold.
          if (row.fixed === true) {
            // ungrouped is fixed *and* a structural container (the host's holdsDirectories says so),
            // so a folder dropped there is a real move: refusing it told the user "no" to
            // something the server accepts.
            if (nodeIds.some((id) => canMoveInto(id, row.id))) return true;
            return takesReference(row) && nodeIds.some((id) => nodes[id] && nodes[id].kind !== "shortcut" && id !== row.id);
          }
          return nodeIds.some((id) => canMoveInto(id, row.id));
        }
        if (sessions.length > 0) {
          if (row.accepts?.session === true) return true;
          return takesReference(row);
        }
        return false;
      };

      // root is never drawn as a row (its children *are* the top level) but is still somewhere
      // things go: a row under the pointer wins, and the empty list area plus the root strip
      // resolve to the root. Sessions are not filed here — a Session's container is its Workspace.
      const dropReadyAtRoot = (carried) => (carried?.nodes ?? []).some((id) => canMoveInto(id, FIXED.root));

      const rootZoneAt = (x, y) => {
        if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return false;
        const hit = document.elementFromPoint(x, y);
        if (!hit || typeof hit.closest !== "function") return false;
        if (hit.closest("[data-se-rowid]")) return false;
        return Boolean(hit.closest("[data-se-rootzone]"));
      };

      // Where a release would land, as an id: a row, the root, or nothing.
      const dropTargetAt = (x, y, carried) => {
        const row = rowAtPoint(x, y);
        if (row) return dropReadyFor(row, carried) ? row.id : "";
        return dropReadyAtRoot(carried) && rootZoneAt(x, y) ? FIXED.root : "";
      };

      const ghostMove = (x, y) => {
        const ghost = ghostRef.current;
        if (ghost) ghost.style.transform = `translate(${x + 12}px, ${y + 10}px)`;
      };

      const ghostDrop = () => {
        const ghost = ghostRef.current;
        ghostRef.current = null;
        if (ghost && typeof ghost.remove === "function") ghost.remove();
      };

      // The one place a drop is carried out, whichever gesture produced it; root is the same
      // request with the tree's own root as the parent.
      const commitDrop = async (targetId, carried) => {
        if (!targetId || !carried) return;
        const atRoot = targetId === FIXED.root;
        const row = atRoot ? null : rowsRef.current.get(targetId);
        if (atRoot ? !dropReadyAtRoot(carried) : !dropReadyFor(row, carried)) return;
        // pinned / todo hold references, so the drop is POST /shortcuts: the session keeps its
        // workspace and the row that appears is a pointer (docs/api.md:288,300). A shortcut to a
        // shortcut is a pointer to a pointer, so those are skipped.
        if (row && takesReference(row)) {
          const known = new Set();
          for (const session of boot.data?.sessions ?? []) known.add(String(session?.id));
          try {
            for (const id of carried.sessions ?? []) {
              if (!known.has(id)) continue;
              await apiSend("POST", "/shortcuts", { kind: "session", targetId: id, parent: targetId });
            }
            for (const id of carried.nodes ?? []) {
              const node = nodes[id];
              if (!node || node.kind === "shortcut") continue;
              // A workspace reference stores the *native* workspace id: the host rebuilds the
              // tree id with the `w-` prefix when it resolves a pointer (src/domain/shortcuts.js),
              // so sending `w-…` makes it look for `w-w-…` (the host answers "no workspace to point at").
              const pointerKind = node.kind === "workspace" ? "workspace" : "folder";
              const pointerTarget =
                pointerKind === "workspace" ? node.workspaceId ?? String(id).replace(/^w-/, "") : id;
              await apiSend("POST", "/shortcuts", { kind: pointerKind, targetId: pointerTarget, parent: targetId });
            }
            setHint("");
            await load(true);
          } catch (error) {
            setHint(String(error?.message ?? error));
          }
          return;
        }
        const filing = atRoot ? [] : (carried.sessions ?? []).filter((id) => !nodes[id]);
        const nodeIds = (carried.nodes ?? []).filter((id) => nodes[id] && canMoveInto(id, targetId));
        if (filing.length === 0 && nodeIds.length === 0) return;
        try {
          // Sessions take the call the panel's own drop makes, `move: true` included: a folder in
          // another workspace pulls the session in first, instead of the row wearing a label while
          // the transcript stays behind (src/client/13f-hook-clipboard.js).
          let movedCount = 0;
          let problem = "";
          if (filing.length > 0) {
            const result = await apiSend("POST", "/sessions/placement", { ids: filing, parent: targetId, move: true });
            movedCount = Array.isArray(result?.moved) ? result.moved.length : 0;
            const failed = Array.isArray(result?.failed) ? result.failed : [];
            // The host's refusal text (e.g. session-active) is already a user-facing sentence.
            if (failed.length > 0) problem = String(failed[0]?.message ?? "");
          }
          // Containers move through the panel's one sender (src/client/13g-hook-drag-and-drop.js):
          // one request per node, so the rail and the tree pane file a node alike.
          await sendNodeMoves(nodeIds, targetId);
          if (movedCount > 0) {
            // A real move rewrote the session header's cwd, and the host's sidebar keeps the old
            // workspace until it re-pulls — ask it to, exactly as cut/paste does.
            await requestDshRefresh();
          }
          setHint(problem);
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      const beginPointerDrag = (event, row) => {
        if (!event || event.button !== 0) return;
        // The trailing strip belongs to the row's buttons: a press there is new-session or More.
        const origin = event.target;
        if (origin && typeof origin.closest === "function" && origin.closest(".se-sbtree-actions")) return;
        // A reference row is addressed by what it points at: a drag means "move that folder" to
        // the hand and "move the pointer" to the host — neither is what was asked, so no gesture.
        if (row?.kind === "shortcut") return;
        if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
        const payload = dragPayloadFor(row);
        const startX = event.clientX ?? 0;
        const startY = event.clientY ?? 0;
        let armed = false;
        const move = (moveEvent) => {
          if (!armed) {
            // A press that drifts is a drag; a press that does not is a click.
            const drift = Math.abs((moveEvent.clientX ?? 0) - startX) + Math.abs((moveEvent.clientY ?? 0) - startY);
            if (drift < 6) return;
            armed = true;
            sidebarDrag = payload;
            setDrag({ ids: payload.sessions.concat(payload.nodes), title: row.title });
            if (document.body) document.body.classList.add("se-sbtree-dragging");
            if (document.body && typeof document.createElement === "function") {
              const ghost = document.createElement("div");
              ghost.className = "se-sbtree-ghost";
              ghost.textContent = String(row.title ?? "");
              document.body.appendChild(ghost);
              ghostRef.current = ghost;
            }
          }
          ghostMove(moveEvent.clientX ?? 0, moveEvent.clientY ?? 0);
          const next = dropTargetAt(moveEvent.clientX ?? 0, moveEvent.clientY ?? 0, payload);
          setDropId((previous) => (previous === next ? previous : next));
        };
        const cleanup = () => {
          document.removeEventListener("pointermove", move, true);
          document.removeEventListener("pointerup", release, true);
          document.removeEventListener("pointercancel", abandon, true);
          ghostDrop();
          if (document.body) document.body.classList.remove("se-sbtree-dragging");
          setDropId("");
          setDrag(null);
          sidebarDrag = null;
        };
        const release = (upEvent) => {
          cleanup();
          if (!armed) return;
          // The click after this pointerup belongs to the drag: it opens and toggles nothing.
          lastDragAt = Date.now();
          const target = dropTargetAt(upEvent.clientX ?? 0, upEvent.clientY ?? 0, payload);
          if (target) void commitDrop(target, payload);
        };
        const abandon = () => {
          cleanup();
          if (armed) lastDragAt = Date.now();
        };
        document.addEventListener("pointermove", move, true);
        document.addEventListener("pointerup", release, true);
        document.addEventListener("pointercancel", abandon, true);
      };

      const dragOverNode = (event, row) => {
        if (!dropReadyFor(row, sidebarDragOf(event))) return;
        event?.preventDefault?.();
        if (event?.dataTransfer) event.dataTransfer.dropEffect = "move";
        if (dropId !== row.id) setDropId(row.id);
      };

      const dragLeaveNode = (row) => {
        if (dropId === row.id) setDropId("");
      };

      const dropOnNode = (event, row) => {
        event?.preventDefault?.();
        // Read the payload before anything clears it: a native drop may carry the ids only there.
        const carried = sidebarDragOf(event);
        setDropId("");
        void commitDrop(row.id, carried);
      };

      // Closing the pill must drop the filter too: a hidden control with a tree filtered to
      // nothing reads as broken.
      const closeSearch = () => {
        setSearchOpen(false);
        setQuery("");
      };

      // A container in the air always brings the root affordance back: only a *legal* move lights
      // it, but hiding it when the move happens to be a no-op made it look broken.
      const carryingNode = Boolean(drag) && (sidebarDrag?.nodes?.length ?? 0) > 0;
      const rootReady = Boolean(drag) && dropReadyAtRoot(sidebarDrag);

      // One View menu row: a tick on the answer in force, blank otherwise — five labels with no
      // mark say nothing about which one is on.
      const menuItem = (label, checked, run) => h("button", {
        type: "button",
        role: "menuitemradio",
        "aria-checked": checked ? "true" : "false",
        className: "se-sbtree-menu-item" + (checked ? " is-checked" : ""),
        onClick: () => {
          run();
          setViewMenu(false);
        },
      },
        h("span", { className: "se-sbtree-menu-check" }, checked ? h(Icon, { name: "check", size: 14 }) : null),
        h("span", { className: "se-sbtree-menu-label" }, label));

      return h("div", { className: "se-sbtree", ref: treeRef },
        h("div", { className: "se-sbtree-head" + (searchOpen ? " is-searching" : "") },
          // session tree, not sidebar: it replaces the host's workspace list and the name should say what
          // is inside.
          h("span", { className: "se-sbtree-title" }, T("sidebar.sessionTree")),
          // Search is the host's inline control: an icon that opens a pill in the header row.
          h("span", { className: "se-sbtree-search" + (searchOpen ? " is-open" : "") },
            h("button", {
              type: "button",
              className: "se-sbtree-btn",
              title: T("sidebar.searchSidebar"),
              "aria-label": T("sidebar.searchSidebar"),
              "aria-expanded": searchOpen ? "true" : "false",
              onClick: () => (searchOpen ? closeSearch() : setSearchOpen(true)),
            }, h(Icon, { name: "search", size: 16 })),
            h("input", {
              type: "search",
              className: "se-sbtree-searchinput",
              ref: searchInputRef,
              value: query,
              placeholder: T("sidebar.searchSidebar"),
              "aria-label": T("sidebar.searchSidebar"),
              tabIndex: searchOpen ? 0 : -1,
              onChange: (event) => setQuery(String(event?.target?.value ?? "")),
              onKeyDown: (event) => {
                if (event?.key === "Escape") closeSearch();
              },
            }),
            searchOpen
              ? h("button", {
                type: "button",
                className: "se-sbtree-searchclose",
                title: T("sidebar.clearSearch"),
                "aria-label": T("sidebar.clearSearch"),
                onClick: closeSearch,
              }, h(Icon, { name: "x", size: 12 }))
              : null),
          // new workspace hands off to the host: it owns the picker, the registry and "a Workspace
          // is a real folder on disk".
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("sidebar.newWorkspace"),
            "aria-label": T("sidebar.newWorkspace"),
            onClick: () => {
              void newWorkspace();
            },
          }, h(Icon, { name: "monitorplus", size: 16 })),
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("common.newFolder"),
            "aria-label": T("common.newFolder"),
            onClick: () => {
              void newFolder();
            },
          }, h(Icon, { name: "folderplus", size: 16 })),
          // View: the host's browser header carries group-by and filter-sessions and this tree replaces
          // that header. It takes the refresh slot — live updates already keep the rows current.
          h("button", {
            type: "button",
            className: "se-sbtree-btn" + (viewMenu ? " is-on" : ""),
            title: T("sidebar.filterSessions"),
            "aria-label": T("sidebar.filterSessions"),
            "aria-haspopup": "menu",
            "aria-expanded": viewMenu ? "true" : "false",
            "data-se-viewmenu": "1",
            onClick: () => {
              setWorkspaceMenu(null);
              setViewMenu((open) => !open);
            },
          }, h(Icon, { name: "filter", size: 16 })),
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("sidebar.backNativeSidebar"),
            "aria-label": T("sidebar.backNativeSidebar"),
            onClick: () => {
              void setSidebarMode("native").catch(() => {});
            },
          }, h(Icon, { name: "list", size: 16 }))),
        viewMenu
          ? h("div", {
            className: "se-sbtree-menu",
            role: "menu",
            "aria-label": T("sidebar.filterSessions"),
            onPointerDown: (event) => event.stopPropagation(),
          },
            h("div", { className: "se-sbtree-menu-title" }, T("sidebar.grouping")),
            menuItem(T("sidebar.groupBySessionTree"), layout === "tree", () => saveView({ layout: "tree" })),
            menuItem(T("sidebar.singleList"), layout === "list", () => saveView({ layout: "list" })),
            h("div", { className: "se-sbtree-menu-sep" }),
            h("div", { className: "se-sbtree-menu-title" }, T("sidebar.filterSessions")),
            menuItem(T("sidebar.hideArchived"), archive === "hide", () => saveView({ archive: "hide" })),
            menuItem(T("sidebar.showAll"), archive === "all", () => saveView({ archive: "all" })),
            menuItem(T("sidebar.showArchived"), archive === "only", () => saveView({ archive: "only" })))
          : null,
        boot.error
          ? h("div", { className: "se-sbtree-empty" }, boot.error)
          : rows.length === 0
            ? h("div", { className: "se-sbtree-empty" }, boot.busy ? T("sidebar.reading") : query.trim() ? T("sidebar.nothingMatches") : T("sidebar.workspacesYet"))
            : h("div", {
              ref: rowsBoxRef,
              className: "se-sbtree-rows"
                + (rootReady ? " is-root-guide" : "")
                + (dropId === FIXED.root ? " is-root-drop" : ""),
              role: "tree",
              "data-se-rootzone": "1",
            },
              rows.map((row) =>
                h(SidebarHoverCard, {
                  key: row.type + ":" + row.id,
                  preview: row.preview ?? null,
                  now,
                  group: hoverGroupRef.current,
                  disabled: Boolean(drag),
                },
                  h(SidebarRow, {
                    row,
                    depth: row.depth,
                    open: openIds.has(row.id),
                    onToggle: toggle,
                    onOpen: openSession,
                    activeId,
                    menuButton: menuButtonFor(row),
                    onNewSession: startSession,
                    onPin: pinSessionRow,
                    onArchive: archiveSessionRow,
                    onReveal: revealNode,
                    flashed: flashId === row.id,
                    onDragStart: beginPointerDrag,
                    onDragOver: dragOverNode,
                    onDragLeave: dragLeaveNode,
                    onDrop: dropOnNode,
                    dropReady: dropId === row.id,
                    dropGuide: Boolean(drag) && dropReadyFor(row, sidebarDrag),
                    dragSource: Boolean(drag) && drag.ids.includes(row.id),
                    inPath: pathIds.has(row.id),
                    trigger: triggerFor,
                  })),
              )),
        // The root is a target, not a row: it appears while a container is carried. It hangs
        // below the scrolling list on purpose — inside it, a long tree pushed the only "move it
        // back up" target below the fold, where it could neither be seen nor hit.
        carryingNode
          ? h("div", {
            className: "se-sbtree-rootzone"
              + (dropId === FIXED.root ? " is-hot" : "")
              + (rootReady ? "" : " is-muted"),
            "data-se-rootzone": "1",
          },
            h(Icon, { name: "folder", size: 13 }),
            h("span", null, T("common.root")))
          : null,
        hint ? h("div", { className: "se-sbtree-hint" }, hint) : null);
    }

    // toggle sidebar — one button in the workspace header. The header belongs to the host's browser, so
    // the button is portalled into it (HeaderMount), not registered: the slot the header lives in
    // is the one the tree replaces, and in tree mode the tree's own head carries the way back.
    function SidebarHeaderButton() {
      const mode = useSyncExternalStore(sidebarMode.subscribe, sidebarMode.snapshot, sidebarMode.snapshot);
      const entry = useSyncExternalStore(sidebarMode.subscribe, sidebarMode.entrySnapshot, sidebarMode.entrySnapshot);
      const tree = mode === "tree";
      // tree-sidebar toggle off: the host's header keeps its own buttons; the mode still applies.
      if (!entry) return null;
      const label = tree ? T("sidebar.backNativeSidebar") : T("sidebar.switchSidebar");
      return h("button", {
        type: "button",
        className: "se-hdr-toggle",
        title: label,
        "aria-label": label,
        "aria-pressed": tree,
        // The host's handlers treat a press in the header as "open the search"; this button means
        // one thing, so the press stops here.
        onMouseDown: (event) => event.stopPropagation(),
        onClick: (event) => {
          event.stopPropagation();
          void setSidebarMode(tree ? "native" : "tree").catch(() => {});
        },
      }, h(Icon, { name: "list", size: 16 }));
    }

    // The seat for the header button: the host's `data-sidebar-workspace-header`, as its last
    // child — never inside the action row, whose siblings carry click handlers (the search slot
    // would pop on every press). React owns that header, so the seat is watched, not assumed.
    function HeaderMount() {
      const [seat, setSeat] = useState(null);
      useEffect(() => {
        if (typeof document === "undefined" || !document.querySelector) return () => {};
        const node = document.createElement("span");
        node.className = "se-hdr-seat";
        const attach = () => {
          const header = document.querySelector("[data-sidebar-workspace-header]");
          if (!header) return false;
          if (node.parentNode === header) return true;
          header.appendChild(node);
          setSeat(node);
          return true;
        };
        attach();
        if (typeof MutationObserver !== "function") return () => {};
        const observer = new MutationObserver(() => {
          if (node.parentNode === null) {
            // React rebuilt the header and took the seat with it.
            attach();
            return;
          }
          const header = document.querySelector("[data-sidebar-workspace-header]");
          if (header && node.parentNode !== header) header.appendChild(node);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => {
          observer.disconnect();
          if (node.parentNode) node.parentNode.removeChild(node);
          setSeat(null);
        };
      }, []);
      if (!seat) return null;
      const portal = getPortalFn();
      return portal ? portal(h(SidebarHeaderButton, null), seat) : null;
    }

    // Keep the slot registration in step with the setting. A thrown register leaves the rail
    // exactly as it was (native): the failure mode of a shadowed slot is "no sidebar at all" — the
    // host renders the winner, and an entry that throws is not one.
    function installSidebarSwap(ctx) {
      ctx.effect?.(() => {
        let dispose = null;
        let disposeFolderMenu = null;
        // A real folder has no native menu target of its own. Contribute Rename under a private
        // target kind through DSH's public registry; its own trigger, button factory and overlay
        // then draw the native menu. Missing service (or a host refusal) simply leaves folders
        // without this extra action rather than breaking the rail.
        try {
          const contextMenus = serviceOf("contextMenus");
          if (contextMenus && typeof contextMenus.register === "function") {
            disposeFolderMenu = contextMenus.register({
              id: "folder-rename",
              target: SIDEBAR_FOLDER_MENU_KIND,
              order: 100,
              resolve(value, signal) {
                if (signal?.aborted || typeof value?.folderId !== "string" || !value.folderId) return [];
                const folder = { folderId: value.folderId, displayTitle: String(value.displayTitle ?? "") };
                return [{
                  id: "rename",
                  label: T("menu.renameFolder"),
                  icon: { key: "workspace.rename" },
                  run: () => {
                    for (const handler of [...sidebarFolderRenameHandlers]) {
                      if (handler(folder) === true) return;
                    }
                  },
                }];
              },
            }) ?? null;
          }
        } catch {
          disposeFolderMenu = null;
        }
        // Read before drawing: a boot with tree saved must come up in the tree, not DSH's list.
        // The store starts native so nothing is shadowed on a host that cannot answer.
        void refreshSidebarMode();
        const apply = (mode) => {
          if (mode === "tree" && !dispose) {
            try {
              dispose = ctx.slots.inject("sidebar.workspaces", () =>
                ctx.slots.register(
                  {
                    name: "sidebar.workspaces",
                    id: "session-navigator-sidebar",
                    priority: -1,
                    locale: NS,
                  },
                  SidebarTree,
                ),
              ) ?? null;
            } catch {
              dispose = null;
            }
            return;
          }
          if (mode !== "tree" && dispose) {
            dispose();
            dispose = null;
          }
        };
        apply(sidebarMode.snapshot());
        const unsubscribe = sidebarMode.subscribe(() => {
          const mode = sidebarMode.snapshot();
          // Every arrival at native is a fresh mount, and a fresh mount replays its last search.
          if (mode === "native") collapseReplayedSearch();
          apply(mode);
        });
        return () => {
          unsubscribe();
          if (dispose) dispose();
          dispose = null;
          try {
            disposeFolderMenu?.();
          } catch {
            /* the host may already have disposed its registry */
          }
          disposeFolderMenu = null;
        };
      }, "session-navigator: sidebar swap");
    }
