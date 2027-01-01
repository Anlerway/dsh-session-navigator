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
    // Four display orders for the tree. Only "custom" reads the saved mixed row order; the
    // automatic orders leave it untouched, so switching back restores the hand-made arrangement.
    const SE_SIDEBAR_SORTS = ["default", "name", "created", "custom"];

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

    // Creation stamps arrive as epoch numbers (sessions/folders) or ISO strings (workspaces).
    function numericStampOf(value) {
      if (typeof value === "number") return Number.isFinite(value) ? value : null;
      if (typeof value === "string" && value.trim() !== "") {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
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
    const sidebarFolderDeleteHandlers = new Set();

    const isSidebarFolderRow = (row) => Boolean(row) && row.type === "node" && row.kind === "folder" && row.shortcut !== true && row.fixed !== true && typeof row.id === "string" && row.id.length > 0;

    // The host menu target one row describes: sessions and Workspaces use the host's built-ins,
    // real folders its menu plus this plugin's rename and delete contributions. References have no target of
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
    // own routes (/sessions/placement for a grouping-only drop, /move for a workspace membership transfer).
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

    /** The string tags a Session carries, ignoring malformed sidecar values. */
    function sidebarSessionTagsOf(session) {
      return Array.isArray(session?.tags) ? session.tags.filter((tag) => typeof tag === 'string') : [];
    }

    /** The local metadata field that contains `needle`, with tags taking precedence over the note. */
    function sidebarMetadataFieldOf(session, needle) {
      if (needle === '') return '';
      if (sidebarSessionTagsOf(session).some((tag) => tag.toLowerCase().includes(needle))) return 'tags';
      if (typeof session?.note === 'string' && session.note.toLowerCase().includes(needle)) return 'note';
      return '';
    }

    /** Apply the host's complete pin/archive list without mutating the rows that are already rendered.
     * Archived children inherit from their parent just as buildSessionView does in the bootstrap. */
    function sidebarSessionsWithFlags(sessions, archiveAction, ids) {
      const marked = new Set((Array.isArray(ids) ? ids : []).map(String));
      const byId = new Map(sessions.map((session) => [String(session.id), session]));
      const inherited = new Map();
      const isArchived = (session) => {
        if (marked.has(String(session.id))) return true;
        if (inherited.has(session.id)) return inherited.get(session.id);
        inherited.set(session.id, false);
        const parent = session.parentSession ? byId.get(session.parentSession) : null;
        const value = parent ? isArchived(parent) : false;
        inherited.set(session.id, value);
        return value;
      };
      return sessions.map((session) => {
        if (!archiveAction) {
          const pinned = marked.has(String(session.id));
          return session.pinned === pinned ? session : { ...session, pinned };
        }
        const archived = session.isSubagent ? isArchived(session) : marked.has(String(session.id));
        return session.archived === archived ? session : { ...session, archived };
      });
    }

    // The rows both layouts draw. Split out of the component so the search rule is testable without a
    // React harness: the tree nests containers, the flat list ranks sessions until a search finds a
    // container, and both read one predicate for "found".
    function sidebarRowsOf(input) {
      const { data, dshStatuses, query, layout, archive, openIds, now } = input;
      const sortMode = SE_SIDEBAR_SORTS.includes(input.sortMode) ? input.sortMode : "default";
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
          rowKey: "session:" + String(session.id),
          parent: home,
          createdAt: numericStampOf(session.createdAt),
          matches: needle === "" || String(presentation.title).toLowerCase().includes(needle) || sidebarMetadataFieldOf(session, needle) !== "",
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
            rowKey: "node:" + id,
            parent: String(node.parent ?? ""),
            pinned: base.pinned === true,
            createdAt: numericStampOf(node.createdAt),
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
          rowKey: "node:" + id,
          parent: String(node.parent ?? ""),
          pinned: (data?.tree?.pins ?? {})[id] != null,
          createdAt: numericStampOf(node.createdAt) ?? numericStampOf(workspaceById.get(node.workspaceId)?.createdAt),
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
      // Search deliberately keeps the stable default order: a partial view must not invite the
      // user to rearrange rows that are currently out of sight. The flat list has no tree order.
      if (sortMode !== "default" && needle === "") {
        const compareTitle = (a, b) => String(a.row.title ?? "").localeCompare(String(b.row.title ?? ""), undefined, { numeric: true, sensitivity: "base" });
        const compareCreated = (a, b) => {
          if (a.createdAt == null && b.createdAt == null) return 0;
          if (a.createdAt == null) return 1;
          if (b.createdAt == null) return -1;
          return b.createdAt - a.createdAt;
        };
        const sortGroup = (group, parent) => {
          if (sortMode === "custom") {
            const saved = Array.isArray(data?.tree?.rowOrder?.[parent]) ? data.tree.rowOrder[parent] : [];
            const byKey = new Map(group.map((item) => [item.rowKey, item]));
            const savedKeys = new Set(saved.filter((key) => byKey.has(key)));
            // Newcomers join the front of their own pin group. An explicit arrangement is never
            // rewritten by an automatic mode, and hidden/filtered rows keep their saved slots.
            return [...group.filter((item) => !savedKeys.has(item.rowKey)), ...saved.filter((key) => byKey.has(key)).map((key) => byKey.get(key))];
          }
          return [...group].sort(sortMode === "name" ? compareTitle : compareCreated);
        };
        const renderSorted = (parent, depth) => {
          const rawKids = Array.isArray(children[parent]) ? children[parent] : [];
          const kids = parent === FIXED.root ? [...rawKids].sort((a, b) => specialRankOf(a) - specialRankOf(b)) : rawKids;
          const valid = kids.filter((id) => {
            const node = nodes[id];
            return node && node.kind !== "all" && node.kind !== "trash" && subtreeMatches(id);
          });
          // Fixed rows stay fixed in front and in their own order. Their children remain sortable.
          const fixed = valid.filter((id) => nodes[id].fixed === true);
          for (const id of fixed) {
            out.push(sidebarRowOf(id, depth));
            if (openIds.has(id)) renderSorted(id, depth + 1);
          }
          const candidates = [
            ...valid.filter((id) => nodes[id].fixed !== true).map((id) => {
              const row = sidebarRowOf(id, depth);
              return { row, rowKey: row.rowKey, pinned: row.pinned === true, createdAt: row.createdAt, id };
            }),
            // The root lists directories only; unfiled sessions live in the fixed ungrouped bucket.
            ...(parent && parent !== FIXED.root ? byHome.get(parent) ?? [] : []).filter((row) => row.matches !== false).map((row) => {
              const mixed = { ...row, depth: 0 };
              return { row: mixed, rowKey: row.rowKey, pinned: row.pinned === true, createdAt: row.createdAt, id: null };
            }),
          ];
          const ordered = [
            ...sortGroup(candidates.filter((item) => item.pinned), parent),
            ...sortGroup(candidates.filter((item) => !item.pinned), parent),
          ];
          for (const item of ordered) {
            out.push(item.row);
            if (item.id && openIds.has(item.id)) renderSorted(item.id, depth + 1);
          }
        };
        renderSorted(FIXED.root, 0);
      } else {
        walk(FIXED.root, 0);
      }
      return out;
    }
