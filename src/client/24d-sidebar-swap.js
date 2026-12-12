    // ── 侧边栏 ─────────────────────────────────────────────────────────────
    // issue #2: the panel is three clicks away from the conversation (open it,
    // find the row, click). The sidebar is one, and it is already on screen —
    // so this fragment draws the plugin's tree *in DSH's own left rail* and
    // leaves the native list one button away.
    //
    // The swap is a slot shadow, not a fork: DSH's `sidebar.workspaces` hole is
    // a single-occupant slot, and the entry with the lowest `priority` renders
    // instead of the shipped one. Nothing in the host is patched, so 原生 is
    // always exactly the list DSH would have drawn, and the switch costs one
    // register/unregister.
    //
    // Two rules this fragment obeys, both learned from the panel:
    //  1. The tree arrives computed (`/bootstrap` → `tree.nodes/children` plus
    //     each session's `home`), so this file owns no placement rule.
    //  2. Expansion is local state: a collapsed branch is a view preference,
    //     not a document, and the sidebar must not write to the sidecar to
    //     fold a folder.
    const SE_SIDEBAR_MODES = ["native", "tree"];
    const seSidebarModeOf = (mode) => (SE_SIDEBAR_MODES.includes(mode) ? mode : "native");

    // The 视图 menu's two choices (see domain/settings.js SIDEBAR_LAYOUTS and
    // SIDEBAR_ARCHIVE_FILTERS). Repeated as bare lists because this file draws
    // before any settings page is opened: an unknown value falls back to the
    // shipped default rather than blanking the tree.
    const SE_SIDEBAR_LAYOUTS = ["tree", "list"];
    const SE_SIDEBAR_ARCHIVE = ["hide", "all", "only"];

    /**
     * Whose browser the sidebar draws.
     *
     * Read from `/settings` on first paint (the footer mounts before any
     * settings page), written back by the footer button and the settings page.
     */
    const sidebarMode = {
      mode: "native",
      // 树状侧边栏入口 — whether the switch button is drawn in the host's 工作区
      // header. Independent of the mode: the button is the one-click way in, and
      // someone who has made their choice may not want it in the host's chrome.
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
        // A host that cannot answer leaves the default (原生) standing: the
        // sidebar is host chrome, and guessing "tree" would replace a list the
        // user never asked us to replace.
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

    /**
     * Put the host's search box away when the native browser comes back.
     *
     * The host's workspace browser keeps its "search was requested" counter in a
     * store that outlives the component, and a fresh mount replays the last
     * request — so swapping back to native lands with the search box already
     * open, on every mount after the user has searched once. The counter is not
     * exposed, so the replay is undone where it is visible: the expanded input
     * answers Escape by clearing and collapsing itself.
     *
     * Only an empty box is collapsed: a query means the user is mid-search, and
     * that is theirs to keep. The mount happens a frame or two after the store
     * flips, hence the few spaced attempts.
     */
    function collapseReplayedSearch() {
      if (typeof document === "undefined" || !document.querySelector) return;
      let done = false;
      const collapse = () => {
        if (done) return true;
        const input = document.querySelector("[data-sidebar-workspace-header] input");
        if (!input) return false;
        const rect = typeof input.getBoundingClientRect === "function" ? input.getBoundingClientRect() : null;
        // Expanded means the field is really on screen: the host keeps the
        // element mounted in the collapsed state too, hidden by width.
        const visible = input.tabIndex === 0 || (rect && rect.width > 24);
        if (!visible || input.value !== "") return false;
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        if (typeof input.blur === "function") input.blur();
        done = true;
        return true;
      };
      // Watch the commit instead of waiting for the next frame: React writes the
      // expanded header before paint, and this callback runs before that paint.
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

    /**
     * The status dot one Session row draws, or `""` for a quiet row.
     *
     * The order is the host's own: a pending interaction outranks live work,
     * live work outranks the unread reminder, and a quiet Session draws
     * nothing — a dot on every row would be a second colour with no meaning.
     *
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

    /**
     * The compact relative time the host's own rows print ("刚刚", "5分钟").
     *
     * The words are this plugin's own, not the host's `time.*`: those keys are
     * younger than the host we support, so a slot asking for them draws the key
     * itself ("time.minutes") on an older build. A dictionary of our own says
     * the same thing in every host we run in.
     *
     * @param {number} at
     * @param {number} now
     * @returns {string}
     */
    function timeLabelOf(at, now) {
      if (!Number.isFinite(at) || at <= 0) return "";
      const minutes = Math.max(0, Math.floor((now - at) / 60000));
      if (minutes < 1) return T("刚刚");
      if (minutes < 60) return T("{0}分钟", { 0: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return T("{0}小时", { 0: hours });
      const days = Math.floor(hours / 24);
      if (days < 30) return T("{0}天", { 0: days });
      return T("{0}个月", { 0: Math.floor(days / 30) });
    }

    /**
     * The host menu target one row describes, or `null` for a row no host menu
     * knows (a folder this plugin made is not a Workspace on disk).
     *
     * The same object feeds the row's right-click binding and its three-dot
     * button, so a row never offers two menus that disagree.
     *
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
      return null;
    }

    // ── 拖动与搜索 ─────────────────────────────────────────────────────────
    // A sidebar that cannot file things is a table of contents; filing is what
    // makes it navigation. Drops go through the panel's own routes —
    // `/sessions/placement` for a virtual re-home, `/nodes/:id/move` for a real
    // folder move — so this file still owns no placement rule.
    const SIDEBAR_DRAG_TYPE = "application/x-dsh-session-ids";
    // The payload of the drag in flight, kept where a drop can still see it: a
    // native drop may carry no data at all, and the pointer gesture below has no
    // `dataTransfer` to read from in the first place.
    let sidebarDrag = null;
    // A press that turned into a drag must not also read as a click: the click
    // arrives on the row the drag started from, right after `pointerup`.
    let lastDragAt = 0;
    const CLICK_AFTER_DRAG_MS = 400;

    /**
     * What one row carries when it is dragged.
     *
     * A container is a *node*, not a session. Publishing a folder or a workspace
     * id under `sessions` made every container drag answer as a session drag,
     * and the drop then discarded it as "a session that is also a node" — which
     * is why dragging a folder anywhere did nothing at all.
     */
    function dragPayloadFor(row) {
      if (row && row.type === "session") return { sessions: [String(row.id)], nodes: [] };
      return { sessions: [], nodes: [String(row.id)] };
    }

    /**
     * Normalise whatever a drop carries.
     *
     * The panel publishes a bare array of ids on the same MIME type, this file
     * publishes `{ sessions, nodes }`, and a synthetic event may carry nothing
     * at all — the module copy is then the only witness.
     */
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

    // 未分组 / 待办 / 收藏 exist in every install: they are where a Session with no
    // Workspace lives, and where references are kept. They rank above the
    // Workspaces instead of after them — the order the panel's own rail already
    // uses. Everything else keeps the order the host delivered, because
    // Array#sort is stable and a manual 置顶 / order must not be re-shuffled.
    const SIDEBAR_SPECIAL_ORDER = [FIXED.ungrouped, FIXED.todos, FIXED.favorites];
    const specialRankOf = (id) => {
      const at = SIDEBAR_SPECIAL_ORDER.indexOf(id);
      return at < 0 ? SIDEBAR_SPECIAL_ORDER.length : at;
    };

    // One glyph per node kind: a Workspace is a real directory DSH knows about,
    // the three reference containers wear the host's own icons for them, and
    // everything else is a plain folder. Shapes, not labels — an icon never
    // needs translating.
    const NODE_GLYPHS = { workspace: "monitor", ungrouped: "chat", todos: "todo", favorites: "star" };
    const glyphOf = (kind) => NODE_GLYPHS[kind] ?? "folder";

    /**
     * One row of the sidebar tree.
     *
     * Containers carry a chevron and a count, sessions carry the host's own
     * activity: the row that is open in the conversation is the row that looks
     * open, which is the one thing a sidebar must get right.
     *
     * Both kinds drag (a session to file it, a folder to move it), and only
     * containers accept: a session is not somewhere to put things.
     */
    function SidebarRow(props) {
      const {
        row, depth, open, onToggle, onOpen, activeId,
        onDragStart, onDragOver, onDragLeave, onDrop, dropReady, dropGuide, dragSource,
        inPath, trigger, menuButton, onNewSession, onPin, onArchive, onReveal, flashed,
      } = props;
      // The indent is a custom property so the host's own row padding can keep
      // driving the leading edge: a literal padding-left would double up with
      // `--dsh-sidebar-row-padding` and drift from the host's rows at depth 0.
      const indent = { "--se-depth": String(depth) };
      // The row carries no `draggable`: inside the host's sidebar the browser's
      // own drag never reliably starts, because the press already belongs to the
      // host's row handlers and a cancelled mousedown takes the native drag with
      // it. The tree owns the gesture as a pointer drag instead; native drops are
      // still accepted, since those come from the panel. `data-se-rowid` is what
      // lets a pointer position be resolved back to the row underneath it.
      const press = {
        "data-se-rowid": row.id,
        onPointerDown: (event) => onDragStart(event, row),
      };
      // The two states a drag puts a row in: the box it would land in, and the
      // row that is currently in the air.
      const mark = (dropReady ? " is-drop" : "") + (dragSource ? " is-drag-source" : "");
      // One shared opener id per row is what lets the host mark the row while
      // its menu is up; a fresh string per row is enough because the menu only
      // ever belongs to the row that opened it.
      const menu = typeof trigger === "function" ? trigger(row) : null;
      if (row.type === "session") {
        const isActive = row.id === activeId;
        return h("div", {
          className: "se-sbtree-row se-sbtree-session"
            + (isActive ? " is-active" : "")
            + (row.archived ? " is-archived" : "")
            + mark,
          style: indent,
          title: row.title,
          role: "treeitem",
          tabIndex: 0,
          "aria-selected": isActive ? "true" : undefined,
          "aria-current": isActive ? "true" : undefined,
          ...press,
          ...(menu ?? null),
          onClick: () => onOpen(row.id),
        },
        // The dot keeps the host's 16px leading slot whether or not the
        // Session has something to say, so titles line up with the host's rows.
        h("span", {
          className: "se-sbtree-dot" + (row.dot ? " is-" + row.dot : ""),
          "aria-hidden": "true",
        }),
        h("span", { className: "se-sbtree-name" }, row.title),
        // The time is the host's resting trailing cell: it yields to the
        // actions on hover, exactly as the host's own row does.
        row.time ? h("span", { className: "se-sbtree-time" }, row.time) : null,
        // 已置顶 is a state, not a verb: the mark borrows the time's cell and
        // yields it back to the buttons on hover, so a pinned row says so at
        // rest without claiming a second trailing slot.
        row.pinned
          ? h("span", { className: "se-sbtree-pinned", title: T("已置顶"), "aria-hidden": "true" },
            h(Icon, { name: "pin", size: 11 }))
          : null,
        // 置顶会话 and 归档 are the host's own row verbs; a sidebar without
        // them sends the user back to DSH's rail for the two most ordinary
        // things to do with a conversation. The strip swallows the press so
        // it never also opens the Session.
        //
        // The order is the host's own: the dots first, then 归档, then 置顶.
        // Reading right to left, the verb nearest the pointer's resting place is
        // the one that changes the row least, and 置顶 - the reversible, purely
        // ordinal one - sits outermost.
        h("span", { className: "se-sbtree-actions", onClick: (event) => { event?.stopPropagation?.(); } },
          menuButton ?? null,
          h("button", {
            type: "button",
            className: "se-sbtree-act" + (row.archived ? " is-on" : ""),
            title: row.archived ? T("取消归档") : T("归档"),
            "aria-label": row.archived ? T("取消归档") : T("归档"),
            "aria-pressed": row.archived ? "true" : "false",
            onClick: () => onArchive(row),
          }, h(Icon, { name: "archive", size: 14 })),
          h("button", {
            type: "button",
            className: "se-sbtree-act" + (row.pinned ? " is-on" : ""),
            title: row.pinned ? T("取消置顶") : T("置顶"),
            "aria-label": row.pinned ? T("取消置顶") : T("置顶"),
            "aria-pressed": row.pinned ? "true" : "false",
            onClick: () => onPin(row),
          }, h(Icon, { name: "pin", size: 14 }))));
      }
      // A shortcut never unfolds: `tree.js` mirrors the target's count onto the
      // reference (`counts[id] = counts[target]`), so `count > 0` is what drew a
      // chevron on a row that has no branch of its own — pressing it opened
      // nothing, because a reference holds no children.
      const expandable = !row.shortcut && (row.count > 0 || row.hasChildren);
      return h("div", {
        className: "se-sbtree-row se-sbtree-node"
          + (row.kind === "workspace" ? " is-workspace" : "")
          + (row.shortcut ? " is-shortcut" : "")
          + (flashed ? " is-flash" : "")
          + (inPath ? " is-in-path" : "")
          + (dropGuide ? " is-drop-guide" : "")
          + mark,
        style: indent,
        title: row.title,
        role: "treeitem",
        tabIndex: 0,
        "aria-expanded": expandable ? open : undefined,
        ...press,
        ...(menu ?? null),
        onDragOver: (event) => onDragOver(event, row),
        onDragLeave: () => onDragLeave(row),
        onDrop: (event) => onDrop(event, row),
        // A reference is not a place, and it has no branch to unfold: a
        // session shortcut opens that session, a folder or Workspace shortcut
        // jumps to the real row — ancestors unfold, the row scrolls into view
        // and flashes. Toggling the shortcut itself only opened an empty branch.
        onClick: () => {
          if (!row.shortcut) return onToggle(row.id);
          if (row.shortcutKind === "session") return onOpen(row.targetId);
          return onReveal(row.targetId);
        },
      },
      expandable
        ? h(Icon, { name: open ? "chevdown" : "chevright", size: 12 })
        : h("span", { className: "se-sbtree-chev-gap" }),
      // The glyph sits in its own span so a Workspace can wear the accent and a
      // folder can stay the quiet secondary label: that difference is the only
      // thing telling the two kinds apart on a 15px icon.
      h("span", { className: "se-sbtree-glyph" },
        // A shortcut wears its target's glyph, not a folder's: the row should
        // still read as "a conversation" or "a Workspace" at 15px.
        h(Icon, { name: row.glyph ?? glyphOf(row.kind), size: 15 })),
      h("span", { className: "se-sbtree-name" }, row.title),
      // The one word that says "this row is a pointer": without it a shortcut
      // and the thing it points at are two identical lines.
      row.shortcut ? h("span", { className: "se-sbtree-tag" }, T("快捷方式")) : null,
      row.count > 0 ? h("span", { className: "se-sbtree-count" }, String(row.count)) : null,
      // The host's Workspace row carries 更多 and 新建会话 in the same trailing
      // strip; both act without also toggling the branch, which is why the
      // strip stops the click on its way out.
      h("span", { className: "se-sbtree-actions", onClick: (event) => { event?.stopPropagation?.(); } },
        menuButton,
        row.draftable && typeof onNewSession === "function"
          ? h("button", {
            type: "button",
            className: "se-sbtree-act",
            title: T("新建会话"),
            "aria-label": T("新建会话"),
            onClick: (event) => {
              event?.stopPropagation?.();
              onNewSession(row);
            },
          }, h(Icon, { name: "chatplus", size: 14 }))
          : null));
    }

    /**
     * The tree itself, rendered where DSH's workspace browser used to be.
     *
     * `props.t` is the host's translator, but every string here is a key in
     * this plugin's dictionary, so `T()` is the one that can resolve it.
     */
    function SidebarTree(props) {
      const [boot, setBoot] = useState({ data: null, error: "", busy: false });
      const [openIds, setOpenIds] = useState(() => new Set([FIXED.root]));
      const [activeId, setActiveId] = useState("");
      const [query, setQuery] = useState("");
      const [dropId, setDropId] = useState("");
      // Non-null while a row is being carried: every container that would take
      // this drag then wears its dashed guide box.
      const [drag, setDrag] = useState(null);
      // The rows a pointer position resolves against, and the chip that follows
      // the pointer. Both are refs: a pointer move must not re-render the tree.
      const rowsRef = useRef(new Map());
      const ghostRef = useRef(null);
      // The scrolling box the rows live in: revealing a shortcut's target has to
      // bring a row that may still be folded away into view.
      const rowsBoxRef = useRef(null);
      const [hint, setHint] = useState("");
      // The row a reveal just uncovered, flashed for a moment so "jumped there"
      // and "nothing happened" do not look the same.
      const [flashId, setFlashId] = useState("");
      // The search is a control in the header, not a box above the tree: the
      // host's own header is one 36px row, and a second full-width box under it
      // reads as a form bolted onto the rail.
      const [searchOpen, setSearchOpen] = useState(false);
      // 视图 — 按会话树 / 单列表 and the three archive states, the two questions
      // the host's own browser header asks. Persisted beside the sidebar mode
      // (domain/settings.js), so the choice survives a restart.
      const [layout, setLayout] = useState("tree");
      const [archive, setArchive] = useState("hide");
      const [viewMenu, setViewMenu] = useState(false);
      // Relative times age while the page is open; one tick a minute is enough
      // for "5分钟" to stay honest without re-rendering the tree per second.
      const [now, setNow] = useState(() => Date.now());
      const dialogs = useDialogs();
      // DSH's client status is the same answer its own rows draw: running,
      // the pending interaction that outranks it, and the unread reminder.
      // Reading the service keeps the sidebar's dots in step with the panel's.
      const dshStatuses = useDshSessionStatus();
      // The host hands every slot the context-menu bindings; a host without the
      // menu plugin simply has no `useContextMenu` and the rows open nothing.
      // Called once per render because the bindings are a hook, and the prop is
      // fixed for this registration's lifetime.
      const menuHook = props?.useContextMenu;
      const menuBindings = typeof menuHook === "function" ? menuHook() : null;

      // Read once on mount: the row filter has to be right on the first paint,
      // not after the menu is opened.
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
            // A host that cannot answer keeps the shipped pair: 按会话树 and
            // 隐藏已归档, the same defaults the host's own header starts with.
          }
        })();
        return () => {
          alive = false;
        };
      }, []);

      const saveView = (patch) => {
        if (patch.layout) setLayout(patch.layout);
        if (patch.archive) setArchive(patch.archive);
        const next = { layout, archive, ...patch };
        // All three fields go together: the store replaces the group, and a
        // patch carrying one would reset the other two to their defaults.
        void apiSend("PUT", "/settings", { shell: { sidebar: { mode: sidebarMode.snapshot(), entry: sidebarMode.entry, ...next } } })
          .catch((error) => setHint(String(error?.message ?? error)));
      };

      // A menu left open while the tree is used reads as part of the tree, so
      // the next press anywhere else closes it, and so does Esc.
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

      // DSH is never still: a conversation appears in its own sidebar, the model
      // writes a title a moment later, a turn starts and then ends, and the other
      // window deletes a row. The panel already follows that stream; a tree that
      // did not read it was only right after the 刷新 button — the rows here and
      // the rows above disagreed until someone pressed it.
      const liveReload = useRef({ timer: 0, refresh: false });
      const reloadFromLive = useCallback(
        (refresh = true) => {
          const pending = liveReload.current;
          // Sticky in one direction: if any event inside the window asked for the
          // walk, the single reload that answers them all takes it.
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
          // A badge flip names the live set and nothing else: the dots are
          // re-stamped from this payload instead of spending a reload on rows the
          // event did not touch.
          if (Array.isArray(payload.running)) {
            const running = new Set(payload.running.map(String));
            setBoot((previous) => (previous?.data ? { ...previous, data: withRunning(previous.data, running) } : previous));
          }
          const answer = liveAnswer(payload);
          if (answer.reload) reloadFromLive(answer.refresh);
        });
        // A window that was hidden while DSH changed has to be right the moment
        // it is looked at again, not when the next event happens to arrive.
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

      // Which row is open in DSH is the host's fact, not ours: the panel polls
      // the same reference for its highlight, and the sidebar has no event to
      // subscribe to (the reference object is replaced, not mutated).
      useEffect(() => {
        const read = () => {
          const uiWorkspace = serviceOf("uiWorkspace");
          setActiveId(uiWorkspace?.mainReference?.sessionId ?? "");
        };
        read();
        // A quarter second is the difference between "the row follows the
        // conversation" and "the row lags behind the click"; the read itself is
        // one property on a service, so the cost is a timer wake, not a scan.
        const timer = setInterval(read, 250);
        return () => clearInterval(timer);
      }, []);

      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
      }, []);

      const nodes = boot.data?.tree?.nodes ?? {};
      const children = boot.data?.tree?.children ?? {};
      const rows = useMemo(() => {
        // `withDshStatus` is the panel's projection of the host's status map, so
        // the sidebar's dot and the panel's badge come from one answer instead
        // of two guesses at the same fact.
        const sessions = withDshStatus(Array.isArray(boot.data?.sessions) ? boot.data.sessions : [], dshStatuses);
        // A shortcut to a session has no tree node to ask for its label, so the
        // lookup it needs is built once, here, and handed to the panel's own
        // resolver below (src/client/08-presentation-and-status.js).
        const sessionById = new Map(sessions.map((session) => [session.id, session]));
        const sessionOf = (sid) => sessionById.get(sid) ?? null;
        const tree = { nodes, children };
        const needle = query.trim().toLowerCase();
        const byHome = new Map();
        for (const session of sessions) {
          if (session?.blank === true || session?.isSubagent === true) continue;
          // 视图 的归档筛选 — the host's own three states, applied where the rows
          // are built so both layouts and the container counts agree.
          if (archive === "hide" && session?.archived === true) continue;
          if (archive === "only" && session?.archived !== true) continue;
          const home = session.home ?? "";
          if (!byHome.has(home)) byHome.set(home, []);
          const title = session.displayTitle ?? session.title ?? session.id;
          const at = session.activityAt ?? session.lastPromptAt ?? session.createdAt ?? 0;
          byHome.get(home).push({
            type: "session",
            id: session.id,
            title,
            dot: dotOf(session),
            at,
            time: timeLabelOf(at, now),
            // The two host flags the row's own buttons toggle. DSH keeps both
            // on the session (src/domain/sessions.js:183-184, from the
            // registry's pinnedSessionIds / archivedSessionIds), so the row
            // reads them instead of keeping a copy that could drift.
            pinned: session.pinned === true,
            archived: session.archived === true,
            matches: needle === "" || String(title).toLowerCase().includes(needle),
          });
        }
        // 置顶会话 sorts first inside its own container, exactly as the host's
        // own list ranks: a pin is an order, not a move, so no row changes
        // parent and only the sequence inside one branch is affected.
        for (const list of byHome.values()) {
          list.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || (b.at ?? 0) - (a.at ?? 0));
        }
        // Counts are recounted from the rows that survived the filter: the tree
        // the host computed counts every archived session too, and a folder that
        // says 4 while drawing two rows is a lie the user can see.
        const visibleCounts = new Map();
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
        const countOf = (id) => {
          const node = nodes[id];
          if (node?.kind === "shortcut") {
            // A reference mirrors its target's count (src/domain/tree.js); a
            // Workspace target wears the host's own "w-" prefix.
            const target = String(node.targetId ?? "");
            const resolved = nodes[target] ? target : nodes["w-" + target] ? "w-" + target : "";
            return resolved ? visibleCounts.get(resolved) ?? 0 : 0;
          }
          return visibleCounts.get(id) ?? 0;
        };
        // 单列表 — every session in one flat ranked list, the second of the
        // header's two grouping modes. No containers, so nothing is indented.
        if (layout === "list") {
          const flat = [];
          for (const list of byHome.values()) {
            for (const row of list) {
              if (needle !== "" && !row.matches) continue;
              flat.push({ ...row, depth: 0 });
            }
          }
          flat.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || (b.at ?? 0) - (a.at ?? 0));
          return flat;
        }
        const nameOf = (id) => String(nodes[id]?.name ?? id).toLowerCase();
        const ownedMatches = (id) => (byHome.get(id) ?? []).some((session) => session.matches);
        // A branch stays while anything under it matches: filtering the top
        // level alone would hide a session whose folder never matched.
        const subtreeMatches = (id) => {
          if (needle === "" || ownedMatches(id)) return true;
          const kids = Array.isArray(children[id]) ? children[id] : [];
          return kids.some((kid) => nodes[kid] && (nameOf(kid).includes(needle) || subtreeMatches(kid)));
        };
        const out = [];
        const walk = (nodeId, depth) => {
          const kids = Array.isArray(children[nodeId]) ? children[nodeId] : [];
          // Only the top level is ranked: inside a container the order the user
          // arranged is the order to draw.
          const ids = depth === 0 ? [...kids].sort((a, b) => specialRankOf(a) - specialRankOf(b)) : kids;
          for (const id of ids) {
            const node = nodes[id];
            // 所有会话 / 回收站 are panel pages, not sidebar branches: the
            // sidebar is navigation, and a branch that lists every session in
            // the account is the opposite of navigation.
            if (!node || node.kind === "all" || node.kind === "trash") continue;
            if (!subtreeMatches(id)) continue;
            const nested = Array.isArray(children[id]) ? children[id] : [];
            const owned = byHome.get(id) ?? [];
            out.push({
              type: "node",
              id,
              // A shortcut stores no name of its own (src/domain/shortcuts.js):
              // it draws the *target's* label, resolved by the same function the
              // tree pane uses, so a reference reads the same on both surfaces.
              // Falling back to `node.name ?? id` is what put the raw `s-…` id
              // on the rail for every shortcut.
              title: nodeLabel(node, tree, sessionOf),
              glyph: iconOfNode(node, tree),
              shortcut: node.kind === "shortcut",
              shortcutKind: node.shortcutKind ?? "",
              targetId: node.targetId ?? "",
              kind: node.kind ?? "folder",
              count: countOf(id),
              hasChildren: nested.length > 0,
              accepts: node.accepts ?? {},
              fixed: node.fixed === true,
              // A Workspace node is the only row the host's workspace menu can
              // describe: the menu wants the registry id and the directory.
              workspaceId: node.workspaceId ?? "",
              // 新建会话 is offered wherever the answer is unambiguous — a
              // Workspace, or a folder that sits inside one (homeWorkspaceId is
              // the tree's own derivation, see src/domain/tree-rules.js).
              draftable: Boolean(node.homeWorkspaceId),
              path: node.path ?? "",
              depth,
            });
            if (needle !== "" || openIds.has(id)) {
              walk(id, depth + 1);
              for (const session of owned) {
                if (needle !== "" && !session.matches) continue;
                // 会话行顶格: a session is its container's content, not another
                // level of the tree, and the host's own rows keep that leading
                // edge clear. Depth 0 draws it flush with the header.
                out.push({ ...session, depth: 0 });
              }
            }
          }
        };
        walk(FIXED.root, 0);
        return out;
      }, [boot.data, openIds, query, nodes, children, layout, archive, dshStatuses, now]);

      // A drag resolves the row under the pointer from the DOM, so the latest
      // rows are read off a ref rather than recomputed per pointer move.
      useEffect(() => {
        rowsRef.current = new Map(rows.map((row) => [row.id, row]));
      }, [rows]);

      // Which containers sit on the open Session's path. The row that is open
      // says so with a fill; the folders holding it say so with a quieter mark,
      // because "where am I" is the question a sidebar answers first.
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

      // The host's own right-click menu, bound to the row it belongs to. A
      // Session target is the one every host menu already knows; a Workspace
      // node carries the registry id the workspace menu needs.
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

      // The three-dot button is the host's own factory, so the menu it opens is
      // the same menu the host's rows open — same entries, same actions.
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

      // 新建会话 goes to the host through its own service, not through a slot
      // prop: no host slot hands `startSession` down (the panel injects it
      // itself), so asking props for it meant this button could only ever say
      // "this version does not support it".
      //
      // The workspace is `homeWorkspaceId`, derived by the tree: a folder never
      // stores the workspace it sits in, so reading `node.workspaceId` sent every
      // draft made inside a folder to DSH's default workspace. A folder is also
      // not a place DSH knows about, so the draft is armed on the host first and
      // the host files it into the folder the moment DSH's log appears.
      const startSession = async (row) => {
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.startSession !== "function") {
          setHint(T("当前 DSH 版本没有开放新建会话接口"));
          return;
        }
        const node = nodes[row.id] ?? null;
        const workspaceId = node?.homeWorkspaceId ?? row.workspaceId ?? "";
        if (!workspaceId) {
          setHint(T("新建会话只能在某个工作区里"));
          return;
        }
        if (node && node.kind === "folder" && node.fixed !== true) {
          try {
            await apiSend("POST", "/sessions/placement/pending", { parent: node.id }, { ifMatch: false });
          } catch {
            // A draft that opens at the workspace root is what happened before
            // this hop existed, and it must never stop the draft.
          }
        }
        try {
          uiWorkspace.startSession(workspaceId);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      // 新建文件夹: the name comes from the plugin's dialog because
      // `window.prompt` is disabled in Electron and answers null.
      const newFolder = async () => {
        const name = await dialogs.ask({
          title: T("新建文件夹"),
          message: T("文件夹建在根目录，拖到别处即可归位。"),
          placeholder: T("新建文件夹"),
          value: T("新建文件夹"),
          confirmLabel: T("创建"),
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

      // 新建工作区 is the host's flow in the host's order: pick a directory, then
      // register it. A Workspace is a real folder on disk, which is the one thing
      // the sidebar cannot mint by itself — hence the picker and the service, not
      // a POST of our own.
      const newWorkspace = async () => {
        if (typeof props?.requestAddWorkspace === "function") {
          props.requestAddWorkspace();
          return;
        }
        const uiWorkspace = serviceOf("uiWorkspace");
        let registry = null;
        for (const name of ["workspaces", "workspaceRegistry"]) {
          const service = serviceOf(name);
          // Probed, not declared: on 0.3.0 an undeclared service is a guard whose
          // property read throws, so `typeof service.create` would escape `apply()`.
          const create = serviceProperty(name, "create");
          if (service && typeof create === "function") {
            registry = service;
            break;
          }
        }
        if (!uiWorkspace || typeof uiWorkspace.pickDirectory !== "function" || registry === null) {
          setHint(T("这版 DSH 不支持新建工作区"));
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
        // A press that became a drag is not a click: toggling here would close
        // the branch the user had just carried something out of.
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        setOpenIds((previous) => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };

      // 置顶会话 / 归档 — the two row verbs the host's own sidebar offers.
      // Both are host writes (POST /sessions/:id/pin|unpin|archive|unarchive,
      // src/routes/sessions.js:113-137), so the answer is the host's list and
      // not ours: load() re-reads /bootstrap and every flag on the row follows.
      // A pin is a ranking inside one container; an archived row stays (dimmed)
      // so the same button takes it back — the rail has no 显示已归档 switch,
      // and a verb that cannot be undone where it was used is a trap.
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
        void runSessionAction(row.id, row.pinned ? "unpin" : "pin", row.pinned ? T("取消置顶") : T("已置顶"));
      };

      const archiveSessionRow = (row) => {
        void runSessionAction(row.id, row.archived ? "unarchive" : "archive", row.archived ? T("取消归档") : T("已归档"));
      };

      const openSession = (id) => {
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") return;
        // The row highlights on the click, not on the next poll: the user's own
        // gesture is the first evidence of which row is open.
        setActiveId(id);
        try {
          uiWorkspace.openSession(id);
        } catch {
          // A session the host has already dropped answers with a throw; the
          // next scan removes its row, so there is nothing to say here.
        }
      };

      // 跳到真正的目录 —— a container shortcut points at something that already has
      // a row of its own, so the click belongs there: every ancestor unfolds, the
      // target opens, and the row scrolls into view and flashes. Opening the
      // reference instead unfolded an empty branch, which read as a dead row.
      const revealNode = (id) => {
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        const target = String(id ?? "");
        if (!target || !nodes[target]) return;
        const chain = [];
        const seen = new Set([target]);
        let cursor = nodes[target]?.parent ?? "";
        while (cursor && !seen.has(cursor)) {
          seen.add(cursor);
          chain.push(cursor);
          cursor = nodes[cursor]?.parent ?? "";
        }
        setOpenIds((previous) => {
          const next = new Set(previous);
          next.add(FIXED.root);
          for (const key of chain) next.add(key);
          next.add(target);
          return next;
        });
        setFlashId(target);
      };

      // The flash is also the scroll: the target row only reaches the DOM once
      // the ancestors above it have rendered, so both wait for this render.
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
      // ── 拖动：一个手势，两条入口 ──────────────────────────────────────────
      // The gesture is a POINTER drag, not a native one. Inside the host's
      // sidebar the browser's own dragstart is not reliable — the press already
      // belongs to the host's row handlers, and a cancelled mousedown takes the
      // native drag with it — so the tree follows the pointer itself. Native
      // drag events are still honoured: those arrive from the panel, which
      // publishes the same MIME type, and a panel-to-rail drag is the one
      // crossing whose press this tree never sees.
      const rowAtPoint = (x, y) => {
        if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
        const hit = document.elementFromPoint(x, y);
        const element = hit && typeof hit.closest === "function" ? hit.closest("[data-se-rowid]") : null;
        const id = element ? element.getAttribute("data-se-rowid") : "";
        return id ? rowsRef.current.get(id) ?? null : null;
      };

      // Only containers take a drop, and only the kind they advertise: 未分组
      // holds real sessions and real folders, a folder holds folders, 收藏 holds
      // references — and references are not something the sidebar can mint.
      // `accepts` is the host's own answer (src/domain/tree-rules.js), so the row
      // is asked, never its fixedness: 未分组 is a fixed row *and* a real
      // container, and refusing folders because a row is fixed would take that
      // away.
      // What the move would actually do — not just what the row advertises. The
      // host re-checks every move on the wire (src/domain/tree-rules.js
      // `canMove`), so a guide that lights up on a target the server is about to
      // refuse is a promise the sidebar cannot keep.
      // The rules are not re-derived here. `canDropInTree` already answers this
      // for the panel (src/client/10-breadcrumbs-and-rows.js), shared with the
      // tree pane's own highlight: fixed nodes, the target's `accepts.folder`,
      // the workspace-inside-a-workspace rule (transitive, through
      // `hasWorkspace`) and the subtree cycle. The rail asks it, so a move past
      // the rail and a move past the tree pane cannot disagree — the first
      // version kept a second copy, and that copy is what turned every drop into
      // a shortcut.
      const canMoveInto = (nodeId, parentId) => {
        const node = nodes[nodeId];
        if (!node || nodeId === parentId) return false;
        // A shortcut is a pointer, not a thing. Moving it in the rail would
        // relocate the pointer while the target stayed exactly where it was —
        // reported as "你咋把快捷方式移动走了". References are created and
        // removed from the row menu, never dragged, so they take no guide and
        // start no gesture.
        if (node.kind === "shortcut") return false;
        // Nothing to do: it already sits in the target. The host would accept
        // the request and rewrite nothing, so a guide here is pure noise.
        if ((node.parent ?? "") === parentId) return false;
        return canDropInTree(nodeId, parentId, nodes, children);
      };

      // 收藏 / 待办 are reference containers, and the host says so itself: their
      // `accepts.session` is false while `accepts.shortcut` is true
      // (src/domain/tree-rules.js:382-394, src/domain/shortcuts.js:66-71). A drop
      // there stores a shortcut, never the row, so the guide promises exactly what
      // the release does.
      // `accepts.shortcut` alone is not the signal. `canHoldShortcuts` answers true
      // for every node but 根目录 / 全部 / 回收站, so any plain folder "can hold a
      // reference" too — keying the route on it turned "move this folder in here"
      // into "add a shortcut to it" the moment the target was an ordinary folder,
      // and the node itself never moved. A reference is only the answer where
      // nothing real can live: the row has to refuse the thing itself as well.
      const takesReference = (row) =>
        row?.accepts?.shortcut === true
        && row?.accepts?.folder !== true
        && row?.accepts?.session !== true;

      const dropReadyFor = (row, carried) => {
        if (!row || row.type !== "node" || !carried) return false;
        const sessions = carried.sessions ?? [];
        const nodeIds = carried.nodes ?? [];
        if (nodeIds.length > 0) {
          // 未分组 is a fixed row that files real sessions — a directory dropped
          // there has no home, so it gets neither a guide nor a move. A fixed row
          // that takes references (收藏 / 待办) still takes a *container* as a
          // reference: that is the one thing such a row can hold.
          if (row.fixed === true) {
            // A fixed row is not automatically a dead end: 未分组 is fixed *and*
            // a structural container (the host's own holdsDirectories says so),
            // so a folder dropped there is a real move — refusing it here was
            // the rail telling the user "no" to something the server accepts.
            // 收藏 / 待办 are the other kind of fixed row: they hold a pointer,
            // never the thing.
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

      // 根目录 is a row this tree never draws — its children *are* the top level —
      // but it is still somewhere things go: the root holds directories, so a
      // folder carried out of a Workspace belongs back up there. The whole list
      // area is the target: a row under the pointer always wins, and the empty
      // space (plus the 根目录 strip drawn while a container is in the air)
      // resolves to the root. Sessions are not filed here: a Session's container
      // is its Workspace, and 未分组 is the bucket for the ones without one.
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

      // The one place a drop is carried out, whichever gesture produced it.
      // `targetId` is a container id or 根目录, which is the same request with the
      // tree's own root as the parent.
      const commitDrop = async (targetId, carried) => {
        if (!targetId || !carried) return;
        const atRoot = targetId === FIXED.root;
        const row = atRoot ? null : rowsRef.current.get(targetId);
        if (atRoot ? !dropReadyAtRoot(carried) : !dropReadyFor(row, carried)) return;
        // 收藏 / 待办 hold references, so the drop is `POST /shortcuts` and nothing
        // else: the session keeps its workspace, the folder keeps its parent, and
        // the row that appears is a pointer (docs/api.md:288,300). A shortcut to a
        // shortcut would be a pointer to a pointer, so those are skipped.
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
              // A workspace reference stores the *native* workspace id, because the
              // host rebuilds the tree id itself with the `w-` prefix when it
              // resolves a pointer (src/domain/shortcuts.js). Sending the tree id
              // makes it look for `w-w-…`, which is why the first version of this
              // drop failed with 没有可以指向的工作区：w-….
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
          // Sessions take the call the panel's own drop makes, `move: true`
          // included: a folder that lives in another workspace pulls the session
          // into that workspace first, instead of the row wearing a label while
          // the transcript stays behind (src/client/13f-hook-clipboard.js).
          let movedCount = 0;
          let problem = "";
          if (filing.length > 0) {
            const result = await apiSend("POST", "/sessions/placement", { ids: filing, parent: targetId, move: true });
            movedCount = Array.isArray(result?.moved) ? result.moved.length : 0;
            const failed = Array.isArray(result?.failed) ? result.failed : [];
            // The host's own refusal text (e.g. session-active) is already a
            // sentence meant for the user; naming it beats inventing a label.
            if (failed.length > 0) problem = String(failed[0]?.message ?? "");
          }
          // Containers move through the one sender the panel uses
          // (src/client/13g-hook-drag-and-drop.js): one request per node on the
          // host's move route, so the rail and the tree pane file a node alike.
          await sendNodeMoves(nodeIds, targetId);
          if (movedCount > 0) {
            // A real move rewrote the session header's cwd; the host's own
            // sidebar keeps showing the old workspace until it re-pulls, so ask
            // it to, exactly as 剪切/粘贴 does.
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
        // The trailing strip belongs to the row's own buttons: a press there is
        // 新建会话 or 更多, never the start of a drag.
        const origin = event.target;
        if (origin && typeof origin.closest === "function" && origin.closest(".se-sbtree-actions")) return;
        // A reference row is addressed by what it points at, so a drag on it
        // means "move that folder" to the hand and "move the pointer" to the
        // host. Neither is what the person asked for: no gesture at all.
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
          // The click that follows this pointerup belongs to the drag, not to
          // the row: it opens nothing and toggles nothing.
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
        // Read the payload before anything clears it: a native drop may carry
        // the ids only in its dataTransfer.
        const carried = sidebarDragOf(event);
        setDropId("");
        void commitDrop(row.id, carried);
      };

      // Closing the pill has to drop the filter too: a hidden control with a
      // tree still filtered to nothing reads as a broken sidebar.
      const closeSearch = () => {
        setSearchOpen(false);
        setQuery("");
      };

      // A container in the air always brings the 根目录 affordance back: the chip is
      // the reminder that the top level exists, and hiding it whenever the move
      // happens to be a no-op made it look broken. Only a *legal* move turns the
      // list guide on and lights the chip; the rest stay muted, which keeps
      // 能落才亮 without taking the target away.
      const carryingNode = Boolean(drag) && (sidebarDrag?.nodes?.length ?? 0) > 0;
      const rootReady = Boolean(drag) && dropReadyAtRoot(sidebarDrag);

      // One row of the 视图 menu: a tick in the accent colour on the answer in
      // force, blank on the others — five labels with no mark say nothing about
      // which one is on, which is the whole question this menu answers.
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

      return h("div", { className: "se-sbtree" },
        h("div", { className: "se-sbtree-head" + (searchOpen ? " is-searching" : "") },
          // The header's own label: 会话树, not 侧边栏 — it replaces the host's
          // 工作区 list, and the name should say what is inside it.
          h("span", { className: "se-sbtree-title" }, T("会话树")),
          // Search is the host's inline control: an icon that opens a pill in
          // the header row, not a full-width box that pushes the tree down.
          h("span", { className: "se-sbtree-search" + (searchOpen ? " is-open" : "") },
            h("button", {
              type: "button",
              className: "se-sbtree-btn",
              title: T("搜索侧边栏"),
              "aria-label": T("搜索侧边栏"),
              "aria-expanded": searchOpen ? "true" : "false",
              onClick: () => (searchOpen ? closeSearch() : setSearchOpen(true)),
            }, h(Icon, { name: "search", size: 16 })),
            h("input", {
              type: "search",
              className: "se-sbtree-searchinput",
              value: query,
              placeholder: T("搜索侧边栏"),
              "aria-label": T("搜索侧边栏"),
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
                title: T("清除搜索"),
                "aria-label": T("清除搜索"),
                onClick: closeSearch,
              }, h(Icon, { name: "x", size: 12 }))
              : null),
          // 新建工作区 hands off to the host: it owns the directory picker, the
          // registry, and the rule that a Workspace is a real folder on disk.
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("新建工作区"),
            "aria-label": T("新建工作区"),
            onClick: () => {
              void newWorkspace();
            },
          }, h(Icon, { name: "monitorplus", size: 16 })),
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("新建文件夹"),
            "aria-label": T("新建文件夹"),
            onClick: () => {
              void newFolder();
            },
          }, h(Icon, { name: "folderplus", size: 16 })),
          // 视图 — the host's browser header carries 分组方式 and 筛选会话, and this
          // tree replaces that header, so the same two questions are asked here.
          // It takes the refresh button's slot: live updates already keep the
          // rows current, so 刷新 was the one action nobody needed.
          h("button", {
            type: "button",
            className: "se-sbtree-btn" + (viewMenu ? " is-on" : ""),
            title: T("筛选会话"),
            "aria-label": T("筛选会话"),
            "aria-haspopup": "menu",
            "aria-expanded": viewMenu ? "true" : "false",
            "data-se-viewmenu": "1",
            onClick: () => setViewMenu((open) => !open),
          }, h(Icon, { name: "filter", size: 16 })),
          h("button", {
            type: "button",
            className: "se-sbtree-btn",
            title: T("回到原生侧边栏"),
            "aria-label": T("回到原生侧边栏"),
            onClick: () => {
              void setSidebarMode("native").catch(() => {});
            },
          }, h(Icon, { name: "list", size: 16 }))),
        viewMenu
          ? h("div", {
            className: "se-sbtree-menu",
            role: "menu",
            "aria-label": T("筛选会话"),
            onPointerDown: (event) => event.stopPropagation(),
          },
            h("div", { className: "se-sbtree-menu-title" }, T("分组方式")),
            menuItem(T("按会话树"), layout === "tree", () => saveView({ layout: "tree" })),
            menuItem(T("单列表"), layout === "list", () => saveView({ layout: "list" })),
            h("div", { className: "se-sbtree-menu-sep" }),
            h("div", { className: "se-sbtree-menu-title" }, T("筛选会话")),
            menuItem(T("隐藏已归档"), archive === "hide", () => saveView({ archive: "hide" })),
            menuItem(T("显示全部"), archive === "all", () => saveView({ archive: "all" })),
            menuItem(T("显示已归档"), archive === "only", () => saveView({ archive: "only" })))
          : null,
        boot.error
          ? h("div", { className: "se-sbtree-empty" }, boot.error)
          : rows.length === 0
            ? h("div", { className: "se-sbtree-empty" }, boot.busy ? T("正在读取…") : query.trim() ? T("没有匹配项") : T("还没有工作区"))
            : h("div", {
              ref: rowsBoxRef,
              className: "se-sbtree-rows"
                + (rootReady ? " is-root-guide" : "")
                + (dropId === FIXED.root ? " is-root-drop" : ""),
              role: "tree",
              "data-se-rootzone": "1",
            },
              rows.map((row) =>
                h(SidebarRow, {
                  key: row.type + ":" + row.id,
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
                }),
              )),
        // The root is a target, not a row: it appears while a container is
        // being carried and disappears with the gesture. It hangs below the
        // scrolling list on purpose — inside it, a long tree pushed the only
        // "move it back up" target below the fold, where it could neither be
        // seen nor hit, which reads as "移动到根目录不高亮".
        carryingNode
          ? h("div", {
            className: "se-sbtree-rootzone"
              + (dropId === FIXED.root ? " is-hot" : "")
              + (rootReady ? "" : " is-muted"),
            "data-se-rootzone": "1",
          },
            h(Icon, { name: "folder", size: 13 }),
            h("span", null, T("根目录")))
          : null,
        hint ? h("div", { className: "se-sbtree-hint" }, hint) : null);
    }

    /**
     * 切换侧边栏 — one button, drawn in the 工作区 header next to 搜索 / 视图 / 新建.
     *
     * The header belongs to the host's workspace browser, so the button is
     * portalled into it (see HeaderMount) rather than registered: the slot the
     * header lives in is the one the tree replaces. In tree mode there is no
     * such header, and the tree's own head carries the way back instead.
     */
    function SidebarHeaderButton() {
      const mode = useSyncExternalStore(sidebarMode.subscribe, sidebarMode.snapshot, sidebarMode.snapshot);
      const entry = useSyncExternalStore(sidebarMode.subscribe, sidebarMode.entrySnapshot, sidebarMode.entrySnapshot);
      const tree = mode === "tree";
      // 树状侧边栏入口 关: the host's header keeps its own buttons and nothing of
      // ours. The mode still applies — the tree header carries the way back.
      if (!entry) return null;
      const label = tree ? T("回到原生侧边栏") : T("切换侧边栏");
      return h("button", {
        type: "button",
        className: "se-hdr-toggle",
        title: label,
        "aria-label": label,
        "aria-pressed": tree,
        // The header is the host's, and its own handlers treat a press as "open
        // the search". This button means one thing, so the press stops here.
        onMouseDown: (event) => event.stopPropagation(),
        onClick: (event) => {
          event.stopPropagation();
          void setSidebarMode(tree ? "native" : "tree").catch(() => {});
        },
      }, h(Icon, { name: "list", size: 16 }));
    }

    /**
     * The seat the header button renders into.
     *
     * The host marks its header with `data-sidebar-workspace-header`; the button
     * goes in as the header's last child, beside the host's own action row —
     * never inside it, because the row's siblings carry their own click handlers
     * (the search slot expands on click, and a button parked inside it would pop
     * the search box every time it is pressed).
     *
     * React owns that header, so the seat is watched for rather than assumed:
     * a re-render that drops the foreign child puts it back, and a header that
     * arrives late is picked up by the same observer.
     */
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

    /**
     * Keep the slot registration in step with the setting.
     *
     * A thrown register leaves the sidebar exactly as it was (native), because
     * the failure mode of a shadowed slot is "no sidebar at all" — the host
     * renders the winner, and an entry that throws is not one.
     */
    function installSidebarSwap(ctx) {
      ctx.effect?.(() => {
        let dispose = null;
        // Read before drawing: a boot with 树状 already saved has to come up in
        // the tree, not in DSH's list. The store starts 原生 so nothing is
        // shadowed on a host that cannot answer, and the swap lands a tick later.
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
          // Every arrival at the native list is a fresh mount of the host's
          // browser, and a fresh mount replays its last search request.
          if (mode === "native") collapseReplayedSearch();
          apply(mode);
        });
        return () => {
          unsubscribe();
          if (dispose) dispose();
          dispose = null;
        };
      }, "session-navigator: sidebar swap");
    }
