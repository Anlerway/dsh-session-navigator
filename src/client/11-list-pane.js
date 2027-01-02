    // ── List pane ──────────────────────────────────────────────────────────

    // A node the list draws as a container row: a workspace, the user's own folder, a reference.
    // Fixed views are navigation, not rows.
        /**
     * @param {any} node
     * @returns {boolean}
     */
    function isListContainer(node) {
      return (
        Boolean(node) &&
        (node.type === "workspace" ||
          node.kind === "shortcut" ||
          (node.type === "folder" && node.kind === "folder" && !node.fixed))
      );
    }

    // Which sessions a search may answer with: the whole library, not the subtree you stand in —
    // a box asks "where is this?", never "what is at this level". the bin keeps its own rows: a
    // search that jumps out of the bin makes Clear impossible to aim at a subset.
        /**
     * @param {object} input
     * @param {string} input.needle lowercased, "" for none
     * @param {string} [input.place] "all" (default) or "here"
     * @param {string} input.scope
     * @param {string} input.trashScope
     * @param {object[]} input.own
     * @param {object[]} input.library
     * @returns {object[]}
     */
    function searchBaseSessions({ needle, place, scope, trashScope, own, library }) {
      if (!needle) return own;
      // current folder: the user asked the box to stay where they are. It
      // outranks everything below — including the bin, which this only ever
      // repeats, since the bin already answers with its own rows.
      if (place === "here") return own;
      if (scope === trashScope) return own;
      return library;
    }

    /**
     * Evidence rows for one floating-panel result. The session has already passed the panel's
     * visibility, place and filter rules; this only expands the enabled fields that matched it,
     * keeping a title, each matching tag, the note and the representative official content hit
     * separate. A match through an identifier, path or workspace still gets its plain session row.
     * @param {object} session
     * @param {string} query
     * @param {{ name?: boolean, tags?: boolean, note?: boolean, content?: boolean }} scopes
     * @param {object | null | undefined} hit the raw official hit for this session
     * @returns {object[]}
     */
    function listSearchEvidenceOf(session, query, scopes, hit) {
      const needle = String(query ?? '').trim().toLowerCase();
      if (!session || needle === '') return [];
      const scope = scopes ?? DEFAULT_SEARCH_SCOPES;
      const id = String(session.id ?? '');
      const key = 'search:' + id;
      const rawTitle = session.displayTitle ?? session.title ?? '';
      const title = String(rawTitle).trim() !== '' ? rawTitle : id;
      const base = {
        type: 'session', id, rowKey: key + ':name', title,
        dot: dotOf(session), archived: session.archived === true,
        workspaceTitle: String(session.workspaceTitle ?? ''),
      };
      const rows = [];
      if (scope.name && String(title).toLowerCase().includes(needle)) {
        rows.push({ ...base, rowKey: key + ':title' });
      }
      if (scope.tags || scope.note) {
        sidebarMetadataHitsOf(session, query).forEach((entry, index) => {
          if (entry.field === 'tags' && !scope.tags) return;
          if (entry.field === 'note' && !scope.note) return;
          rows.push({ ...base, ...entry, rowKey: key + ':meta:' + entry.field + ':' + index });
        });
      }
      if (scope.content) {
        const content = sidebarContentHitOf(hit, session, query);
        if (content) rows.push({ ...base, ...content, rowKey: key + ':content' });
      }
      return rows.length > 0 ? rows : [base];
    }

    // The container rows a list shows: which containers are candidates (a container's children, or
    // the whole tree in a result view), which match the box, and which hold a row about to be
    // drawn. A filter asks about sessions, so a folder answers by containing a match, never by name.
        /**
     * @param {object} input
     * @param {object | null | undefined} input.tree
     * @param {string} input.scope
     * @param {string} input.needle "" for none
     * @param {boolean} input.filterActive
     * @param {boolean} input.filterAll
     * @param {object[]} input.sessions
     * @param {boolean} [input.matchNames] false when names are out;
     * @param {boolean} [input.local] true for current folder;
     * @returns {object[]}
     */
    function listContainers({ tree, scope, needle, filterActive, filterAll, sessions, matchNames = true, local = false }) {
      // The bin lists sessions only: there is no container to navigate out of.
      if (scope === FIXED.trash) return [];
      const nodes = tree?.nodes ?? {};
      const childMap = tree?.children ?? {};
      // current folder keeps the candidates local even with a needle set: a search that promised to stay
      // here and then listed a folder from three levels down has broken its promise.
      const wide = !local && (Boolean(needle) || (filterActive && filterAll));
      const candidates = wide
        ? Object.values(nodes)
        : (childMap[scope] ?? []).map((id) => nodes[id]);
      // `session.home` is resolved host-side (R2): a membership test, not a second pass over the
      // placement rules.
      const homes = new Set();
      for (const session of sessions) if (session.home) homes.add(session.home);
      const holdsRow = (node) => {
        if (homes.size === 0) return false;
        const within = subtreeIds(node.id, nodes, childMap);
        for (const home of homes) if (within.has(home)) return true;
        return false;
      };
      return candidates.filter(isListContainer).filter((node) => {
        if (needle && matchNames) {
          const haystack = `${node.name ?? ""}\n${node.path ?? ""}`.toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        // content-only search has no name to test: the folder still earns its row when it holds one of
        // the rows, or the search would drop the folder holding the session it just found.
        if (needle && !matchNames) return holdsRow(node);
        if (!filterActive) return true;
        if (homes.size === 0) return false;
        const within = subtreeIds(node.id, nodes, childMap);
        for (const home of homes) if (within.has(home)) return true;
        return false;
      });
    }

    // all-sessions, cut into one band per workspace: the library is not one place, and a flat band made
    // the user read the workspace out of each row's subtitle. The caption is the name the tree draws
    // on the same node. Inside a container, searching or filtering keeps one plain band; ungrouped
    // sinks last, and a workspace the tree cannot order sorts after the rest by name.
        /**
     * @param {object[]} sessions
     * @param {object | null | undefined} tree
     * @returns {Array<{ key: string, title: string, icon: string, count: number, sessions: object[] }>}
     */
    function workspaceBands(sessions, tree) {
      /** @type {Map<string, object[]>} sessionId → rows, keyed by workspaceId ("" for none) */
      const buckets = new Map();
      for (const session of sessions) {
        const id = session.workspaceId ?? "";
        const bucket = buckets.get(id);
        if (bucket) bucket.push(session);
        else buckets.set(id, [session]);
      }
      // The tree's own order, walked the way the folder listing walks it: a workspace can sit inside a folder, so
      // reading only root's children would order those by name instead of by placement.
      /** @type {Map<string, number>} native workspaceId → position */
      const order = new Map();
      const walk = (id) => {
        const node = tree?.nodes?.[id];
        if (!node) return;
        if (node.type === "workspace") {
          const native = node.workspaceId ?? node.id;
          if (!order.has(native)) order.set(native, order.size);
          // A workspace's children are sessions: nothing below it is a band.
          return;
        }
        for (const child of tree?.children?.[id] ?? []) walk(child);
      };
      for (const id of tree?.children?.[FIXED.root] ?? []) walk(id);
      const UNKNOWN = Number.MAX_SAFE_INTEGER;
      const bands = [...buckets].map(([id, rows]) => ({
        key: id,
        // A session with no workspace and a workspace the tree already dropped are both "nowhere".
        title: id ? rows[0]?.workspaceTitle ?? id : T("common.ungrouped"),
        icon: id ? "monitor" : "chat",
        count: rows.length,
        sessions: rows,
      }));
      bands.sort((a, b) => {
        const rank = (band) => (band.key === "" ? UNKNOWN : order.get(band.key) ?? UNKNOWN - 1);
        const delta = rank(a) - rank(b);
        // Array#sort is stable, so the rows keep the sort the toolbar asked for;
        // the name only breaks ties between workspaces the tree cannot order.
        return delta !== 0 ? delta : a.title.localeCompare(b.title);
      });
      return bands;
    }

    // marquee: a box drag, the gesture every file manager has. The blank space starts it (pressing
    // there and never moving is "a click on nothing", which clears the selection); the geometry is
    // pure functions so it can be tested without a DOM, and `marqueeDrag` only touches what it is handed.

    /** Normalise two corners into a rectangle: dragging up-left is still a box. */
    function marqueeRect(x0, y0, x1, y1) {
      return {
        left: Math.min(x0, x1),
        top: Math.min(y0, y1),
        right: Math.max(x0, x1),
        bottom: Math.max(y0, y1),
      };
    }

    // The rows a box touches, in the order handed in. "Touches" is overlap, not containment: a box
    // from the first row to the third takes all three. A zero-area rectangle (a click) touches
    // nothing, which keeps a click from selecting the row its corner landed on.
    /** @param {{ left: number, top: number, right: number, bottom: number }} rect
     * @param {Array<{ id: string, left: number, top: number, right: number, bottom: number }>} boxes
     * @returns {string[]} */
    function marqueeIds(rect, boxes) {
      // A rectangle with no area is a click, not a box — answered here so "a click selects nothing"
      // holds for any geometry a drag could hand over.
      if (rect.right <= rect.left || rect.bottom <= rect.top) return [];
      const picked = [];
      for (const box of boxes) {
        if (box.right <= rect.left || box.left >= rect.right) continue;
        if (box.bottom <= rect.top || box.top >= rect.bottom) continue;
        picked.push(box.id);
      }
      return picked;
    }

    // Run one box drag: `pane` is the list the box lives in, `rect` the element it paints into,
    // `onPick` receives the ids under the box (null for a press that never became one), and
    // `canDragRow` asks the rows' own "would a press here start a drag?". Returns the teardown.
    /** @param {{ event: any, pane: any, rect: any, checked?: Set<string>, canDragRow?: (id: string) => boolean,
     * onPick: (ids: string[] | null) => void }} options @returns {() => void} */
    function marqueeDrag({ event, pane, rect, checked, canDragRow, onPick }) {
      const stop = () => {};
      // A press on a checkbox, a button or a resize strip belongs to that control.
      if (event?.target?.closest?.("button, input, textarea, .chk, .colrsz, .twist, a, label")) return stop;
      // drag needs the pick: a row that would drag keeps the gesture (the browser is already starting its
      // native drag and a box on top would fight for the pointer); a row that would not is surface.
      const pressed = event?.target?.closest?.(".row[data-id]")
        ?? event?.target?.closest?.(".se-sbtree-result[data-id]");
      const pressedId = pressed
        ? String(pressed.dataset?.id ?? pressed.getAttribute?.("data-id") ?? "")
        : "";
      if (pressedId && canDragRow?.(pressedId)) return stop;
      // Only the primary button draws a box: the secondary one belongs to the context menu.
      if (event?.button !== undefined && event.button !== 0) return stop;
      if (!pane || !rect || typeof onPick !== "function") return stop;
      event.preventDefault?.();
      // The pane's rectangle is read on every frame: a gesture outlives the layout it started in
      // (the wheel scrolls rows out from under the box, an ancestor can resize the pane), so a
      // press-time rectangle would draw and hit-test offset from the pointer.
      const paneBoxOf = () => pane.getBoundingClientRect();
      const body = pane.querySelector?.(".listbody") ?? pane;
      // Where the list stood when the box started; see the anchor in paint().
      const startScroll = { top: body.scrollTop ?? 0, left: body.scrollLeft ?? 0 };
      const schedule = typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (fn) => setTimeout(() => fn(0), 16);
      const unschedule = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout;
      // Ctrl / ⌘ adds the box to what was already checked; a plain drag replaces the set.
      const base = checked && (event.ctrlKey || event.metaKey) ? new Set(checked) : null;
      const startX = event.clientX;
      const startY = event.clientY;
      // Past the edge the list follows the pointer, so a box can reach rows scrolled out of sight.
      const edge = 24;
      let x = startX;
      let y = startY;
      let moved = false;
      let dirty = true;
      let frame = 0;
      let lastKey = "";

      // Rows move under a box that is not moving (wheel, scrollbar, edge scroll), so the gesture
      // repaints on scroll instead of waiting for the pointer to move again.
      const onScroll = () => {
        dirty = true;
      };
      body.addEventListener?.("scroll", onScroll, { passive: true });

      const paint = () => {
        const paneBox = paneBoxOf();
        // The anchor belongs to the *content*, not the screen: undoing the scroll delta puts the
        // press back onto the row it started on, so what the box gains by scrolling is the rows
        // that scrolled up under it — not the whole selection sliding down.
        const anchorX = startX - paneBox.left + (startScroll.left - (body.scrollLeft ?? 0));
        const anchorY = startY - paneBox.top + (startScroll.top - (body.scrollTop ?? 0));
        const box = marqueeRect(anchorX, anchorY, x - paneBox.left, y - paneBox.top);
        rect.style.display = moved ? "block" : "none";
        if (!moved) return;
        rect.style.left = box.left + "px";
        rect.style.top = box.top + "px";
        rect.style.width = Math.max(0, box.right - box.left) + "px";
        rect.style.height = Math.max(0, box.bottom - box.top) + "px";
        const boxes = [];
        for (const element of pane.querySelectorAll?.(".row[data-id], .se-sbtree-result[data-id]") ?? []) {
          // Only rows that own a checkbox join the set: a checked id nothing can act on would only
          // inflate "N selected".
          if (!element.querySelector?.(".chk")) continue;
          const rowBox = element.getBoundingClientRect();
          boxes.push({
            id: String(element.dataset?.id ?? element.getAttribute?.("data-id") ?? ""),
            left: rowBox.left - paneBox.left,
            top: rowBox.top - paneBox.top,
            right: rowBox.right - paneBox.left,
            bottom: rowBox.bottom - paneBox.top,
          });
        }
        const hits = marqueeIds(box, boxes);
        // Several evidence rows may belong to one session; the selection is still a set of ids.
        const next = [...new Set(base ? [...base, ...hits] : hits)];
        const key = next.join("\u0000");
        // The pointer moves every frame, the answer changes only at a row edge: comparing the set
        // keeps React out of the other 59 frames.
        if (key === lastKey) return;
        lastKey = key;
        onPick(next);
      };

      const tick = () => {
        frame = schedule(tick);
        const view = body.getBoundingClientRect?.();
        if (view && moved) {
          const overshoot = y < view.top + edge
            ? y - (view.top + edge)
            : y > view.bottom - edge
              ? y - (view.bottom - edge)
              : 0;
          if (overshoot) {
            const before = body.scrollTop ?? 0;
            body.scrollTop = before + (overshoot < 0 ? Math.max(overshoot, -28) : Math.min(overshoot, 28));
            if (body.scrollTop !== before) dirty = true;
          }
        }
        if (!dirty) return;
        dirty = false;
        paint();
      };

      const move = (moveEvent) => {
        x = moveEvent.clientX;
        y = moveEvent.clientY;
        if (!moved && Math.abs(x - startX) + Math.abs(y - startY) > 3) moved = true;
        dirty = true;
      };

      const teardown = () => {
        if (frame) unschedule(frame);
        frame = 0;
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", finish);
        body.removeEventListener?.("scroll", onScroll);
        pane.removeAttribute?.("data-marquee");
        rect.style.display = "none";
      };
      const finish = () => {
        teardown();
        // A press that never moved selected nothing — but only on the blank part. A press that
        // landed on a row is that row's own click, arriving right after: clearing here first turned
        // every Ctrl+click on an unticked row into "add this one, drop the rest".
        if (!moved && !pressedId) onPick(null);
      };

      pane.setAttribute?.("data-marquee", "1");
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", finish);
      frame = schedule(tick);
      // Handing back the teardown rather than the mouseup handler keeps "stopped early" from
      // looking like a click.
      return teardown;
    }

    // The search box holds its own draft and hands the needle to the panel once typing pauses
    // (110ms): calling the panel's `setQuery` per keystroke re-renders the tree, every row and the
    // detail pane before the next key arrives, while the text itself must never lag.
    function SearchInput({ inputRef, value, placeholder, onCommit }) {
      const [draft, setDraft] = useState(value);
      const timer = useRef(0);
      // A value that differs from the panel's came from outside the box (Escape, up one level, a new tab)
      // and must be adopted; a match is the echo of our own commit and must not interrupt typing.
      const committed = useRef(value);
      useEffect(() => {
        if (value === committed.current) return;
        committed.current = value;
        setDraft(value);
      }, [value]);
      useEffect(() => () => clearTimeout(timer.current), []);
      const commit = (next) => {
        clearTimeout(timer.current);
        timer.current = 0;
        if (next === committed.current) return;
        committed.current = next;
        onCommit(next);
      };
      // A pointer clear is one action, not a keystroke followed by the 110ms wait. It also cancels
      // a pending commit: otherwise that timer would put the old draft back into the results.
      const clear = () => {
        clearTimeout(timer.current);
        timer.current = 0;
        committed.current = "";
        setDraft("");
        onCommit("");
        // The button leaves the DOM with the text it belongs to; keep typing available in the box.
        const input = inputRef?.current;
        if (input && typeof input.focus === "function") input.focus();
      };
      return h(React.Fragment, null, h("input", {
        ref: inputRef,
        value: draft,
        placeholder,
        "aria-label": placeholder,
        onChange: (event) => {
          const next = event.target.value;
          setDraft(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => commit(next), 110);
        },
        onKeyDown: (event) => {
          // Enter is the user saying "I am done typing": filter now, not later.
          if (event.key === "Enter") {
            commit(event.target.value);
            return;
          }
          // Escape clears the box even with a commit pending: the panel closes on Escape but
          // ignores keys typed into a field, so the first press after typing would do nothing.
          if (event.key === "Escape" && (draft !== "" || committed.current !== "" || value !== "")) {
            event.preventDefault();
            clear();
          }
        },
      }), draft !== "" || value !== ""
        ? h("button", {
          type: "button",
          className: "se-searchclear",
          title: T("sidebar.clearSearch"),
          "aria-label": T("sidebar.clearSearch"),
          onClick: clear,
        }, h(Icon, { name: "x", size: 12 }))
        : null);
    }

    // Width of the list's own columns in the pane. The name column is the only flexible one:
    // it yields to the pane, down to 110px, while the stored widths stay put for a wider pane.
    const LIST_CHECK_WIDTH = 32;
    const LIST_ROW_PADDING = 12;
    const LIST_HEADER_CHROME = 32;
    const LIST_NAME_FLOOR = 110;

    // The name column's actual width. A drag freezes what it drew so growth in another column
    // is not cancelled by the automatic squeeze. Below the drag's starting pane width the
    // frozen width gives way pixel for pixel, still bounded by the normal fit and floor.
    // Another density never inherits the hold, and the list discards it when the mode changes.
    function fittedColumnName(preferred, paneWidth, otherColumns, hold, mode) {
      const fits = paneWidth > 0
        ? Math.max(
            LIST_NAME_FLOOR,
            Math.min(preferred, Math.floor(paneWidth - LIST_HEADER_CHROME - LIST_CHECK_WIDTH - LIST_ROW_PADDING - otherColumns)),
          )
        : preferred;
      if (!hold || hold.mode !== mode || !Number.isFinite(hold.width) || !Number.isFinite(hold.pane)) return fits;
      const shrunk = Math.max(0, hold.pane - paneWidth);
      return Math.max(fits, hold.width - shrunk);
    }

    /**
     * Container rows under the name / size orders keep the tree's own order. Under the time order
     * they follow the same newest-Session date their rightmost column prints: newest first for
     * descending (the default), oldest first for ascending. Equal dates keep the tree's filing.
     */
    function orderContainersByTime(nodes, timeOf, sortKey, sortDir) {
      if (sortKey !== "updated") return nodes;
      const direction = sortDir === "asc" ? 1 : -1;
      return nodes.slice().sort((left, right) => (timeOf(left) - timeOf(right)) * direction);
    }

    function ListPane(props) {
      const {
        sessions,
        sessionsById,
        tree,
        onRename,
        onOpenShortcut,
        scope,
        selected,
        onSelect,
        onCheck,
        onMarquee,
        // select-all is drawn here but Ctrl+A is claimed by the panel: the ids this pane drew go back
        // through this ref so the shortcut fills the same set.
        selectAllIdsRef,
        // select-all's chord, formatted by the panel: the pane draws the label, the panel knows the keymap.
        selectAllKey = "",
        checked,
        query,
        // search scope: which fields the box reads, plus the content hits that came back for this needle.
        searchScopes = DEFAULT_SEARCH_SCOPES,
        contentHits,
        contentPending,
        sortKey,
        sortDir,
        onSort,
        showArchived,
        // The filter dialog's state, reduced to what this pane asks: is any predicate set, and is it
        // about the whole library (scope=all) rather than this container.
        filterActive,
        filterAll,
        now,
        latestTimes,
        view,
        onOpenWorkspace,
        colWidths,
        onResizeColumn,
        listRef,
        collapsed,
        onToggleChildren,
        // group folding: which bands are folded, and the button that folds one.
        foldedBands = EMPTY_BANDS,
        onToggleBand,
        rename,
        onBeginRename,
        onRowContextMenu,
        onNodeContextMenu,
        clipboard,
        onDropSessions,
        // A session dropped on a folder *inside* a workspace is filed there (a placement), not
        // referenced: the row carries `accepts.session` and this is the call that writes it.
        onPlaceSessions,
        onDropNode,
        onDropShortcut,
        onCanAcceptNode,
        onOpenSession,
        // right-click on blank space: the container's own commands. The panel builds them, the pane
        // forwards the event.
        onBlankContextMenu,
        // One sentence per refused drop, in the same status bar the tree writes to.
        onHint,
      } = props;

      // group folding: every band caption is a button. The stored key carries the scope — the same session
      // band exists in every folder, and folding one must not fold the rest.
      const bandKey = (key) => scope + "\u0000" + key;
      const bandFolded = (key) => foldedBands.has(bandKey(key));
      const foldBand = (key) => onToggleBand?.(bandKey(key));

      const bodyRef = useRef(null);
      const paneRef = useRef(null);
      // marquee: the box the drag paints into.
      const selRectRef = useRef(null);
      const [colMode, setColMode] = useState("full");
      // pane width itself, not just its density: the stored column widths can outgrow the pane
      // (the side rail is the everyday case), and only the name column gives way — the stored widths stay.
      const [paneWidth, setPaneWidth] = useState(0);
      // Frozen name width for the current drag and the same-width drags after it; see fittedColumnName.
      const [nameHold, setNameHold] = useState(null);
      // Once the density changes its old gesture is spent: returning to the old density later must
      // not bring a stale overflow back.
      useEffect(() => {
        setNameHold((previous) => (previous && previous.mode !== colMode ? null : previous));
      }, [colMode]);
      const hasSelection = checked.size > 0;
      // visible-chunk loading: a few thousand sessions is ~58k elements and the panel rerenders on every
      // keystroke. A row outside the viewport is a placeholder one div tall, swapped for the real
      // row when it comes near — bands, counts, sorting and the check-set still see every session.
      const rowsMayDefer = typeof IntersectionObserver === "function";
      const [revealedIds, setRevealedIds] = useState(() => new Set());

      // multi-select drag: one drag carries the whole check-set, split into the sessions a workspace can take
      // and the containers that move as nodes, so a target acts on the half it accepts. The split
      // happens here because the pane knows both the tree and the session index.
      const dragSetOf = (id) => {
        const ids = checked.has(id) && checked.size > 1 ? [...checked] : [id];
        return splitDragIds(ids, { nodes: tree?.nodes, sessionsById });
      };

      // Density comes from the *list pane's* width, not the window's: the other panes are
      // resizable, so one viewport can need any of the three.
      useEffect(() => {
        const element = paneRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => {
          const width = element.getBoundingClientRect().width;
          setColMode(width >= 660 ? "full" : width >= 480 ? "mid" : "slim");
          setPaneWidth(width);
        });
        observer.observe(element);
        return () => observer.disconnect();
      }, []);

      // One observer per pane decides when a placeholder comes close enough to be built. The root
      // is the scrolling body and the 800px margin swaps a row a screen before it is visible, so
      // scrolling never shows a seam.
      const revealObserverRef = useRef(null);
      const watchedRef = useRef(null);
      useEffect(() => {
        if (!rowsMayDefer) return undefined;
        const observer = new IntersectionObserver(
          (entries) => {
            const ids = [];
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const id = entry.target.getAttribute("data-ph");
              if (id) ids.push(id);
            }
            if (ids.length === 0) return;
            setRevealedIds((prior) => {
              const next = new Set(prior);
              for (const id of ids) next.add(id);
              return next;
            });
          },
          { root: bodyRef.current, rootMargin: "800px 0px" },
        );
        revealObserverRef.current = observer;
        return () => {
          observer.disconnect();
          revealObserverRef.current = null;
          watchedRef.current = null;
        };
      }, []);

      // After every render, hand the observer the placeholders this render created and forget the
      // ones that left the document. Reading them off the DOM is deliberate: a callback ref's
      // identity changes per render, so React would reattach every placeholder on every keystroke.
      useEffect(() => {
        const observer = revealObserverRef.current;
        const body = bodyRef.current;
        if (!observer || !body) return;
        const watched = watchedRef.current ?? (watchedRef.current = new Set());
        for (const node of watched) {
          if (node.isConnected) continue;
          observer.unobserve(node);
          watched.delete(node);
        }
        for (const node of body.querySelectorAll("[data-ph]")) {
          if (watched.has(node)) continue;
          watched.add(node);
          observer.observe(node);
        }
      });

      // Name, tags and note are tested on the rows the pane holds. Content hits arrive from DSH's
      // index by session id, then follow the pane's existing folder and scope filtering untouched.
      const needle = query.trim().toLowerCase();
      const searching = needle !== "";
      const filtered = useMemo(() => {
        if (!needle) return sessions;
        return sessions.filter((session) => sessionMatchesQuery(session, needle, searchScopes, contentHits));
      }, [needle, sessions, searchScopes, contentHits]);

      const sorted = useMemo(
        () => filtered.slice().sort(compareBy(sortKey, sortDir === "asc" ? 1 : -1)),
        [filtered, sortKey, sortDir],
      );

      const pinned = sorted.filter((session) => session.pinned && !session.archived);
      const normal = sorted.filter((session) => !session.pinned && !session.archived);
      // show-archived is a view preference, not a deletion: with it off the rows are not
      // rendered, and the status bar still counts them so the user sees something is hidden.
      const archived = showArchived === false ? EMPTY_LIST : sorted.filter((session) => session.archived);

      // Containers above the sessions, split because they are different things: special folders (root /
      // ungrouped / pinned / todo — fixed views, no rename, no delete) and workspaces-and-folders (real containers
      // that can be renamed, checked and moved). Special folders hang inside root only, since repeating
      // them in every folder is noise; root itself is not a row (you already stand in it), the bin
      // lists trashed sessions only, and all-sessions is listed here because the root holds no session
      // rows of its own. A projected list (search, filter) shows results, and a fixed view is not one.
      const specialNodes =
        scope !== FIXED.root || needle || filterActive
          ? []
          : [FIXED.all, FIXED.ungrouped, FIXED.favorites, FIXED.todos]
              .map((id) => tree?.nodes?.[id])
              .filter(Boolean);

      // pinned / todo show their sessions as session rows, so a *session* shortcut must not also be
      // drawn as a shortcut row: one favorite would appear twice, as a pointer and as its target.
      const inShortcutScope = scope === FIXED.favorites || scope === FIXED.todos;
      // A pinned / todo member naming a folder or workspace is drawn as that container (glyph, name,
      // tag, no shortcut), so the row carries the target's fields and keeps only its own id: remove-from-pinned
      // deletes the shortcut and the original is untouched. A dead pointer is dropped, as the tree does.
      const asMember = (node) => {
        if (!inShortcutScope || node?.kind !== "shortcut") return node;
        const target = shortcutTarget(node, tree);
        if (!target) return null;
        return {
          ...target,
          id: node.id,
          mapped: {
            shortcutId: node.id,
            container: scope,
            kind: node.shortcutKind,
            openId: node.shortcutKind === "workspace" ? "w-" + node.targetId : node.targetId,
          },
        };
      };
      const containerNodes = listContainers({
        tree,
        scope,
        needle,
        // names off: the folder has to hold a matched row instead (see listContainers).
        matchNames: searchScopes.name,
        // the search location decides whether a folder from elsewhere may appear at all.
        local: searchScopes.place === "here",
        filterActive,
        filterAll,
        sessions,
      })
        .filter((node) => !(inShortcutScope && node.kind === "shortcut" && node.shortcutKind === "session"))
        .map(asMember)
        .filter(Boolean);
      const timeNodes = tree?.nodes ?? {};
      const sessionAtOf = (id) => {
        const session = sessionsById?.get?.(id) ?? sessions.find((item) => item.id === id) ?? null;
        return session ? activityAtOf(session) : 0;
      };
      const containerTimeOf = (node) => {
        if (!node || node.fixed === true) return 0;
        const mapped = node.mapped ?? null;
        return containerAt(mapped ? mapped.openId : node.id, timeNodes, latestTimes ?? new Map(), sessionAtOf);
      };
      // A container's date is its newest Session, so that is also what the updated sort orders by.
      // A shortcut follows the same time its row prints; fixed views have no time and stay outside.
      const orderedContainers = orderContainersByTime(containerNodes, containerTimeOf, sortKey, sortDir);

      // One nested entry: the row, or the placeholder that holds its place. A selected row and one
      // under an open editor are always real (a highlight or a caret cannot be drawn on a div that
      // is not there), as is everything without an IntersectionObserver.
      const rowOf = (entry) => {
        const id = entry.session.id;
        const editing = rename?.kind === "session" && rename.id === id && rename.surface !== "tree";
        if (searching && !editing) {
          const session = entry.session;
          const isSelected = selected === id;
          const isChecked = checked.has(id);
          const set = dragSetOf(id);
          const canDrag = rowDraggable({ selected: isSelected, checked: isChecked }) && session.trashed !== true;
          return listSearchEvidenceOf(session, query, searchScopes, contentHits?.[id]).map((result) =>
            h(SidebarSearchResult, {
              key: result.rowKey,
              result,
              query,
              activeId: selected,
              selected: isSelected,
              checked: isChecked,
              dataId: id,
              onCheck: onCheck ? () => onCheck(id) : undefined,
              onActivate: (_row, event) => {
                // The same press sequence picks then opens, but its key includes the evidence row:
                // picking a tag and then its body excerpt is two picks, never an accidental open.
                if (!session.trashed && countsAsDoublePress(result.rowKey)) {
                  onOpenSession?.(id);
                  return;
                }
                onSelect(id, event);
              },
              onDoubleClick: (event) => {
                event.preventDefault();
                event.stopPropagation();
              },
              onContextMenu: onRowContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!isSelected) onSelect(id, { preserve: true });
                    onRowContextMenu(event, session);
                  }
                : undefined,
              draggable: canDrag,
              onDragStart: canDrag
                ? (event) => {
                    const ids = set.sessions.length > 0 ? set.sessions : set.ids;
                    dragPayload = { kind: "session", id, ids: set.ids, sessions: set.sessions, nodes: set.nodes };
                    event.dataTransfer.setData(SESSION_DRAG_TYPE, JSON.stringify(ids));
                    event.dataTransfer.effectAllowed = "copyMove";
                  }
                : undefined,
              onDragEnd: canDrag ? () => { dragPayload = null; } : undefined,
            }),
          );
        }
        if (rowsMayDefer && !revealedIds.has(id) && selected !== id && !editing) {
          return h("div", { key: id, className: "rowph", "data-ph": id });
        }
        return h(SessionRow, {
          key: id,
          session: entry.session,
          selected: selected === id,
          checked: checked.has(id),
          onCheck,
          onSelect,
          now,
          depth: entry.depth,
          childCount: entry.childCount,
          collapsed: entry.collapsed,
          onToggleChildren,
          rename: editing ? rename : null,
          onBeginRename: onBeginRename ? (sessionId) => onBeginRename("session", sessionId, "list") : undefined,
          onRowContextMenu: onRowContextMenu
            ? (event, session) => onRowContextMenu(event, "session", session.id, session)
            : undefined,
          onOpenSession,
          clipboard,
          contentHit: contentHits?.[id] ?? null,
          dragSet: dragSetOf(id),
        });
      };

      // Subagent sessions follow their parent instead of sitting beside it.
      const rowsOf = (list) => nestSessions(list, collapsed).map(rowOf);

      // Rows for container nodes, wired to the right id space. A workspace row is also a drop target
      // (membership transfer or fork copy) through the same `onDropSessions` the paste uses; `highlight` is the browser's
      // own native cue, so no custom overlay is needed.
      const timeOfRow = (node) => {
        if (!node || node.fixed === true) return "";
        return formatWhen(containerTimeOf(node), now);
      };
      // A shortcut to a session points outside the tree; its evidence row still finds its live target.
      const containerSessionOf = (id) =>
        sessionsById?.get?.(id) ?? sessions.find((session) => session.id === id) ?? null;
      const containerRows = (nodes) =>
        nodes.map((node) => {
          const mapped = node.mapped ?? null;
          const time = timeOfRow(node);
          const isWorkspace = node.type === "workspace" && !mapped;
          // A shortcut's menu acts on the reference, a mapping reads as the container and acts on
          // the membership — ContainerRow uses the same rule, and the two must agree.
          const kind = mapped ? "mapping" : isWorkspace ? "workspace" : node.kind === "shortcut" ? "shortcut" : "folder";
          const isShortcut = kind === "shortcut";
          const entityId = isWorkspace ? node.workspaceId ?? node.id : node.id;
          // A workspace is always editable (the default one included); only a fixed view is not.
          // This is the list's copy of ContainerRow's rule: a disagreement renders the pencil, sets
          // the rename state and then refuses the editor — "clicked edit but no input appeared".
          const editable = mapped ? false : isWorkspace ? true : node.kind === "folder";
          const editingHere =
            editable &&
            (rename?.id === entityId || rename?.id === node.id) &&
            rename.kind === kind &&
            rename.surface !== "tree";
          if (searching && !editingHere) {
            const hasCheck = editable || isShortcut || Boolean(mapped);
            const isChecked = checked.has(node.id);
            const isSelected = selected === node.id || scope === node.id;
            const set = dragSetOf(node.id);
            const canDrag = (editable || isShortcut) && rowDraggable({ selected: isSelected, checked: isChecked });
            const targetSession =
              !mapped && node.kind === "shortcut" && node.shortcutKind === "session" ? containerSessionOf(node.targetId) : null;
            const targetNode = shortcutTarget(node, tree);
            const result = {
              type: "node",
              id: node.id,
              rowKey: "node:" + node.id,
              title: nodeLabel(node, tree, containerSessionOf),
              glyph: iconOfNode(node, tree),
              shortcut: !mapped && node.kind === "shortcut",
              shortcutKind: node.kind === "shortcut" ? node.shortcutKind : "",
              targetId: node.targetId ?? "",
              kind: node.kind ?? "folder",
              path: String(node.path ?? targetNode?.path ?? targetSession?.cwd ?? ""),
              archived: targetSession?.archived === true,
              dot: targetSession ? dotOf(targetSession) : "",
              workspaceTitle: targetSession ? String(targetSession.workspaceTitle ?? "") : "",
            };
            return h(SidebarSearchResult, {
              key: result.rowKey,
              result,
              query,
              activeId: selected,
              selected: isSelected,
              checked: isChecked,
              dataId: node.id,
              onCheck: hasCheck && onCheck ? () => onCheck(node.id) : undefined,
              onActivate: (_row, event) => {
                if (!countsAsDoublePress(result.rowKey)) {
                  onSelect(node.id, event);
                  return;
                }
                // A reference drawn as a session opens that session, not its original folder.
                if (targetSession && typeof onOpenSession === "function") {
                  onOpenSession(node.targetId);
                  return;
                }
                // A reference opens what it points at; its alias id is not a destination.
                if (!mapped && node.kind === "shortcut") {
                  if (typeof onOpenShortcut === "function") onOpenShortcut(node);
                  else onOpenWorkspace?.(node.id);
                  return;
                }
                onOpenWorkspace?.(mapped ? mapped.openId : node.id);
              },
              onDoubleClick: (event) => {
                event.preventDefault();
                event.stopPropagation();
              },
              onContextMenu:
                onNodeContextMenu && hasCheck
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!isSelected) onSelect(node.id, { preserve: true });
                      onNodeContextMenu(event, { kind, id: entityId, nodeId: node.id, node, surface: "list" });
                    }
                  : undefined,
              draggable: canDrag,
              onDragStart: canDrag
                ? (event) => {
                    dragPayload = { kind: "node", id: node.id, ids: set.ids, sessions: set.sessions, nodes: set.nodes };
                    event.dataTransfer.setData("text/plain", node.id);
                    event.dataTransfer.effectAllowed = "copyMove";
                  }
                : undefined,
              onDragEnd: canDrag ? () => { dragPayload = null; } : undefined,
            });
          }
          return h(ContainerRow, {
            key: node.id,
            node,
            tree,
            // A shortcut to a session points outside the tree; the row still finds it for a name.
            sessionOf: containerSessionOf,
            pinned: Boolean(tree?.pins?.[node.id]),
            // The badge belongs to the container the row stands for — a pointer has none of its own.
            count: tree?.counts?.[mapped ? mapped.openId : node.id] ?? 0,
            // The newest Session anywhere under it, in the same format as a Session row's date.
            time,
            // Selected means "picked in this list", which is what makes the detail pane describe
            // this container; the scope is only where the user stands.
            selected: selected === node.id || scope === node.id,
            checked: checked.has(node.id),
            onCheck,
            onSelect,
            onOpen: onOpenWorkspace,
            onOpenShortcut,
            // The rename state may carry either id space (native id here, `w-…` there); a mismatch
            // opens an editor the row refuses to draw.
            rename: editingHere ? rename : null,
            onBeginRename: onBeginRename && editable ? (id) => onBeginRename(kind, id, "list") : undefined,
            // The row's own editor commits through here: the panel stays the only writer of a name.
            onRename: onRename ? (renameKind, id, value) => onRename(renameKind, id, value) : undefined,
            // A shortcut is not editable but still needs its menu (jump to original / remove shortcut);
            // refusing the handler for every non-editable row leaves them dead on right-click.
            onNodeContextMenu:
              onNodeContextMenu && (editable || isShortcut || Boolean(mapped)) ? onNodeContextMenu : undefined,
            // `node.accepts.session` is the host's answer: a folder inside a workspace takes the rows
            // for filing, one outside every workspace takes nothing and offers a reference instead.
            dropTarget:
              isWorkspace && onDropSessions && node.workspaceId
                ? (ids, copy) => onDropSessions(ids, node.workspaceId, copy)
                : !isWorkspace && !mapped && node.accepts?.session && onPlaceSessions
                  ? (ids) => onPlaceSessions(ids, node.id)
                  : null,
            // A session dropped on a folder outside any workspace (or on pinned / todo) leaves a
            // reference: a session belongs to a workspace, so such a folder can only hold a pointer.
            onDropShortcut:
              onDropShortcut && !isWorkspace && !mapped && !node.accepts?.session
                ? (ids) => onDropShortcut(node.id, ids)
                : undefined,
            // Containers are drop targets too: a folder or workspace lands here through the same
            // `moveNodeTo` the tree uses, so both surfaces share one rule set.
            canAcceptNode: onCanAcceptNode && !mapped ? () => onCanAcceptNode(node.id) : undefined,
            onDropNode: onDropNode && !mapped ? (targetId, sourceIds) => onDropNode(targetId, sourceIds) : undefined,
            // One sentence per row per hover, in the status bar the panel already writes to.
            onRefuse: typeof onHint === "function" ? (message) => onHint(message) : undefined,
            // Same rule as a session row: dragging one ticked container takes the whole tick-set.
            dragSet: dragSetOf(node.id),
          });
        });

      // Group order: pinned, special folders, folders, workspaces, sessions, then archived sinks last. Workspaces and
      // folders stay separate — different objects, different owners — and folders come first as the
      // user's own containers (and what new-folder just made).
      const groups = [];
      // pinned is one band for sessions *and* containers: two pinned groups would make the user look
      // in two places for the same idea.
      const pinnedContainers = orderedContainers.filter((node) => tree?.pins?.[node.id]);
      const pinnedTotal = pinned.length + pinnedContainers.length;
      if (pinnedTotal > 0) {
        groups.push({
          key: "pinned",
          title: T("common.pin"),
          icon: "pin",
          count: pinnedTotal,
          rows: bandFolded("pinned") ? null : [...containerRows(pinnedContainers), ...rowsOf(pinned)],
        });
      }
      if (specialNodes.length > 0) {
        groups.push({
          key: "special",
          title: T("common.specialFolder"),
          icon: "star",
          count: specialNodes.length,
          rows: bandFolded("special") ? null : containerRows(specialNodes),
        });
      }
      // Searching lists workspaces and folders together under one caption (a query is about finding
      // a thing, not about its kind); a filter borrows the shape. Pinned containers are already in
      // pinned — repeating them would show one folder twice in one list.
      const unpinnedContainers = orderedContainers.filter((node) => !tree?.pins?.[node.id]);
      // A shortcut carries `type: "shortcut"`, so neither bucket below claims it, and a row no group
      // renders is "the new shortcut … shows nothing in the main list". References get their own band.
      const shortcuts = unpinnedContainers.filter((node) => node.kind === "shortcut");
      const workspaces = unpinnedContainers.filter((node) => node.type === "workspace");
      const folders = unpinnedContainers.filter((node) => node.type === "folder");
      if ((needle || filterActive) && containerNodes.length > 0) {
        groups.push({
          key: "found",
          title: needle ? T("list.foldersFound") : T("list.foldersMatchingFilter"),
          icon: needle ? "search" : "tag",
          count: containerNodes.length,
          rows: bandFolded("found") ? null : containerRows(orderedContainers),
        });
      } else {
        // folders first, then workspaces: the user's own containers where the eye lands first, DSH's
        // registry below them.
        if (folders.length > 0) {
          groups.push({
            key: "folders",
            title: T("common.folder"),
            icon: "folder",
            count: folders.length,
            rows: bandFolded("folders") ? null : containerRows(folders),
          });
        }
        if (shortcuts.length > 0) {
          groups.push({
            key: "shortcuts",
            title: T("common.shortcut"),
            icon: "shortcut",
            count: shortcuts.length,
            rows: bandFolded("shortcuts") ? null : containerRows(shortcuts),
          });
        }
        if (workspaces.length > 0) {
          groups.push({
            key: "workspaces",
            title: T("common.workspace"),
            icon: "monitor",
            count: workspaces.length,
            rows: bandFolded("workspaces") ? null : containerRows(workspaces),
          });
        }
      }
      // all-sessions is cut by workspace (see workspaceBands); anywhere else — inside a container, or
      // answering a search or a filter — the list is already about a place or a question.
      const byWorkspace = scope === FIXED.all && !needle && !filterActive;
      if (normal.length > 0) {
        if (byWorkspace) {
          for (const band of workspaceBands(normal, tree)) {
            groups.push({
              key: "ws:" + (band.key || "ungrouped"),
              title: band.title,
              icon: band.icon,
              count: band.count,
              rows: bandFolded("ws:" + (band.key || "ungrouped")) ? null : rowsOf(band.sessions),
            });
          }
        } else {
          groups.push({
            key: "normal",
            title: T("common.sessions"),
            icon: null,
            count: normal.length,
            rows: bandFolded("normal") ? null : rowsOf(normal),
          });
        }
      }
      if (archived.length > 0) {
        groups.push({
          key: "archived",
          title: T("list.archivedBottom"),
          icon: "archive",
          count: archived.length,
          rows: bandFolded("archived") ? null : rowsOf(archived),
        });
      }
      // A search is one ranked list, not a stack of bands: pinned or archived results must not jump
      // ahead of a folder, a title or a tag. Gather the rows the bands above built in their existing
      // order, then stably sort the evidence by kind so results of one kind keep that order.
      if (searching) {
        const rows = [];
        const gather = (entries) => {
          for (const entry of Array.isArray(entries) ? entries : [entries]) {
            if (Array.isArray(entry)) gather(entry);
            else if (entry) rows.push(entry);
          }
        };
        const pinnedContainers = orderedContainers.filter((node) => tree?.pins?.[node.id]);
        gather(containerRows(pinnedContainers));
        gather(rowsOf(pinned));
        gather(containerRows(orderedContainers.filter((node) => !tree?.pins?.[node.id])));
        gather(rowsOf(normal));
        gather(rowsOf(archived));
        const ranked = rows
          .map((row, index) => ({ row, index, priority: searchResultPriorityOf(row.props?.result) }))
          .sort((left, right) => left.priority - right.priority || left.index - right.index)
          .map((entry) => entry.row);
        groups.splice(0, groups.length, {
          key: "found",
          title: T("sidebar.searchResults"),
          icon: "search",
          count: ranked.length,
          // The one band folds as a whole; a folded search costs no evidence rows.
          rows: bandFolded("found") ? null : ranked,
        });
      }
      // Pane width: the stored column widths are dragged by hand and need not fit the
      // pane now — in the side rail the full widths make a row wider than the view, and
      // horizontal scroll leaves the header still while rows move. The name column yields (floor 110; checkbox 32, row padding 12, header sides 32 are fixed).
      const otherColumns =
        colMode === "slim"
          ? colWidths.updated
          : colMode === "mid"
            ? colWidths.tags + colWidths.updated + colWidths.size
            : colWidths.tags + colWidths.note + colWidths.updated + colWidths.size + colWidths.status;
      const usedName = fittedColumnName(colWidths.name, paneWidth, otherColumns, nameHold, colMode);
      const style = {
        "--w-name": `${usedName}px`,
        "--w-tags": `${colWidths.tags}px`,
        "--w-note": `${colWidths.note}px`,
        "--w-date": `${colWidths.updated}px`,
        "--w-size": `${colWidths.size}px`,
        "--w-status": `${colWidths.status}px`,
      };
      // A drag starts from what is on screen, not from a stored width the pane squeezed away.
      // The name is frozen for the gesture (and while the pane stays this wide), so growing another
      // column moves its own separator with the pointer instead of being cancelled by name shrinkage.
      const beginColumnResize = (event, key) => {
        setNameHold({ width: usedName, pane: paneWidth, mode: colMode });
        onResizeColumn?.(event, key, {
          startWidth: key === "name" ? usedName : colWidths[key] ?? 100,
          onNameWidth: key === "name" ? (width) => setNameHold((previous) => (previous ? { ...previous, width } : previous)) : undefined,
        });
      };

      // select-all speaks for exactly the rows this view lists (what filter and search left on screen), and
      // those rows include containers: a box that filled sessions and skipped the folders above them
      // made the user tick each by hand. Three states, so a half-filled list says so; the ids go
      // back through the ref, which is how Ctrl+A fills the same set. Only folders / workspaces / pinned
      // draw a box — a special folder is fixed, and the bin in the set would be a target for delete.
      const boxed = (node) => node.kind === "folder" || node.kind === "workspace" || node.kind === "shortcut";
      const drawn = [...pinned, ...normal, ...archived];
      const headIds = [...containerNodes.filter(boxed).map((node) => node.id), ...drawn.map((session) => session.id)];
      if (selectAllIdsRef) selectAllIdsRef.current = headIds;
      const allChecked = headIds.length > 0 && headIds.every((id) => checked.has(id));
      const someChecked = !allChecked && headIds.some((id) => checked.has(id));
      const selectAllLabel = allChecked
        ? T("list.deselectAll", [selectAllKey])
        : T("list.selectAll", [selectAllKey]);

      return h(
        "main",
        { className: "pane-list" + (searching ? " is-search-results" : ""), id: "se-listpane", style, ref: paneRef, "data-cw": colMode },
        h(
          "div",
          { className: "listhead", ref: listRef },
          h(
            "div",
            { className: "lh col-check" },
            h(
              "span",
              {
                className: "chk" + (allChecked ? " on" : "") + (someChecked ? " part" : ""),
                role: "checkbox",
                tabIndex: 0,
                "aria-checked": allChecked ? "true" : someChecked ? "mixed" : "false",
                "aria-label": T("list.selectAll", [selectAllKey]),
                title: selectAllLabel,
                // A press that never moved is a click on the header: it fills the
                // set, or empties it when everything was already in it.
                onClick: () => onCheck(allChecked ? null : "all", "toggle", headIds),
                onKeyDown: (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onCheck(allChecked ? null : "all", "toggle", headIds);
                },
              },
              allChecked ? h(Icon, { name: "check", size: 10 }) : null,
            ),
          ),
          COL_ORDER.map((key) => {
            const column = COLUMNS[key];
            const sortedCol = sortKey === key;
            return h(
              "div",
              {
                key,
                className: "lh " + column.cls + (sortedCol ? " sorted" : ""),
                "data-col": key,
                // The resize strip stops the click itself, so a press on it never
                // reaches the sort handler underneath.
                onClick: () => onSort(key),
              },
              h("span", { className: "lhlabel" }, column.label),
              h("span", { className: "sortdot", "aria-hidden": "true" }, "▼"),
              h("span", {
                className: "colrsz",
                "data-cw": key,
                title: T("list.dragResizeColumn"),
                onMouseDown: (event) => beginColumnResize(event, key),
              }),
            );
          }),
          h("div", { className: "lh col-fill" }),
        ),
        // The box itself: an absolutely placed rectangle the drag paints in
        // place instead of re-rendering the list on every frame.
        h("div", { className: "selrect", ref: selRectRef, "aria-hidden": "true" }),
        h(
          "div",
          {
            className: "listbody" + (hasSelection ? " has-sel" : ""),
            ref: bodyRef,
            // marquee starts on the space between rows and on any row not picked; a press on a
            // picked row belongs to its own drag, one on a control inside it to that control.
            onMouseDown: onMarquee
              ? (event) => onMarquee(event, paneRef.current, selRectRef.current)
              : undefined,
            // Rows stop their own contextmenu, so this fires on the space between them, on a band
            // caption or on the empty state — exactly what blank space means here.
            onContextMenu: onBlankContextMenu
              ? (event) => {
                  event.preventDefault();
                  onBlankContextMenu(event);
                }
              : undefined,
          },
          groups.length === 0
            ? h(Empty, {
                icon: scope === FIXED.trash ? "trash" : "folder",
                title: needle
                  ? contentPending
                    ? T("list.officialContentIndexing")
                    : T("list.nothingMatches")
                  : filterActive
                    ? T("list.nothingFitsFilters")
                    : scope === FIXED.trash
                      ? T("list.trashEmpty")
                      : T("list.nothingYet"),
                hint: needle
                  ? contentPending
                    ? T("list.officialContentResultsWhileIndexing")
                    : T("list.tryAnotherKeywordClearSearchBox")
                  : filterActive
                    ? T("list.loosenClearFilterSeeContainerHolds")
                    : T("list.groupSessionsNewFolderDragWorkspace"),
              })
            : groups.map((group) => {
                const folded = bandFolded(group.key);
                return h(
                  "div",
                  { key: group.key },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "grp" + (folded ? " folded" : ""),
                      // The caption *is* the control and says its state out loud: a chevron next to
                      // a bare word is a guess.
                      "aria-expanded": folded ? "false" : "true",
                      title: folded ? T("list.expandGroup") : T("list.collapseGroup"),
                      onClick: () => foldBand(group.key),
                    },
                    h("span", { className: "gcaret" }, h(Icon, { name: folded ? "chevright" : "chevdown", size: 12 })),
                    group.icon ? h(Icon, { name: group.icon, size: 12 }) : null,
                    h("span", { className: "gtitle" }, group.title),
                    h("span", { className: "gcount" }, formatCount(group.count)),
                  ),
                  // A folded band builds no rows: collapsing a 500-row list must not cost what
                  // showing it does.
                  folded ? null : group.rows,
                );
              }),
        ),
      );
    }
