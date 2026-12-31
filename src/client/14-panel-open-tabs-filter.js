    // ── summary progress ───────────────────────────────────────────────────────────
    /** How long a sidebar notice or status-bar error stays visible before clearing itself. */
    const ERROR_LOG_LINGER_MS = 3000;

    /** A transient line of text that clears itself after lingerMs (three seconds by default). Every
     * write advances the sequence, so writing the same sentence again restarts the clock and an
     * older timer can never clear a newer message. Clearing or unmounting cancels the pending timer.
     * @param {number} [lingerMs] how long the text stays after its latest write
     * @returns {[string, (value: string | ((previous: string) => string)) => void]} the line and its setter */
    function useTransientText(lingerMs = ERROR_LOG_LINGER_MS) {
      const [entry, setEntry] = useState({ text: "", seq: 0 });
      const write = useCallback((value) => {
        setEntry((previous) => {
          const next = typeof value === "function" ? value(previous.text) : value;
          return { text: next == null ? "" : String(next), seq: previous.seq + 1 };
        });
      }, []);
      useEffect(() => {
        if (!entry.text) return undefined;
        const seq = entry.seq;
        const timer = setTimeout(() => {
          setEntry((previous) => (previous.seq === seq ? { text: "", seq: previous.seq + 1 } : previous));
        }, lingerMs);
        return () => clearTimeout(timer);
      }, [entry.text, entry.seq, lingerMs]);
      return [entry.text, write];
    }

    // The AI summary run, as one progress bar. It subscribes on its own: a running batch emits once
    // per finished session, and a panel holding that subscription repainted every row, the tree and
    // the detail pane for a bar 156px wide. `useSummaries` also keeps the poller alive while open.
    function SummaryRunProgress({ onError }) {
      const summaryState = useSummaries();
      if (summaryState.state?.running !== true) return null;
      const state = summaryState.state ?? {};
      const done = Math.max(0, Number(state.done) || 0);
      const total = Math.max(0, Number(state.total) || 0);
      // A batch whose size is unknown walks an indeterminate bar rather than pretending.
      const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
      const progress = T("panel.generating", [formatCount(done), formatCount(total)]);
      const detail = state.current?.title ? T("panel.item", [progress, state.current.title]) : progress;
      return h(
        "div",
        {
          className:
            "s-progress" + (percent === null ? " indeterminate" : "") + (Number(state.failed) > 0 ? " failed" : ""),
          role: "progressbar",
          "aria-label": detail,
          "aria-valuemin": 0,
          "aria-valuemax": percent === null ? undefined : total,
          "aria-valuenow": percent === null ? undefined : done,
          title: detail + " · " + T("panel.stopSummarizing"),
          onClick: () => {
            summaryStore.cancel().catch((failure) => onError?.(String(failure?.message ?? failure)));
          },
        },
        h("span", { className: "s-progress-label" }, T("common.aiSummary")),
        h(
          "span",
          { className: "s-progress-track" },
          h("span", { className: "s-progress-fill", style: percent === null ? null : { width: percent + "%" } }),
        ),
        h("span", { className: "s-progress-num" }, done + "/" + total),
      );
    }

    // ── Panel ──────────────────────────────────────────────────────────────
    // Drag limits, in pixels. The name floor is also the CSS min-width of its cells; the size
    // column is narrow enough to fit its two-digit value, the rest keep a readable label.
    function columnResizeWidth(key, startWidth, startX, pointerX) {
      const floor = key === "name" ? 110 : key === "size" ? 54 : 64;
      return Math.max(floor, Math.min(480, startWidth + pointerX - startX));
    }

    function Panel({ t, host }) {
      // the side rail mounts this same tree inside a DSH tab instead of the viewport-wide overlay: no
      // scrim, no fixed frame, the pane gives the size. Everything below branches on this word.
      const docked = host === "dock";
      // Every T() below reads this. A saved UI language outranks DSH's translator; a translator that
      // does not know our namespace answers with the key itself, which normalizes to "".
      panelLang = uiLangOverride || normalizeLang(typeof t === "function" ? t("langCode") : "") || panelLang;
      const [boot, setBoot] = useState({ phase: "loading", data: null, error: null });
      // date format / size unit / UI language — read once per render: the rows call the formatters
      // themselves and never receive a display prop.
      const display = boot.data?.settings?.list ?? {};
      applyUiLang(boot.data?.settings);
      panelFormat.date = display.dateFormat === "relative" ? "relative" : "date";
      panelFormat.size = display.sizeFormat === "kb" ? "kb" : "auto";
      // A host serving a different build than this page: without the check a panel that survived an
      // update keeps calling the old routes and reporting the old messages.
      const [staleBuild, setStaleBuild] = useState(false);
      useEffect(() => {
        let alive = true;
        apiSend("GET", "/version")
          .then((info) => {
            if (alive && CLIENT_BUILD && info?.build && info.build !== CLIENT_BUILD) setStaleBuild(true);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, []);
      // The palette is only reachable once this shell is in the document (DSH declares it on
      // <body>); apply() reported before anything was mounted, leaving the fallback accent.
      useEffect(() => {
        reportTheme();
      }, []);
      // shortcuts — a command the user never touched keeps the build's chord, and `mod` is already ⌘
      // or Ctrl. Three shards read it, so a rebound key is what the panel answers and prints.
      const keymapMac = keymapIsMac();
      const keymap = keymapBindings(boot.data?.settings?.keys?.bindings, keymapMac);
      const selectAllKey = formatChord(keymap.map["list.selectAll"], keymapMac);
      // A switch of DSH's language redraws this panel, but the detached window is a separate process
      // whose dictionary its URL fixed. Tell the Host on the transition; the first run only records
      // the baseline, so opening the panel is silent.
      const publishedLang = useRef(null);
      useEffect(() => {
        const previous = publishedLang.current;
        publishedLang.current = panelLang;
        if (previous === null || previous === panelLang) return;
        if (windowHost()) return;
        void sendBridgeCommand("lang-changed", { lang: panelLang });
      }, [panelLang]);
      const stored = useRef(readLayout()).current;
      // root is the landing scope: its list shows the directories plus all-sessions, where the flat
      // list lives.
      const initialScope = typeof stored.scope === "string" ? stored.scope : FIXED.root;
      // Tabs: a tab is { id, scope, history, cursor, checked } — what it is *for* is standing in two
      // places at once without losing the other one's selection. Sort/view/filter stay panel-wide
      // (how a list is drawn, not which list). A stale tab degrades to root, not a failed restore.
      const initialTabs = Array.isArray(stored.tabs) && stored.tabs.length > 0
        ? stored.tabs
            .filter((tab) => tab && typeof tab.scope === "string")
            .map((tab, index) => ({
              id: typeof tab.id === "string" && tab.id ? tab.id : "t" + index + "-" + Date.now().toString(36),
              scope: tab.scope,
              history: Array.isArray(tab.history) && tab.history.length > 0 ? tab.history : [tab.scope],
              cursor: Number.isInteger(tab.cursor) ? tab.cursor : 0,
              checked: Array.isArray(tab.checked) ? tab.checked : [],
            }))
        : null;
      const [tabs, setTabs] = useState(() => initialTabs ?? [{ id: "t0", scope: initialScope, history: [initialScope], cursor: 0, checked: [] }]);
      const initialTabIndex = (() => {
        const index = Number(stored.activeTab);
        return Number.isInteger(index) && index >= 0 && index < (initialTabs?.length ?? 1) ? index : 0;
      })();
      const [activeTab, setActiveTab] = useState(initialTabIndex);
      const [scope, setScope] = useState(() => initialTabs?.[initialTabIndex]?.scope ?? initialScope);
      const [history, setHistory] = useState(() => initialTabs?.[initialTabIndex]?.history ?? [initialScope]);
      const [cursor, setCursor] = useState(() => initialTabs?.[initialTabIndex]?.cursor ?? 0);
      // Whether the Electron component is ready; refreshed by /bootstrap and the settings page.
      const [componentReady, setComponentReady] = useState(
        (stored.componentPhase ?? "absent") === "ready",
      );
      // Whether a detached window is on screen — separate from componentReady, because the component
      // stays installed after the window closes. The two were once one flag, so closing the window
      // made the separate window claim it was missing. The Host says on `hello` and `window-closed`.
      const [detachedOpen, setDetachedOpen] = useState(false);

      // Open (or focus) the detached window: the button and Ctrl+Shift+D both land here. A missing
      // component is not a silent no-op — it says what is missing and where to get it.
      const openDetachedWindow = useCallback(async () => {
        // Asking for the window from inside the window means "focus me": the Host answers with a
        // focus, not a second copy.
        if (windowHost()) return;
        if (!componentReady) {
          // The click buys the installer, not a sentence pointing into settings: install and open both
          // happen here, and open-in-separate-window in the dialog lands in the same two facts.
          openComponentDialog({
            onChanged: (next) => setComponentReady(next?.phase === "ready"),
            onOpened: () => {
              setDetachedOpen(true);
              panelStore.set(false);
            },
          });
          return;
        }
        try {
          await apiSend("POST", "/detached/open", { lang: uiLang() });
          setDetachedOpen(true);
          // The window is outside this page; leaving the in-app panel on top would be a second copy.
          panelStore.set(false);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      }, [componentReady]);

      const [selected, setSelected] = useState(null);
      const [checked, setChecked] = useState(() => new Set());
      const [query, setQuery] = useState("");
      // Sort is a field plus a direction, not a cycle: the toolbar shows both, and a header click
      // only changes the field.
      const [sortKey, setSortKey] = useState(
        SORT_FIELDS.some((field) => field.key === stored.sortKey) ? stored.sortKey : "updated",
      );
      const [sortDir, setSortDir] = useState(stored.sortDir === "asc" ? "asc" : "desc");
      const [view, setView] = useState(stored.view ?? "details");
      const [showDetail, setShowDetail] = useState(stored.showDetail !== false);
      // root starts open: it is the app's home, and a collapsed root shows an empty folder section.
      const [expanded, setExpanded] = useState(
        () => new Set(Array.isArray(stored.expanded) ? stored.expanded : [FIXED.root]),
      );
      // group folding: the band captions are buttons and what they folded is remembered with the layout.
      // The key is "scope\u0000band key" — sessions exist in every folder, so folding one must not hide
      // the caption elsewhere, while a workspace band keeps its key everywhere.
      const [foldedBands, setFoldedBands] = useState(
        () => new Set(Array.isArray(stored.foldedBands) ? stored.foldedBands.filter((key) => typeof key === "string") : []),
      );
      /** Fold or unfold one band. The key already carries the scope. */
      const toggleBand = useCallback((key) => {
        setFoldedBands((previous) => {
          const next = new Set(previous);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      }, []);
      // Collapsed parents in the session list (subagent disclosure), apart from `expanded`: the tree
      // and the list collapse independently. This set is explicit folds; the rest comes from the
      // fold-subagents setting (see effectiveCollapsed).
      const [collapsed, setCollapsed] = useState(() => new Set());
      // The opposite override: parents opened while the setting says "collapsed". Two sets, because
      // "the default folded this" and "I folded this" must survive a settings change both ways.
      const [expandedChildren, setExpandedChildren] = useState(() => new Set());
      const [navWidth, setNavWidth] = useState(Number(stored.navWidth) || 260);
      const [detailWidth, setDetailWidth] = useState(Number(stored.detailWidth) || 320);
      // columns or cards: docked, the details are the third column sized by --detail-width; floating, the
      // pane is a card with its own geometry. A null x/y means "pinned to the corner until first
      // moved", so the card opens sensibly at any pane size without measuring the body.
      const [detailMode, setDetailMode] = useState(stored.detailMode === "float" ? "float" : "dock");
      const [detailBox, setDetailBox] = useState(() => {
        const box = stored.detailBox && typeof stored.detailBox === "object" ? stored.detailBox : null;
        return {
          x: Number.isFinite(box?.x) ? box.x : null,
          y: Number.isFinite(box?.y) ? box.y : null,
          w: Math.max(280, Number(box?.w) || 420),
          h: Math.max(220, Number(box?.h) || 480),
        };
      });
      const [colWidths, setColWidths] = useState(() => ({
        name: 260, tags: 116, note: 150, updated: 104, size: 74, status: 78,
        ...(stored.colWidths && typeof stored.colWidths === "object" ? stored.colWidths : {}),
      }));
      const [hint, setHint] = useState(peekLaunchHint);
      // Failures get their own line, not the 2.6s hint: there a refused move flashes an English
      // sentence and vanishes, which reads as "nothing happened". This one is click-dismissable,
      // clears itself after ERROR_LOG_LINGER_MS, and any write restarts that clock.
      const [errorText, setErrorText] = useTransientText();
      React.useEffect(() => {
        // One launch, one message: the panel has shown it now.
        clearLaunchHint();
      }, []);
      // List filter: a view state, so it persists with the layout instead of per open.
      const [filter, setFilter] = useState(() => ({
        favorite: stored.filter?.favorite ?? "all",
        archived: stored.filter?.archived ?? "all",
        todo: stored.filter?.todo ?? "all",
        tags: Array.isArray(stored.filter?.tags) ? stored.filter.tags : [],
        // Scope: "scope" narrows the current container, "all" applies the same predicates
        // everywhere. Part of the filter because "pinned but only here" and "pinned everywhere" are two
        // readings of one question.
        scope: stored.filter?.scope === "all" ? "all" : "scope",
      }));
      const [filterOpen, setFilterOpen] = useState(false);
      // search scope: the fields the search box reads; a preference, persisted with the layout.
      const [searchScopes, setSearchScopes] = useState(() => normalizeSearchScopes(stored.searchScopes));
      const [scopeOpen, setScopeOpen] = useState(false);
      // content hits for the current needle, keyed by session id, plus the host index's progress.
      const [contentHits, setContentHits] = useState(() => EMPTY_HITS);
      const [contentState, setContentState] = useState(null);
      // The More menu is the only popover in the panel; null means closed.
      const [more, setMore] = useState(null);
      const [sortOpen, setSortOpen] = useState(null);
      const [createOpen, setCreateOpen] = useState(null);
      const newSessionRef = useRef(null);
      // The bridge reaches `openInDsh` through a ref for the same reason: the subscription outlives
      // any one render of the panel.
      const openInDshRef = useRef(null);
      const selectionTargetRef = useRef(null);
      // F2 is registered once, above the callbacks it calls; the ref keeps the listener stable
      // while still reaching the current implementation.
      const renameCurrentRef = useRef(null);
      const dialogOpenRef = useRef(false);
      // Undo is deliberately shallow: the inverse of the last few destructive actions, not a history
      // (S6 asks for one step back, not time travel). Entries are closures capturing the ids they
      // touched.
      const undoStack = useRef([]);
      const [now, setNow] = useState(() => Date.now());
      // Laid out by measured width, not by media query: the panel's width is independent of the
      // window (floating, side rail, a resized pane). Three columns as soon as the panes *fit* — a fixed 1000px
      // went to a drawer while the body already had room for tree + list + details.
      const [shellWidth, setShellWidth] = useState(0);
      const shellRef = useRef(null);
      const detailRoom = showDetail && detailMode === "dock" ? detailWidth : 0;
      // the side rail spends its width on three columns before it deserves a drawer: 240px of list still
      // shows names, while 320 kept an 875px tab in a drawer that could not be widened (the handle sat
      // under the drawer).
      const listFloor = host === "dock" ? 240 : 320;
      const bp =
        shellWidth <= 0
          ? "wide"
          : shellWidth >= navWidth + detailRoom + listFloor + 12
            ? "wide"
            : shellWidth >= 560
              ? "mid"
              : "narrow";
      const searchRef = useRef(null);

      // The feed lives in a hook (13b-hook-live-refresh.js): first load, pushed updates and the
      // clock tick on one set of callbacks.
      const { load } = useLiveRefresh({ setBoot, setComponentReady, setNow });

      // Content search is delegated to DSH's own index. The client keeps the matched session ids in
      // the same virtual folders, workspaces and fixed views as before; it owns no text index.
      useEffect(() => {
        const needle = query.trim();
        if (!searchScopes.content || !needle) {
          setContentHits(EMPTY_HITS);
          setContentState(null);
          return undefined;
        }
        let cancelled = false;
        let timer = 0;
        let continuation = false;
        const run = async () => {
          try {
            const data = await apiGet("/search/content?q=" + encodeURIComponent(needle) + (continuation ? "&continuation=1" : ""));
            if (cancelled) return;
            const hits = {};
            if (data?.error === true) throw new Error(data.message || data.error || "DSH session content search failed");
            for (const hit of data?.items ?? []) {
              const id = hit?.sessionId;
              if (typeof id !== "string" || id === "") continue;
              const match = hit.match ?? {};
              hits[id] = {
                id,
                sessionId: id,
                snippet: typeof match.snippet === "string" ? match.snippet : "",
                field: match.field ?? "",
              };
            }
            const state = {
              complete: data?.complete === true,
              indexing: data?.complete !== true && data?.progress?.state === "indexing",
              error: false,
            };
            setContentHits(hits);
            setContentState(state);
            // Only DSH's indexing state is retryable, and retries mark themselves as a continuation
            // of the same search so the provider may skip re-listing the store.
            if (state.indexing) {
              continuation = true;
              timer = setTimeout(run, 700);
            }
          } catch (error) {
            if (cancelled) return;
            setContentHits(EMPTY_HITS);
            setContentState({ complete: false, indexing: false, error: true });
          }
        };
        timer = setTimeout(run, 240);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, [query, searchScopes.content]);

      // Layout memory: the newest snapshot of the remembered keys, written at most every 150ms.
      // `colWidths` moves per pointermove and `checked`/`cursor` per marquee row, so a write per
      // change meant a parse/serialise/store per frame; each patch is a complete snapshot, so a
      // pending write is replaced rather than queued.
      const layoutPending = useRef(null);
      const layoutTimer = useRef(0);
      const flushLayout = useCallback(() => {
        if (layoutTimer.current) {
          clearTimeout(layoutTimer.current);
          layoutTimer.current = 0;
        }
        const patch = layoutPending.current;
        layoutPending.current = null;
        if (patch) mergeLayout(patch);
      }, []);
      useEffect(() => {
        layoutPending.current = {
          scope,
          view,
          sortKey,
          sortDir,
          showDetail,
          navWidth,
          detailWidth,
          // card geometry belongs to the layout, not the tab: what the user tuned comes back with
          // the window it came back in.
          detailMode,
          detailBox,
          colWidths,
          expanded: [...expanded],
          foldedBands: [...foldedBands],
          filter,
          searchScopes,
          // The tabs as they should be remembered: the active one carries the live editing state.
          tabs: tabs.map((tab, index) =>
            index === activeTab ? { ...tab, scope, history, cursor, checked: [...checked] } : tab,
          ),
          activeTab,
          componentPhase: componentReady ? "ready" : "absent",
        };
        if (layoutTimer.current) return;
        layoutTimer.current = setTimeout(() => {
          layoutTimer.current = 0;
          flushLayout();
        }, 150);
      }, [scope, history, cursor, checked, view, sortKey, sortDir, showDetail, navWidth, detailWidth, detailMode, detailBox, colWidths, expanded, foldedBands, filter, searchScopes, tabs, activeTab, componentReady, flushLayout]);

      // Closing unmounts everything: the last gesture must land before the timer, or resizing the
      // detail pane and closing straight after forgets the width. Same for a reload, hence pagehide.
      useEffect(() => {
        const flush = () => flushLayout();
        window.addEventListener("pagehide", flush);
        return () => {
          window.removeEventListener("pagehide", flush);
          flush();
        };
      }, [flushLayout]);

      // Escape, F2, Ctrl+E/N/Z/A, Tab and the digits were five listeners with their own idea of who
      // owned the keyboard; they are one keymap now (useKeymap), which is what lets shortcuts rebind
      // them — the panel looks the press up in the user's table instead of a literal.

      // Ctrl+Z undoes the last destructive write (S6); the key is answered by the keymap, `undo`
      // stays a callback for the toolbar's undo and the hint. An inline editor keeps the key for text
      // undo, because the keymap ignores fields.
      const undo = useCallback(async () => {
        const entry = undoStack.current.pop();
        if (!entry) {
          setHint(T("panel.nothingUndo"));
          return;
        }
        try {
          await entry.run();
          await load(true);
          setHint(entry.label);
        } catch (error) {
          setHint(String(error?.message ?? error));
          undoStack.current.push(entry);
        }
      }, [load]);


      // Measured width, not media query: the panel is a floating window whose width is independent
      // of the window size.
      useEffect(() => {
        const element = shellRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => {
          setShellWidth(element.getBoundingClientRect().width);
        });
        observer.observe(element);
        return () => observer.disconnect();
      }, []);

      const data = boot.data;
      const tree = data?.tree;
      // Trashed sessions are not in `sessions`: their payload left DSH's tree, so the host describes
      // them from the bin index — and the bin is a view over this very array. `dshStatuses` is DSH's
      // own client status, folded in by `withDshStatus` so a badge says what DSH's sidebar says.
      const dshStatuses = useDshSessionStatus();
      const allSessions = useMemo(
        () => withDshStatus([...(data?.sessions ?? []), ...(data?.trashed ?? [])], dshStatuses),
        [data, dshStatuses],
      );

      // Settings live on the host so they follow the user across browsers; the shape is normalised
      // there, so these fallbacks only matter before /bootstrap lands.
      const settings = data?.settings ?? null;
      // The list switches (auto-fold / show-archived) live in the settings document, so the settings page
      // and the More menu always agree — the menu is a shortcut, not a second source of truth.
      const listSettings = {
        autoCollapse: settings?.list?.autoCollapse === true,
        showArchived: settings?.list?.showArchived !== false,
        // fold-subagents — folded by default: a run that delegated ten times pushes ten dead rows.
        collapseSubagents: settings?.list?.collapseSubagents !== false,
        // filter empty sessions — on by default: a session that never started a turn only pads the list.
        hideBlank: settings?.list?.hideBlank !== false,
      };

      // The newest Session under each folder / Workspace, folded up the parent chain. The rows print it in
      // the same date format as a Session row, so a container answers "when was this last used" at a glance.
      const containerTimes = useMemo(() => {
        const nodes = tree?.nodes ?? {};
        const byHome = new Map();
        for (const session of data?.sessions ?? []) {
          if (session?.blank === true || session?.isSubagent === true) continue;
          if (!listSettings.showArchived && session?.archived === true) continue;
          const home = session?.home ?? "";
          const at = activityAtOf(session);
          if (!home || !nodes[home] || at <= 0) continue;
          if (!byHome.has(home)) byHome.set(home, []);
          byHome.get(home).push({ at });
        }
        return latestTimesOf(byHome, nodes);
      }, [data, tree, listSettings.showArchived]);

      // The parents the session list should draw as folded. Three inputs, one answer: the setting
      // gives the default, `collapsed` holds folds against an "expanded" default and
      // `expandedChildren` openings against a "collapsed" one. Only parents with a subagent enter —
      // a caret on a childless row promises a disclosure that does not exist.
      const effectiveCollapsed = useMemo(() => {
        const set = new Set(collapsed);
        if (listSettings.collapseSubagents) {
          const parents = new Set();
          for (const session of allSessions) {
            if (session.isSubagent && session.parentSession) parents.add(session.parentSession);
          }
          for (const id of parents) {
            if (!expandedChildren.has(id)) set.add(id);
          }
        }
        return set;
      }, [allSessions, collapsed, expandedChildren, listSettings.collapseSubagents]);
      // Write one list preference and fold the host's answer back into the bootstrap document, so the
      // toggle reflects the normalised value instead of the optimistic guess.
      const saveListSettings = useCallback(async (patch) => {
        try {
          const result = await apiSend("PUT", "/settings", { list: patch });
          setBoot((previous) =>
            previous.data
              ? { ...previous, data: { ...previous.data, settings: result.settings } }
              : previous,
          );
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      }, []);
      // more settings… opens DSH's own settings window on this plugin's section. `openSettingsTarget`
      // decides which document can do that (the panel inside DSH, the DSH page from the detached
      // window); the panel never draws its own settings surface. It closes only once the window is
      // *verified* open, so a refusing host leaves something to look at.
      const openSettingsPage = useCallback(async () => {
        // Only one layer at a time: a menu left open behind the settings window answers the pointer.
        setMore(null);
        const hintKey = await openSettingsTarget(t("navLabel"));
        if (hintKey) {
          setHint(t(hintKey));
          return;
        }
        // The panel is an overlay over the app; the settings window wants the screen.
        panelStore.set(false);
      }, [t]);
      const modalDim = Number(settings?.shell?.modal?.dim) || 0;
      const closeOnBackdrop = settings?.shell?.modal?.closeOnBackdrop !== false;

      // auto-fold: entering a container folds its siblings — the other children of the same parent,
      // not the whole tree, which made the tree jump back to a single row. The node entered is
      // expanded and its parent stays open so the path stays visible.
      const autoCollapseTo = useCallback(
        (id) => {
          const nodes = tree?.nodes ?? {};
          const parent = nodes[id]?.parent ?? null;
          if (!parent) return;
          const siblings = tree?.children?.[parent] ?? [];
          setExpanded((previous) => {
            const next = new Set(previous);
            next.add(parent);
            next.add(id);
            for (const sibling of siblings) if (sibling !== id) next.delete(sibling);
            return next;
          });
        },
        [tree],
      );

      const navigate = useCallback(
        (next) => {
          if (!next) return;
          if (listSettings.autoCollapse) autoCollapseTo(next);
          setScope(next);
          setChecked(new Set());
          setSelected(null);
          setHistory((previous) => {
            const trimmed = previous.slice(0, cursor + 1);
            if (trimmed[trimmed.length - 1] === next) return previous;
            const merged = [...trimmed, next];
            setCursor(merged.length - 1);
            return merged;
          });
        },
        [autoCollapseTo, cursor, listSettings.autoCollapse],
      );

      const goBack = useCallback(() => {
        setCursor((index) => {
          const next = Math.max(0, index - 1);
          setScope(history[next] ?? FIXED.root);
          return next;
        });
      }, [history]);

      const goForward = useCallback(() => {
        setCursor((index) => {
          const next = Math.min(history.length - 1, index + 1);
          setScope(history[next] ?? FIXED.root);
          return next;
        });
      }, [history]);

      // ── tabs ─────────────────────────────────────────────────────────────
      // The tab strip is the panel's own: each tab keeps its scope, history and checked set, and
      // switching is the only operation that writes one into the other. The live state stays in the
      // same four variables, so nothing downstream has to know a tab exists.
      const snapshotActiveTab = useCallback(
        () => ({ scope, history, cursor, checked: [...checked] }),
        [checked, cursor, history, scope],
      );

      const applyTab = useCallback((tab) => {
        setScope(tab.scope);
        setHistory(tab.history);
        setCursor(tab.cursor);
        setChecked(new Set(tab.checked));
        setSelected(null);
      }, []);

      const switchTab = useCallback(
        (index) => {
          if (index === activeTab || !tabs[index]) return;
          const next = tabs.map((tab, position) =>
            position === activeTab ? { ...tab, ...snapshotActiveTab() } : tab,
          );
          setTabs(next);
          setActiveTab(index);
          applyTab(next[index]);
        },
        [activeTab, applyTab, snapshotActiveTab, tabs],
      );

      const addTab = useCallback(() => {
        const nextTabs = tabs.map((tab, position) =>
          position === activeTab ? { ...tab, ...snapshotActiveTab() } : tab,
        );
        // A new tab opens where the user stands: duplicating the scope beats landing on root, and
        // both tabs keep separate histories from there.
        const tab = {
          id: "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          scope,
          history: [scope],
          cursor: 0,
          checked: [],
        };
        nextTabs.push(tab);
        setTabs(nextTabs);
        setActiveTab(nextTabs.length - 1);
        applyTab(tab);
        setHint(T("panel.newTabOpened"));
      }, [activeTab, applyTab, scope, snapshotActiveTab, tabs]);

      const closeTab = useCallback(
        (index) => {
          if (tabs.length <= 1) {
            setHint(T("panel.keepLeastOneTab"));
            return;
          }
          const nextTabs = tabs
            .map((tab, position) => (position === activeTab ? { ...tab, ...snapshotActiveTab() } : tab))
            .filter((_, position) => position !== index);
          const nextActive = index < activeTab ? activeTab - 1 : index > activeTab ? activeTab : Math.min(activeTab, nextTabs.length - 1);
          setTabs(nextTabs);
          setActiveTab(nextActive);
          applyTab(nextTabs[nextActive]);
        },
        [activeTab, applyTab, snapshotActiveTab, tabs],
      );

      /** Drag a tab onto another to reorder the strip. */
      const moveTab = useCallback(
        (from, to) => {
          if (from === to || from < 0 || to < 0 || from >= tabs.length || to >= tabs.length) return;
          const nextTabs = tabs.map((tab, position) =>
            position === activeTab ? { ...tab, ...snapshotActiveTab() } : tab,
          );
          const [moved] = nextTabs.splice(from, 1);
          nextTabs.splice(to, 0, moved);
          // Reordering must not change which tab is showing: highlighting the dropped-on tab while
          // the list keeps the old range lets the next switch snapshot that range into the wrong tab.
          let nextActive = activeTab;
          if (from === activeTab) nextActive = to;
          else if (from < activeTab && activeTab <= to) nextActive = activeTab - 1;
          else if (to <= activeTab && activeTab < from) nextActive = activeTab + 1;
          setTabs(nextTabs);
          setActiveTab(nextActive);
          applyTab(nextTabs[nextActive]);
        },
        [activeTab, applyTab, snapshotActiveTab, tabs],
      );

      /** A tab's label: the same words the breadcrumb's last crumb uses. */
      const titleOfScope = useCallback(
        (id) => {
          const node = tree?.nodes?.[id];
          // A shortcut has no name of its own: the tab reads what the row reads.
          const label = FIXED_META[id]?.label ?? nodeLabel(node, tree, (sid) => sessionsById.get(sid) ?? null);
          return label || T("common.sessions");
        },
        [tree],
      );

      /** A tab's glyph, following the same node-kind table as the tree. */
      const iconOfScope = useCallback(
        (id) => {
          const meta = FIXED_META[id];
          if (meta) return meta.icon;
          return iconOfNode(tree?.nodes?.[id], tree);
        },
        [tree],
      );

      // Tab and window shortcuts (Ctrl+T / W / Tab / 1…9, Shift+D) are answered by the keymap below.

      // The scope's rows are a projection (13c-hook-tree-view.js); the panel only names the inputs.
      const {
        liveSessions,
        sessionsInScope,
        scopeBase,
        filteredInScope,
        current,
        focusNode,
        sessionsById,
        parent,
        currentChildren,
      } = useTreeView({ allSessions, data, tree, scope, selected, listSettings, query, searchScopes, filter });

      // view in the session explorer — land on one session from outside the panel. The home container is
      // where the row is really listed (its workspace folder, or all-sessions), so navigating there makes
      // the selection visible; a trashed session is reached through the bin.
      const revealSession = useCallback(
        (sessionId) => {
          const session = sessionsById.get(sessionId) ?? null;
          if (!session) {
            // The request can arrive before this surface knows any session: the detached window is
            // opened *by* a reveal, so the command waits in the bus while the window loads. Queue it
            // — the effect below spends it on the first snapshot that contains the session.
            pendingReveal = sessionId;
            // A window on screen since before the session existed has an answer: ask the host to
            // look again. `load(true)` keeps the snapshot while it runs, the queue carries the request.
            if (data) load(true);
            return;
          }
          // A home naming a node that is gone degrades to all-sessions, as a virtual placement does.
          const home = session.trashed
            ? FIXED.trash
            : session.home && tree?.nodes?.[session.home]
              ? session.home
              : FIXED.all;
          navigate(home);
          setSelected(sessionId);
        },
        [data, load, navigate, sessionsById, tree],
      );
      // DSH's header and row menu call this; assigned per render so the closures see the snapshot.
      bridgeActions.reveal = revealSession;
      // A request queued while the panel was closed is honoured on the first snapshot that contains
      // that session; a snapshot that arrived *without* it settles the question (purged, or another
      // data directory), instead of pinning the panel open on a queued reveal.
      useEffect(() => {
        const wanted = pendingReveal;
        if (!wanted) return;
        if (!sessionsById.has(wanted)) {
          if (data) pendingReveal = null;
          return;
        }
        pendingReveal = null;
        revealSession(wanted);
      }, [data, sessionsById, revealSession]);
      // The same for open / new-session that arrived while this page had no panel: the panel was raised
      // *because* it can say why a request was not served. The refs are assigned in this render body,
      // so they are ready by the time an effect runs.
      useEffect(() => {
        const request = pendingBridgeRequest;
        if (!request) return;
        const open = openInDshRef.current;
        const create = newSessionRef.current;
        if (!open || !create) return;
        pendingBridgeRequest = null;
        if (request.kind === "new-session") create(request.workspaceId);
        else open(request.sessionId);
      }, [sessionsById]);
      const forkSource = useMemo(
        () => (current && !current.isSubagent && current.parentSession ? sessionsById.get(current.parentSession) ?? null : null),
        [current, sessionsById],
      );
      const currentForks = useMemo(
        () => (current ? allSessions.filter((session) => !session.isSubagent && session.parentSession === current.id) : []),
        [allSessions, current],
      );

      // Selecting a child from the detail pane must reveal it, which means un-collapsing its
      // ancestors — and under the "collapsed" default that is an explicit expansion, not clearing
      // the fold, or the setting would fold it straight back.
      const selectAndReveal = useCallback(
        (id) => {
          if (!id) return;
          /** @type {string[]} */
          const ancestors = [];
          const self = sessionsById.get(id);
          let cursorId = self?.isSubagent ? self.parentSession ?? null : null;
          let guard = 0;
          while (cursorId && guard < 32) {
            ancestors.push(cursorId);
            const ancestor = sessionsById.get(cursorId);
            cursorId = ancestor?.isSubagent ? ancestor.parentSession ?? null : null;
            guard += 1;
          }
          if (ancestors.length > 0) {
            setCollapsed((previous) => {
              let next = previous;
              for (const ancestorId of ancestors) {
                if (!next.has(ancestorId)) continue;
                if (next === previous) next = new Set(previous);
                next.delete(ancestorId);
              }
              return next;
            });
            setExpandedChildren((previous) => {
              let next = previous;
              for (const ancestorId of ancestors) {
                if (next.has(ancestorId)) continue;
                if (next === previous) next = new Set(previous);
                next.add(ancestorId);
              }
              return next;
            });
          }
          setSelected(id);
        },
        [sessionsById],
      );

      // open — the detail pane's primary action. DSH owns session navigation
      // (ctx.uiWorkspace.openSession), so the plugin must not invent its own route into the chat,
      // or a session opened here is a second, divergent main view. A trashed session has no payload
      // left to open and is refused with a readable hint. This is also the bridge's landing point.
      bridgeActions.openSession = (sessionId) => openInDshRef.current?.(sessionId);
      bridgeActions.newSession = (workspaceId) => newSessionRef.current?.(workspaceId);
      bridgeActions.windowClosed = () => setDetachedOpen(false);
      bridgeActions.windowOpened = () => setDetachedOpen(true);

      const openInDsh = useCallback(
        (sessionId) => {
          if (!sessionId) return;
          const session = sessionsById.get(sessionId) ?? null;
          if (session?.trashed) {
            setHint(T("panel.sessionTrashRestoreBeforeOpeningDsh"));
            return;
          }
          const uiWorkspace = serviceOf("uiWorkspace");
          if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") {
            setHint(T("panel.dshVersionExposesSessionNavigationApi"));
            return;
          }
          try {
            uiWorkspace.openSession(sessionId);
            // In DSH the panel is an overlay, so leaving it open covers the main view; in the
            // detached window the panel *is* the window, so closing would take it away the instant a
            // session opened. It stays put and says where the session went.
            if (windowHost()) setHint(T("panel.openedDsh"));
            else panelStore.set(false);
          } catch (error) {
            setHint(String(error?.message ?? error));
          }
        },
        [sessionsById],
      );

      const archivedInScope = filteredInScope.filter((session) => session.archived).length;
      const totalSize = filteredInScope.reduce((sum, session) => sum + (session.sizeBytes ?? 0), 0);
      const filterActive =
        filter.scope === "all" ||
        filter.favorite !== "all" ||
        filter.archived !== "all" ||
        filter.todo !== "all" ||
        filter.tags.length > 0;

      // search scope, reduced to what the navbar needs: whether it was narrowed (the funnel lights up),
      // a one-line summary for the button title, and a placeholder that admits names are not read.
      const scopesNarrowed =
        searchScopes.place !== DEFAULT_SEARCH_SCOPES.place ||
        searchScopes.name !== DEFAULT_SEARCH_SCOPES.name ||
        searchScopes.tags !== DEFAULT_SEARCH_SCOPES.tags ||
        searchScopes.note !== DEFAULT_SEARCH_SCOPES.note ||
        searchScopes.content !== DEFAULT_SEARCH_SCOPES.content;
      const scopeSummary =
        [
          searchScopes.place === "here" ? T("common.currentFolder") : null,
          searchScopes.name ? T("common.sessionName") : null,
          searchScopes.tags ? T("common.tags") : null,
          searchScopes.note ? T("common.note") : null,
          searchScopes.content ? T("common.sessionContent") : null,
        ]
          .filter(Boolean)
          .join(" · ") || T("panel.nothingSelected");
      const searchOnlyContent = searchScopes.content && !searchScopes.name && !searchScopes.tags && !searchScopes.note;
      // The placeholder is the only place the box says what (and where) it reads, and the chord in it
      // is the user's own: shortcuts can move search, and a stale Ctrl+E would be the panel lying about
      // its keyboard.
      const searchKey = formatChord(keymap.map["panel.search"], keymapIsMac());
      const scopePlaceholder =
        searchScopes.place === "here"
          ? searchOnlyContent
            ? T("panel.searchContentHere", [searchKey])
            : T("panel.searchFolder", [searchKey])
          : searchOnlyContent
            ? T("panel.searchSessionContent", [searchKey])
            : T("panel.searchTitlesNotesTags", [searchKey]);
      const contentPending =
        Boolean(searchScopes.content && query.trim()) &&
        Boolean(contentState) &&
        contentState.complete !== true &&
        contentState.error !== true;

      const crumbs = useMemo(() => crumbsFor(tree, scope), [tree, scope]);

      const toggleExpanded = useCallback((id) => {
        setExpanded((previous) => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }, []);


      // Open or fold one parent's delegations: the caret flips what the list shows, so the override
      // goes into the set matching the setting (`collapsed` vs `expandedChildren`). Both are cleared
      // of the other's id, so they can never disagree about one parent.
      const toggleChildren = useCallback(
        (id) => {
          const wasCollapsed = effectiveCollapsed.has(id);
          setCollapsed((previous) => {
            const next = new Set(previous);
            if (wasCollapsed) next.delete(id);
            else next.add(id);
            return next;
          });
          setExpandedChildren((previous) => {
            const next = new Set(previous);
            if (wasCollapsed) next.add(id);
            else next.delete(id);
            return next;
          });
        },
        [effectiveCollapsed],
      );

      // select-all draws on two surfaces — the list pane's header box and Ctrl+A here — and both must fill
      // the *same* set: the pane knows which rows it drew, leaves their ids here, and the shortcut
      // reads them at press time.
      const selectAllIdsRef = useRef(null);

      // The four row gestures live in 13d-hook-session-selection.js; the state
      // they write stays here because the toolbar reads it too.
      const { selectRow, highlightNode, checkRow, marqueeStart } = useSessionSelection({
        setSelected,
        setChecked,
        tree,
        filteredInScope,
        checked,
        selected,
      });

      // Every shortcut the panel answers, in one table. select-all is here for the same
      // reason as the rest: it is a command, not a browser gesture, and the user
      // may move it. The rows it fills are the ones the pane drew — folders and
      // workspaces included — because the ids come back from the pane through
      // the ref, not from the session list alone.
      useKeymap(
        {
          "panel.close": () => {
            if (query) {
              setQuery("");
              return;
            }
            // Escape is the user dismissing the panel, and in a window that is
            // the user dismissing the window. In the side rail it is the user closing
            // the tab, which is the same gesture one level out.
            requestPanelClose("user");
          },
          "panel.search": () => searchRef.current?.focus(),
          // new folder makes the folder where the user is standing — the same
          // command the toolbar and the blank-area menu run, so a rebound key
          // and the mouse never disagree about the parent.
          "folder.new": () => {
            newFolder();
          },
          "session.new": () => newSessionRef.current?.(),
          "session.rename": () => renameCurrentRef.current?.(),
          "session.undo": () => {
            undo();
          },
          "list.selectAll": () => checkRow("all", "on", selectAllIdsRef.current),
        },
        // A dialog owns the keyboard while it is open: Escape dismisses the
        // dialog, and F2 / Ctrl+Z belong to the field inside it.
        { bindings: keymap, mac: keymapIsMac(), blocked: () => dialogOpenRef.current },
      );

      /** A column header picks the field; clicking the active one flips direction. */
      const cycleSort = useCallback((key) => {
        setSortKey((previous) => {
          if (previous === key) {
            setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
            return previous;
          }
          setSortDir(SORT_DEFAULT_DIR[key] ?? "desc");
          return key;
        });
      }, []);

      // `layout` comes from the list: its startWidth is the width actually drawn (the name column
      // may be squeezed below colWidths.name), and onNameWidth freezes that rendered width for
      // the gesture. A stored number alone made the separator wait for stale slack to be used up.
      const resizeColumn = useCallback((event, key, layout) => {
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = Number.isFinite(layout?.startWidth) ? layout.startWidth : colWidths[key] ?? 100;
        // The strip is inside the header cell, which is a button: a press must
        // not also sort, and a drag must not also select the label text.
        const strip = event.currentTarget ?? null;
        if (strip?.classList) strip.classList.add("on");
        const move = (moveEvent) => {
          const width = columnResizeWidth(key, startWidth, startX, moveEvent.clientX);
          setColWidths((previous) => ({ ...previous, [key]: width }));
          if (key === "name") layout?.onNameWidth?.(width);
        };
        const up = () => {
          if (strip?.classList) strip.classList.remove("on");
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }, [colWidths]);

      // a separate window is its own browser window. Until it ships, window mode is the plugin's own floating
      // surface with remembered bounds — and deliberately no in-page drag: a titlebar sliding the
      // panel around inside DSH is not the detached window the setting promises.


      const resizePane = useCallback((event, side) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = side === "tree" ? navWidth : detailWidth;
        // details column: capped by the room the list still needs (320), so dragging wider squeezes the list
        // and stops there instead of crossing the three-column threshold and turning the very pane
        // being dragged into a drawer.
        const bodyWidth = event.currentTarget?.parentElement?.getBoundingClientRect().width || 0;
        const detailCeiling = bodyWidth > 0 ? Math.floor(bodyWidth - navWidth - listFloor - 12) : 520;
        const move = (moveEvent) => {
          const delta = moveEvent.clientX - startX;
          if (side === "tree") setNavWidth(Math.max(180, Math.min(420, startWidth + delta)));
          else setDetailWidth(Math.max(240, Math.min(Math.min(520, detailCeiling), startWidth - delta)));
        };
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }, [navWidth, detailWidth]);

      // double-click to reset: a pane dragged past usefulness has no visible way back, and the stored width survives
      // restarts, so the handle itself answers "put it back the way it was".
      const resetPane = useCallback((side) => {
        if (side === "tree") setNavWidth(260);
        else setDetailWidth(320);
      }, []);

      // details card: the body is the frame — a card dragged past its edge is gone, and one wider than the
      // body covers the list it describes, so both gestures stay inside it.
      const frameOf = (element) => {
        const rect = element?.closest?.(".body")?.getBoundingClientRect?.();
        return rect && rect.width > 0 ? { width: rect.width, height: rect.height } : null;
      };
      const dragDetail = useCallback((event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const frame = frameOf(event.currentTarget);
        if (!frame) return;
        const startX = event.clientX;
        const startY = event.clientY;
        const start = {
          x: detailBox.x ?? Math.max(0, frame.width - detailBox.w - 12),
          y: detailBox.y ?? Math.max(0, frame.height - detailBox.h - 12),
        };
        // The card never leaves the body: its own size is the limit, so the right and bottom edges
        // stop it instead of letting it slide out with only a corner on screen.
        const reachX = Math.max(0, frame.width - detailBox.w);
        const reachY = Math.max(0, frame.height - detailBox.h);
        const move = (moveEvent) => {
          setDetailBox((box) => ({
            ...box,
            x: Math.min(Math.max(0, start.x + moveEvent.clientX - startX), reachX),
            y: Math.min(Math.max(0, start.y + moveEvent.clientY - startY), reachY),
          }));
        };
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }, [detailBox]);
      const resizeDetailCard = useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        const frame = frameOf(event.currentTarget);
        if (!frame) return;
        const startX = event.clientX;
        const startY = event.clientY;
        const startW = detailBox.w;
        const startH = detailBox.h;
        const origin = {
          x: detailBox.x ?? Math.max(0, frame.width - detailBox.w - 12),
          y: detailBox.y ?? Math.max(0, frame.height - detailBox.h - 12),
        };
        const move = (moveEvent) => {
          setDetailBox({
            x: origin.x,
            y: origin.y,
            w: Math.min(Math.max(280, startW + moveEvent.clientX - startX), Math.max(280, frame.width - origin.x)),
            h: Math.min(Math.max(220, startH + moveEvent.clientY - startY), Math.max(220, frame.height - origin.y)),
          });
        };
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }, [detailBox]);
      // switching: columns → cards keeps whatever was on screen, cards → columns hands the width back to
      // --detail-width. Both directions force the pane visible: the toggle asks to see the details.
      const toggleDetailMode = useCallback(() => {
        setShowDetail(true);
        setDetailMode((mode) => (mode === "float" ? "dock" : "float"));
      }, [setShowDetail]);
      const detailCardStyle =
        detailMode === "float"
          ? {
              left: detailBox.x === null ? undefined : `${detailBox.x}px`,
              top: detailBox.y === null ? undefined : `${detailBox.y}px`,
              right: detailBox.x === null ? "12px" : undefined,
              bottom: detailBox.x === null ? "12px" : undefined,
              width: `${detailBox.w}px`,
              height: `${detailBox.h}px`,
            }
          : null;

      // Every confirmation and prompt is a DSH dialog, rendered by one host at the end of the shell.
      // `dialogs.confirm()` resolves false when dismissed, so callers read like window.confirm.
      const dialogs = useDialogs();
      // True while a dialog is on screen, so global shortcuts stand down. The notes layer (update notes)
      // covers the panel the way a dialog does, and Escape (or Ctrl+Z, F2) belongs to whichever
      // surface is on top; it lives with the sidebar entry, so the panel asks it. The guide wins outright.
      dialogOpenRef.current = Boolean(dialogs.open) || notesLayer.open || guideLayer.open;
