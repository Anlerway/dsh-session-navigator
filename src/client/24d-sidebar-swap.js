
    // The root card is fixed outside the rail so scrolling rows never move it. Its vertical
    // anchor is the rail's own midpoint (not the viewport or the list top), clamped only when
    // the rail runs past a viewport edge. Horizontal placement still prefers the rail's right.
    function sidebarRootCardPlacement(rect, size, viewport) {
      const positive = (value, fallback) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
      const width = positive(size?.width, 224);
      const height = positive(size?.height, 78);
      const vw = positive(viewport?.width, 1024);
      const vh = positive(viewport?.height, 768);
      const margin = 8;
      const gap = 10;
      const usable = rect && [rect.left, rect.right, rect.top, rect.height].every((value) => typeof value === "number" && Number.isFinite(value));
      let left = usable ? rect.right + gap : margin;
      if (usable && left + width + margin > vw) left = Math.max(margin, rect.left - gap - width);
      left = Math.max(margin, Math.min(left, Math.max(margin, vw - width - margin)));
      // The host slot can be taller than the window and simply be clipped by it. Anchor to the
      // rail the user can actually see: its intersection with the viewport, not hidden overflow.
      const railBottom = usable && typeof rect.bottom === "number" && Number.isFinite(rect.bottom)
        ? rect.bottom
        : usable ? rect.top + rect.height : 0;
      const visibleTop = usable ? Math.max(0, Math.min(vh, rect.top)) : vh / 2;
      const visibleBottom = usable ? Math.max(0, Math.min(vh, railBottom)) : vh / 2;
      const centerY = usable ? (visibleTop + visibleBottom) / 2 : vh / 2;
      const top = Math.max(margin, Math.min(centerY - height / 2, Math.max(margin, vh - height - margin)));
      return { left: Math.round(left), top: Math.round(top) };
    }
    /** Stamp the latest known pin/archive lists onto bootstrap rows. Either list may still be
     * unknown (a build without the observable workspace service, or the answer to a first write);
     * an unknown list is left alone rather than being mistaken for an empty one. */
    function withWorkspaceSessionFlags(data, flags) {
      if (!data || !Array.isArray(data.sessions) || !flags) return data;
      let sessions = data.sessions;
      if (Array.isArray(flags.pinnedSessionIds)) sessions = sidebarSessionsWithFlags(sessions, false, flags.pinnedSessionIds);
      if (Array.isArray(flags.archivedSessionIds)) sessions = sidebarSessionsWithFlags(sessions, true, flags.archivedSessionIds);
      return sessions === data.sessions ? data : { ...data, sessions };
    }

    // The tree itself, rendered where DSH's workspace browser was. `props.t` is the host's
    // translator, but every string here is a key in this plugin's dictionary, so `T()` resolves it.
    function SidebarTree(props) {
      const [boot, setBoot] = useState({ data: null, error: "", busy: false });
      // Seeded from the live record: a remount in this page restores branches before the first paint.
      const [openIds, setOpenIds] = useState(() => sidebarExpansion.snapshot());
      const [activeId, setActiveId] = useState("");
      // Every accepted open invalidates the previous asynchronous content jump, including an
      // unmount cleanup, so an old lookup cannot scroll a newly opened conversation.
      const jumpGenerationRef = useRef(0);
      // A bootstrap response is only usable while it is still the newest request and no later
      // pin/archive answer has replaced its session flags.
      const loadGenerationRef = useRef(0);
      const sessionFlagsRevisionRef = useRef(0);
      // Latest known authoritative pin/archive lists. DSH's own More menu changes these in its
      // public workspace snapshot without calling our routes, so this is also the native path's
      // immediate update. A write answer may fill just one list while a snapshot is not ready yet.
      const workspaceFlagsRef = useRef(null);
      const sessionActionQueueRef = useRef(Promise.resolve());
      useEffect(() => () => {
        jumpGenerationRef.current += 1;
        loadGenerationRef.current += 1;
      }, []);
      const [query, setQuery] = useState("");
      // Official content hits for the current needle. A response from an older needle is discarded
      // by the effect cleanup, and the projection below ignores hits whose query is not the needle.
      const [contentSearch, setContentSearch] = useState({ query: "", status: "idle", items: [] });
      const [dropId, setDropId] = useState("");
      // The insertion edge under the pointer during a sort drag. Separate from dropId: an edge
      // means insert next to a row, never file into the container that row represents.
      const [insertion, setInsertion] = useState(null);
      // Non-null while a row is carried: every container that would take it wears its guide box.
      const [drag, setDrag] = useState(null);
      // Rows a pointer resolves against, and the chip that follows it — refs, because a pointer
      // move must not re-render the tree.
      const rowsRef = useRef(new Map());
      const ghostRef = useRef(null);
      // The root drop card lives outside the rail and is created while a container is in the air.
      const rootCardRef = useRef(null);
      // The scrolling box: revealing a shortcut's target must bring a row that may still be
      // folded away into view.
      const rowsBoxRef = useRef(null);
      // Sidebar notices (including failed writes) use the theme accent and clear after three seconds.
      const [hint, setHint] = useTransientText();
      // The row a reveal just uncovered, flashed so "jumped there" and "nothing happened" differ.
      // A fresh sequence restarts both the scroll and the blink when the same target is chosen again.
      const flashSequenceRef = useRef(0);
      const [flash, setFlash] = useState({ id: "", sequence: 0 });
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
      const [sortMode, setSortMode] = useState("default");
      const [viewMenu, setViewMenu] = useState(false);
      const treeRef = useRef(null);
      // One warm-up group per mounted tree: after the first preview is shown, sibling rows
      // open immediately; the active card owns the grace while the pointer crosses the gap.
      const hoverGroupRef = useRef(null);
      if (hoverGroupRef.current === null) hoverGroupRef.current = createSidebarHoverGroup();
      // The one session whose related-result stack is shown beside the search rows, plus the
      // reveal delay and gap-crossing grace timers. Only a hovered session hit ever fills this.
      const [relatedTarget, setRelatedTarget] = useState(null);
      const relatedTimersRef = useRef({ show: 0, hide: 0 });
      // Relative times age while the page is open; a tick a minute keeps "5 minutes" honest.
      const [now, setNow] = useState(() => Date.now());
      const dialogs = useDialogs();
      // The native menu is drawn by DSH, outside this tree's React node. These refs let its
      // public menu contribution and its click land in the latest mounted tree.
      const sidebarWorkspaceActionRef = useRef(null);
      const sidebarFolderRenameRef = useRef(null);
      const sidebarFolderDeleteRef = useRef(null);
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
            if (SE_SIDEBAR_SORTS.includes(shell.sort)) setSortMode(shell.sort);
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
        if (patch.sort) setSortMode(patch.sort);
        const next = { layout, archive, sort: sortMode, ...patch };
        // Every field goes together: the store replaces the group, so a patch carrying one
        // would reset the others.
        return apiSend("PUT", "/settings", { shell: { sidebar: { mode: sidebarMode.snapshot(), entry: sidebarMode.entry, ...next } } })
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
        const generation = ++loadGenerationRef.current;
        const revision = sessionFlagsRevisionRef.current;
        setBoot((previous) => ({ ...previous, busy: true }));
        try {
          const data = await apiGet(refresh ? "/bootstrap?refresh=1" : "/bootstrap");
          // A slower, older response must not undo a newer load or a pin/archive already shown.
          if (generation !== loadGenerationRef.current || revision !== sessionFlagsRevisionRef.current) return;
          // A native menu write may have completed while this older bootstrap was on the wire.
          // Reconcile with the latest public flags before showing any of its session rows.
          setBoot({ data: withWorkspaceSessionFlags(data, workspaceFlagsRef.current), error: "", busy: false });
        } catch (error) {
          if (generation !== loadGenerationRef.current || revision !== sessionFlagsRevisionRef.current) return;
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

      // DSH's More menu and its own sidebar call the public workspace controller directly; those
      // writes never pass through our HTTP routes or announce themselves as live updates. Its
      // public list source does publish every confirmed flag set (and only once the baseline is
      // ready), so apply that change to the rows without another bootstrap or a polling delay.
      useEffect(() => {
        const registry = serviceOf("workspaces");
        const source = registry?.list;
        if (!source || typeof source.getSnapshot !== "function" || typeof source.subscribe !== "function") return;
        let stopped = false;
        const same = (left, right) => Array.isArray(left) && Array.isArray(right)
          && left.length === right.length && left.every((id, index) => String(id) === String(right[index]));
        const sync = () => {
          if (stopped) return;
          let snapshot;
          try {
            snapshot = source.getSnapshot();
          } catch {
            return;
          }
          if (!snapshot || snapshot.phase !== "ready"
            || !Array.isArray(snapshot.pinnedSessionIds) || !Array.isArray(snapshot.archivedSessionIds)) return;
          const next = {
            pinnedSessionIds: snapshot.pinnedSessionIds,
            archivedSessionIds: snapshot.archivedSessionIds,
          };
          const previous = workspaceFlagsRef.current;
          if (previous && same(previous.pinnedSessionIds, next.pinnedSessionIds)
            && same(previous.archivedSessionIds, next.archivedSessionIds)) return;
          workspaceFlagsRef.current = next;
          // The first baseline is not a newer user action: do not discard the bootstrap that is
          // already loading. It is reconciled with this baseline above when it arrives.
          if (previous !== null) sessionFlagsRevisionRef.current += 1;
          setBoot((before) => before?.data
            ? { ...before, data: withWorkspaceSessionFlags(before.data, next) }
            : before);
        };
        let unsubscribe;
        try {
          sync();
          unsubscribe = source.subscribe(sync);
        } catch {
          return;
        }
        return () => {
          stopped = true;
          if (typeof unsubscribe === "function") {
            try { unsubscribe(); } catch { /* already detached by the host */ }
          }
        };
      }, []);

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

      const needle = String(query ?? "").trim();
      const clearRelatedTimers = () => {
        const timers = relatedTimersRef.current;
        if (timers.show) clearTimeout(timers.show);
        if (timers.hide) clearTimeout(timers.hide);
        timers.show = 0;
        timers.hide = 0;
      };
      const dismissRelated = () => {
        clearRelatedTimers();
        setRelatedTarget(null);
      };
      useEffect(() => () => clearRelatedTimers(), []);
      useEffect(() => {
        clearRelatedTimers();
        setRelatedTarget(null);
      }, [needle]);
      const enterRelatedTarget = (result, event) => {
        // Only official session-content hits own a related-results stack. Title, tag and note
        // rows remain local shortcuts and must not pull body cards in beside the list.
        if (result?.source !== 'content' || result?.contentMatch !== true) return;
        const sessionId = sidebarSearchResultSessionId(result);
        if (sessionId === "") return;
        const rect = event?.currentTarget?.getBoundingClientRect?.();
        if (!rect || ![rect.left, rect.right, rect.top, rect.bottom].every((value) => typeof value === "number" && Number.isFinite(value))) return;
        const anchor = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        clearRelatedTimers();
        // Once a stack is warm, crossing to another session switches immediately; cold hover waits
        // a short beat so merely sweeping across the list does not fire a request for every row.
        if (relatedTarget !== null) {
          setRelatedTarget({ sessionId, anchor });
          return;
        }
        const timers = relatedTimersRef.current;
        timers.show = setTimeout(() => {
          timers.show = 0;
          setRelatedTarget({ sessionId, anchor });
        }, SIDEBAR_RELATED_SHOW_DELAY_MS);
      };
      const leaveRelatedTarget = () => {
        const timers = relatedTimersRef.current;
        if (timers.show) {
          clearTimeout(timers.show);
          timers.show = 0;
        }
        if (relatedTarget === null) return;
        if (timers.hide) clearTimeout(timers.hide);
        timers.hide = setTimeout(() => {
          timers.hide = 0;
          setRelatedTarget(null);
        }, SIDEBAR_RELATED_HIDE_GRACE_MS);
      };
      const holdRelatedTarget = () => clearRelatedTimers();
      useEffect(() => {
        if (needle === "") {
          setContentSearch({ query: "", status: "idle", items: [] });
          return undefined;
        }
        let cancelled = false;
        let timer = 0;
        setContentSearch({ query: needle, status: "loading", items: [] });
        const run = async (continuation) => {
          try {
            const data = await apiGet("/search/content?q=" + encodeURIComponent(needle) + (continuation ? "&continuation=1" : ""));
            if (cancelled) return;
            const items = Array.isArray(data?.items) ? data.items : [];
            // Only an indexing stream may be polled. A settled response is complete even when empty.
            const indexing = data?.complete !== true && data?.progress?.state === "indexing";
            setContentSearch({ query: needle, status: indexing ? "loading" : "ready", items });
            if (indexing) timer = setTimeout(() => void run(true), SIDEBAR_SEARCH_RETRY_MS);
          } catch {
            if (cancelled) return;
            setContentSearch((previous) => ({
              query: needle,
              status: "error",
              items: previous.query === needle ? previous.items : [],
            }));
          }
        };
        timer = setTimeout(() => void run(false), SIDEBAR_SEARCH_DEBOUNCE_MS);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, [needle]);

      const nodes = boot.data?.tree?.nodes ?? {};
      const children = boot.data?.tree?.children ?? {};
      const rows = useMemo(
        () => sidebarRowsOf({ data: boot.data, dshStatuses, query, layout, archive, sortMode, openIds, now }),
        [boot.data, openIds, query, layout, archive, sortMode, dshStatuses, now],
      );
      const searchResults = useMemo(
        () => needle === ""
          ? []
          : sidebarSearchResultsOf({
            data: boot.data,
            dshStatuses,
            query: needle,
            layout,
            archive,
            sortMode,
            openIds,
            now,
            contentItems: contentSearch.query === needle ? contentSearch.items : [],
          }),
        [boot.data, dshStatuses, needle, layout, archive, sortMode, openIds, now, contentSearch],
      );
      useEffect(() => {
        if (!relatedTarget) return;
        if (!searchResults.some((result) => sidebarSearchResultSessionId(result) === relatedTarget.sessionId)) dismissRelated();
      }, [searchResults, relatedTarget]);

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

      // DSH's registry owns the menu. These contributions supply only the folder actions and call
      // back into the mounted tree, keeping that tree out of application-global state.
      useEffect(() => {
        const rename = (folder) => {
          if (typeof sidebarFolderRenameRef.current !== "function") return false;
          void sidebarFolderRenameRef.current(folder);
          return true;
        };
        const remove = (folder) => {
          if (typeof sidebarFolderDeleteRef.current !== "function") return false;
          void sidebarFolderDeleteRef.current(folder);
          return true;
        };
        sidebarFolderRenameHandlers.add(rename);
        sidebarFolderDeleteHandlers.add(remove);
        return () => {
          sidebarFolderRenameHandlers.delete(rename);
          sidebarFolderDeleteHandlers.delete(remove);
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

      // Deleting a folder lifts everything inside it one level rather than destroying its contents.
      // The confirm and hint use the same plugin dialog and host route as the panel's folder action.
      const deleteFolder = async (folder) => {
        const folderId = String(folder?.folderId ?? "").trim();
        if (!folderId) return;
        const current = String(folder?.displayTitle ?? "");
        const confirmed = await dialogs.confirm({
          title: T("common.deleteFolder"),
          message: T("mutations.deleteContentsMoveOneLevelNothingLost", [current || T("common.folder")]),
          confirmLabel: T("common.delete"),
          cancelLabel: T("common.cancel"),
          danger: true,
        });
        if (!confirmed) return;
        try {
          await apiSend("DELETE", "/folders/" + encodeURIComponent(folderId) + "?lift=1");
          setHint(T("mutations.folderDeleted"));
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      sidebarWorkspaceActionRef.current = (hit) => (hit.action === "delete" ? deleteWorkspace(hit.workspace) : renameWorkspace(hit.workspace));
      sidebarFolderRenameRef.current = renameFolder;
      sidebarFolderDeleteRef.current = deleteFolder;


      // new workspace is the host's flow in the host's order: pick a directory, then register it. A
      // Workspace is a real folder on disk — the one thing this rail cannot mint itself.
      const newWorkspace = async () => {
        if (typeof props?.requestAddWorkspace === "function") {
          props.requestAddWorkspace();
          return;
        }
        const uiWorkspace = serviceOf("uiWorkspace");
        const registry = serviceOf("workspaces");
        // Probed, not declared: on 0.3.0 an undeclared service is a guard whose property read
        // throws, so `typeof service.create` would escape `apply()`.
        const create = registry ? serviceProperty("workspaces", "create") : null;
        if (!uiWorkspace || typeof uiWorkspace.pickDirectory !== "function" || typeof create !== "function") {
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
          await create.call(registry, { path: target });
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

      // The write answers with the host's complete pinned/archived list. Apply that answer now,
      // without waiting for a full tree read; the refresh afterwards reconciles everything else.
      // An archived row stays dimmed so the same button takes it back: this rail has no show-archived.
      const applySessionFlags = (action, result) => {
        const archived = action === "archive" || action === "unarchive";
        const ids = result?.[archived ? "archivedSessionIds" : "pinnedSessionIds"];
        if (!Array.isArray(ids)) return;
        const key = archived ? "archivedSessionIds" : "pinnedSessionIds";
        workspaceFlagsRef.current = {
          pinnedSessionIds: workspaceFlagsRef.current?.pinnedSessionIds ?? null,
          archivedSessionIds: workspaceFlagsRef.current?.archivedSessionIds ?? null,
          [key]: ids,
        };
        sessionFlagsRevisionRef.current += 1;
        setBoot((previous) => {
          if (!previous?.data) return previous;
          return { ...previous, data: withWorkspaceSessionFlags(previous.data, { [key]: ids }) };
        });
      };

      // Serialize writes so an earlier response can never replace a later click's flags or note.
      const runSessionAction = (id, action, note) => {
        const task = sessionActionQueueRef.current.then(async () => {
          setHint("");
          try {
            const result = await apiSend("POST", "/sessions/" + encodeURIComponent(id) + "/" + action, {}, { ifMatch: false });
            applySessionFlags(action, result);
            setHint(note);
            await load(true);
          } catch (error) {
            setHint(String(error?.message ?? error));
          }
        });
        sessionActionQueueRef.current = task;
        return task;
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

      const openSession = (id, jump = null) => {
        if (Date.now() - lastDragAt < CLICK_AFTER_DRAG_MS) return;
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") return;
        // The row highlights on the click, not on the next poll: the gesture is the evidence.
        setActiveId(id);
        const generation = ++jumpGenerationRef.current;
        try {
          uiWorkspace.openSession(id);
        } catch {
          // A session the host already dropped throws; the next scan removes its row.
          return;
        }
        const position = sidebarJumpPositionOf(jump);
        if (!position) return;
        const stillCurrent = () => jumpGenerationRef.current === generation;
        void sidebarJumpToMatch({
          service: serviceOf("sessions"), sessionId: id, position, isCurrent: stillCurrent,
        }).then((found) => {
          if (!found && stillCurrent()) setHint(T("sidebar.jumpToMatchFailed"));
        }).catch(() => {
          if (stillCurrent()) setHint(T("sidebar.jumpToMatchFailed"));
        });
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
        setFlash({ id: target, sequence: ++flashSequenceRef.current });
      };

      // The flash is also the scroll: the row only reaches the DOM once its ancestors rendered.
      useEffect(() => {
        if (!flash.id) return;
        const box = rowsBoxRef.current;
        const element = box && typeof box.querySelector === "function"
          ? box.querySelector('[data-se-rowid="' + flash.id + '"]')
          : null;
        if (element && typeof element.scrollIntoView === "function") {
          element.scrollIntoView({ block: "center", inline: "nearest" });
        }
        const sequence = flash.sequence;
        const timer = setTimeout(() => setFlash((current) => current.sequence === sequence ? { id: "", sequence: current.sequence } : current), 1400);
        return () => clearTimeout(timer);
      }, [flash]);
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

      // A single movable row dragged onto the top or bottom edge of a sibling under the same
      // parent and pin group asks for an insertion, not for filing into that row. Search is a
      // read-only slice and disables sorting until the filter is closed.
      const insertionAtPoint = (x, y, sourceRow) => {
        if (!sourceRow || String(query ?? "").trim() !== "") return null;
        const movable = (row) => Boolean(row && row.rowKey && (row.type === "node" || row.type === "session") && !(row.type === "node" && row.fixed === true));
        if (!movable(sourceRow)) return null;
        if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
        const hit = document.elementFromPoint(x, y);
        const element = hit && typeof hit.closest === "function" ? hit.closest("[data-se-rowid]") : null;
        const id = element ? element.getAttribute("data-se-rowid") : "";
        const target = id ? rowsRef.current.get(id) : null;
        if (!movable(target) || target === sourceRow) return null;
        if (String(sourceRow.parent ?? "") !== String(target.parent ?? "")) return null;
        if ((sourceRow.pinned === true) !== (target.pinned === true)) return null;
        const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
        if (!rect || !(rect.height > 0)) return null;
        const band = Math.min(8, Math.max(4, rect.height * 0.25));
        const position = y < rect.top + band ? "before" : y > rect.bottom - band ? "after" : "";
        if (!position) return null;
        return {
          itemKey: sourceRow.rowKey,
          targetKey: target.rowKey,
          targetId: target.id,
          parent: String(target.parent ?? ""),
          position,
        };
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
        return Boolean(hit.closest("[data-se-rootcard]"));
      };

      // Where a release would land: a container/root target or a precise insertion between rows.
      const pointerDropAt = (x, y, carried, sourceRow) => {
        const beside = insertionAtPoint(x, y, sourceRow);
        if (beside) return { target: "", beside };
        const row = rowAtPoint(x, y);
        if (row) return { target: dropReadyFor(row, carried) ? row.id : "", beside: null };
        return { target: dropReadyAtRoot(carried) && rootZoneAt(x, y) ? FIXED.root : "", beside: null };
      };

      // Keep the root target on the rail's visible midpoint. Re-reading the live rect on each drag
      // move also follows rail layout changes during a gesture, without a ResizeObserver on the host.
      const positionRootCard = (card) => {
        if (!card || !card.style || typeof window === "undefined") return;
        const rect = treeRef.current && typeof treeRef.current.getBoundingClientRect === "function" ? treeRef.current.getBoundingClientRect() : null;
        const viewport = {
          width: document.documentElement?.clientWidth || window.innerWidth || 1024,
          height: document.documentElement?.clientHeight || window.innerHeight || 768,
        };
        const at = sidebarRootCardPlacement(rect, { width: card.offsetWidth || 224, height: card.offsetHeight || 78 }, viewport);
        card.style.left = at.left + "px";
        card.style.top = at.top + "px";
      };

      const ghostMove = (x, y) => {
        const ghost = ghostRef.current;
        if (ghost) ghost.style.transform = `translate(${x + 12}px, ${y + 10}px)`;
        positionRootCard(rootCardRef.current);
      };

      const ghostDrop = () => {
        const ghost = ghostRef.current;
        ghostRef.current = null;
        if (ghost && typeof ghost.remove === "function") ghost.remove();
      };

      const rootCardDrop = () => {
        const card = rootCardRef.current;
        rootCardRef.current = null;
        if (card && typeof card.remove === "function") card.remove();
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
          // another workspace first transfers workspace membership through DSH's public registry,
          // then places the session inside the folder (src/client/13f-hook-clipboard.js).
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
            // A workspace membership transfer changes the host sidebar's grouping. Ask it to refresh,
            // exactly as cut/paste does.
            await requestDshRefresh();
          }
          setHint(problem);
          await load(true);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      };

      // Inserting beside a sibling changes only the saved mixed row order. It is the one gesture
      // that selects Custom sorting: merely moving into a container keeps the chosen mode.
      const commitReorder = async (move, carried) => {
        if (!move || !carried) return;
        try {
          const body = {
            parent: move.parent,
            item: move.itemKey,
            target: move.targetKey,
            position: move.position,
          };
          const revision = boot.data?.revisions?.tree ?? boot.data?.tree?.revision;
          if (typeof revision === "number") body.revision = revision;
          await apiSend("POST", "/sidebar/order", body);
          setSortMode("custom");
          await saveView({ sort: "custom" });
          await load(true);
        } catch (error) {
          const message = String(error?.message ?? error);
          setHint(message);
          if (/revision|conflict/i.test(message)) await load(true);
        }
      };

      const beginPointerDrag = (event, row) => {
        if (!event || event.button !== 0) return;
        // The trailing strip belongs to the row's buttons: a press there is new-session or More.
        const origin = event.target;
        if (origin && typeof origin.closest === "function" && origin.closest(".se-sbtree-actions")) return;
        // Fixed landmarks stay put. Shortcuts are draggable as rows (their position can change;
        // their target cannot), so the old kind === "shortcut" refusal no longer applies.
        if (!row || row.fixed === true || (row.type !== "node" && row.type !== "session")) return;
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
          const hit = pointerDropAt(moveEvent.clientX ?? 0, moveEvent.clientY ?? 0, payload, row);
          setDropId((previous) => (previous === hit.target ? previous : hit.target));
          setInsertion((previous) => {
            if (!previous && !hit.beside) return previous;
            if (previous && hit.beside
              && previous.targetKey === hit.beside.targetKey
              && previous.position === hit.beside.position
              && previous.itemKey === hit.beside.itemKey) return previous;
            return hit.beside;
          });
        };
        const cleanup = () => {
          document.removeEventListener("pointermove", move, true);
          document.removeEventListener("pointerup", release, true);
          document.removeEventListener("pointercancel", abandon, true);
          ghostDrop();
          rootCardDrop();
          if (document.body) document.body.classList.remove("se-sbtree-dragging");
          setDropId("");
          setInsertion(null);
          setDrag(null);
          sidebarDrag = null;
        };
        const release = (upEvent) => {
          // Resolve against the DOM before cleanup removes the root card and the ghost's siblings
          // are still in place: a root release must see the same target the last preview showed.
          const hit = armed ? pointerDropAt(upEvent.clientX ?? 0, upEvent.clientY ?? 0, payload, row) : { target: "", beside: null };
          cleanup();
          if (!armed) return;
          // The click after this pointerup belongs to the drag: it opens and toggles nothing.
          lastDragAt = Date.now();
          if (hit.beside) void commitReorder(hit.beside, payload);
          else if (hit.target) void commitDrop(hit.target, payload);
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
        setInsertion(null);
        void commitDrop(row.id, carried);
      };

      // Closing the pill must drop the filter too: a hidden control with a tree filtered to
      // nothing reads as broken.
      const closeSearch = () => {
        setSearchOpen(false);
        setQuery("");
      };

      // A session opens without dismissing search, so the next hit stays one click away. A folder
      // or workspace closes search to reveal its real row in the tree, just like a shortcut.
      const activateSearchResult = (result) => {
        const sessionId = sidebarSearchResultSessionId(result);
        if (sessionId !== "") {
          openSession(sessionId, result.jump ?? null);
          return;
        }
        closeSearch();
        // Plain container rows carry empty revealId/targetId strings; only a shortcut fills revealId.
        revealNode(String(result.revealId || result.targetId || result.id || ""));
      };

      // A related-result click is a jump inside the already hovered session. Dismiss only this
      // floating stack; the sidebar's search query and result list deliberately stay in place.
      const activateRelatedResult = (card, target) => {
        const position = sidebarJumpPositionOf(card?.jump ?? card);
        if (!target?.sessionId || !position) return;
        dismissRelated();
        openSession(target.sessionId, position);
      };

      // A container in the air always brings the root affordance back: only a *legal* move lights
      // it, but hiding it when the move happens to be a no-op made it look broken.
      const carryingNode = Boolean(drag) && (sidebarDrag?.nodes?.length ?? 0) > 0;
      const rootReady = Boolean(drag) && dropReadyAtRoot(sidebarDrag);

      // The root drop target is a card OUTSIDE the rail: the scrolling list can be arbitrarily
      // long and the host header clips its content, so neither belongs to the target's geometry.
      // Imperative like the drag ghost because elementFromPoint must see it before release.
      useEffect(() => {
        if (!carryingNode || typeof document === "undefined" || !document.body || typeof document.createElement !== "function") {
          rootCardDrop();
          return;
        }
        const card = document.createElement("div");
        card.className = "se-sbtree-rootcard";
        card.setAttribute("data-se-rootcard", "1");
        card.setAttribute("role", "presentation");
        const port = document.createElement("span");
        port.className = "se-sbtree-rootcard-port";
        port.setAttribute("aria-hidden", "true");
        const icon = document.createElement("span");
        icon.className = "se-sbtree-rootcard-icon";
        icon.setAttribute("aria-hidden", "true");
        const svgNs = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNs, "svg");
        const svgAttrs = { viewBox: "0 0 24 24", width: "21", height: "21", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round" };
        for (const [key, value] of Object.entries(svgAttrs)) svg.setAttribute(key, value);
        for (const d of ["M12 16V5", "m7.5 9.5 4.5-4.5 4.5 4.5", "M5 19h14"]) {
          const path = document.createElementNS(svgNs, "path");
          path.setAttribute("d", d);
          svg.appendChild(path);
        }
        icon.appendChild(svg);
        const copy = document.createElement("span");
        copy.className = "se-sbtree-rootcard-copy";
        const title = document.createElement("span");
        title.className = "se-sbtree-rootcard-title";
        title.textContent = T("sidebar.moveToRoot");
        const note = document.createElement("span");
        note.className = "se-sbtree-rootcard-note";
        note.textContent = T("sidebar.dropToRoot");
        copy.appendChild(title);
        copy.appendChild(note);
        card.appendChild(port);
        card.appendChild(icon);
        card.appendChild(copy);
        document.body.appendChild(card);
        rootCardRef.current = card;
        const place = () => positionRootCard(card);
        place();
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("resize", place);
        return () => {
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("resize", place);
          if (rootCardRef.current === card) rootCardDrop();
          else if (typeof card.remove === "function") card.remove();
        };
      }, [carryingNode]);

      useEffect(() => {
        const card = rootCardRef.current;
        if (!card || !card.classList) return;
        card.classList.toggle("is-hot", dropId === FIXED.root);
        card.classList.toggle("is-muted", !rootReady);
      }, [carryingNode, dropId, rootReady]);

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
            h("div", { className: "se-sbtree-menu-title" }, T("sidebar.sortMode")),
            menuItem(T("sidebar.sortDefault"), sortMode === "default", () => saveView({ sort: "default" })),
            menuItem(T("sidebar.sortName"), sortMode === "name", () => saveView({ sort: "name" })),
            menuItem(T("sidebar.sortCreated"), sortMode === "created", () => saveView({ sort: "created" })),
            menuItem(T("sidebar.sortCustom"), sortMode === "custom", () => saveView({ sort: "custom" })),
            h("div", { className: "se-sbtree-menu-sep" }),
            h("div", { className: "se-sbtree-menu-title" }, T("sidebar.filterSessions")),
            menuItem(T("sidebar.hideArchived"), archive === "hide", () => saveView({ archive: "hide" })),
            menuItem(T("sidebar.showAll"), archive === "all", () => saveView({ archive: "all" })),
            menuItem(T("sidebar.showArchived"), archive === "only", () => saveView({ archive: "only" })))
          : null,
        boot.error
          ? h("div", { className: "se-sbtree-empty" }, boot.error)
          : needle !== ""
            ? (() => {
              const pending = contentSearch.query !== needle || contentSearch.status === "loading";
              if (searchResults.length > 0) {
                return h("div", {
                  ref: rowsBoxRef,
                  className: "se-sbtree-rows se-sbtree-results",
                  role: "tree",
                  "aria-label": T("sidebar.searchResults"),
                },
                  searchResults.map((result) => h(SidebarSearchResult, {
                    key: result.rowKey ?? result.type + ":" + String(result.id ?? ""),
                    result,
                    query: needle,
                    activeId,
                    onActivate: activateSearchResult,
                    onPointerEnter: (event) => enterRelatedTarget(result, event),
                    onPointerLeave: leaveRelatedTarget,
                  })),
                  pending ? h(SidebarSearchSkeleton, null) : null);
              }
              if (pending) {
                return h("div", {
                  className: "se-sbtree-rows se-sbtree-results is-pending",
                  role: "status",
                  "aria-label": T("sidebar.searchingSessions"),
                }, h(SidebarSearchSkeleton, null), h(SidebarSearchSkeleton, null));
              }
              return h("div", { className: "se-sbtree-empty" }, contentSearch.query === needle && contentSearch.status === "error" ? T("sidebar.sessionContentSearchUnavailable") : T("sidebar.nothingMatches"));
            })()
            : rows.length === 0
              ? h("div", { className: "se-sbtree-empty" }, boot.busy ? T("sidebar.reading") : T("sidebar.workspacesYet"))
              : h("div", {
              ref: rowsBoxRef,
              className: "se-sbtree-rows",
              role: "tree",
            },
              rows.map((row) => {
                const edge = insertion && insertion.targetId === row.id ? insertion.position : "";
                return h("div", {
                  key: row.type + ":" + row.id + (flash.id === row.id ? ":flash:" + flash.sequence : ""),
                  className: "se-sbtree-slot",
                  style: { "--se-depth": String(row.depth ?? 0) },
                },
                  h(SidebarHoverCard, {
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
                      flashed: flash.id === row.id,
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
                  edge
                    ? h("span", {
                      className: "se-sbtree-insert is-" + edge,
                      "aria-hidden": "true",
                    })
                    : null);
              })),
        relatedTarget && needle !== "" && searchResults.length > 0
          ? h(SidebarRelatedResults, {
            key: relatedTarget.sessionId + ":" + needle,
            sessionId: relatedTarget.sessionId,
            query: needle,
            anchor: relatedTarget.anchor,
            onPointerEnter: holdRelatedTarget,
            onPointerLeave: leaveRelatedTarget,
            onActivate: (card) => activateRelatedResult(card, relatedTarget),
          })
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
        const disposeFolderMenus = [];
        // A real folder has no native menu target of its own. Contribute Rename and Delete under a private
        // target kind through DSH's public registry; its own trigger, button factory and overlay
        // then draw the native menu. Missing service (or a host refusal) simply leaves folders
        // without these extra actions rather than breaking the rail.
        try {
          const contextMenus = serviceOf("contextMenus");
          if (contextMenus && typeof contextMenus.register === "function") {
            const contributions = [
              {
                id: "folder-rename",
                order: 100,
                handlers: sidebarFolderRenameHandlers,
                action: () => ({ id: "rename", label: T("menu.renameFolder"), icon: { key: "workspace.rename" } }),
              },
              {
                id: "folder-delete",
                order: 110,
                handlers: sidebarFolderDeleteHandlers,
                action: () => ({
                  id: "delete", label: T("common.deleteFolder"), icon: { key: "workspace.delete" },
                  danger: true, separatorBefore: true,
                }),
              },
            ];
            for (const contribution of contributions) {
              try {
                const disposeMenu = contextMenus.register({
                  id: contribution.id,
                  target: SIDEBAR_FOLDER_MENU_KIND,
                  order: contribution.order,
                  resolve(value, signal) {
                    if (signal?.aborted || typeof value?.folderId !== "string" || !value.folderId.trim()) return [];
                    const folder = { folderId: value.folderId.trim(), displayTitle: String(value.displayTitle ?? "") };
                    return [{
                      ...contribution.action(),
                      run: () => {
                        for (const handler of [...contribution.handlers]) {
                          if (handler(folder) === true) return;
                        }
                      },
                    }];
                  },
                });
                if (typeof disposeMenu === "function") disposeFolderMenus.push(disposeMenu);
              } catch {
                // Keep the other folder action available if this contribution is refused.
              }
            }
          }
        } catch {
          /* an unavailable menu service leaves the rail without these extra actions */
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
          for (const disposeMenu of disposeFolderMenus.splice(0)) {
            try {
              disposeMenu();
            } catch {
              /* the host may already have disposed its registry */
            }
          }
        };
      }, "session-navigator: sidebar swap");
    }
