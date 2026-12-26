    // ── sessions strip ─────────────────────────────────────────────────────
    // Switching sessions is the one thing this plugin did not shorten: 100+ sessions mean left rail → workspace →
    // row, or the explorer's tree. The strip is the browser's answer — sessions as tabs, one click each — drawn in
    // DSH's own conversation header. Once that header has a title, the strip takes row one and the title row and
    // view tabs move below it; a blank Session keeps the strip inline without reserving an empty row. Two ways to
    // fill the row: `recent` lists the sessions used last, `opened` the ones this window opened, each with its own
    // close button.

    // The head destructures only the hooks the original panel used; the menu measures before paint when the host
    // exposes that hook, and degrades to the passive effect in a minimal renderer.
    const useStripLayoutEffect = React.useLayoutEffect ?? useEffect;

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

    const STRIP_TAB_MENU = "se-recent-menu";
    const STRIP_DRAG_THRESHOLD = 5;
    const STRIP_DRAG_SETTLE_MS = 180;
    const STRIP_DRAG_EDGE = 32;
    const STRIP_DRAG_MIN_SCROLL = 2;
    const STRIP_DRAG_MAX_SCROLL = 16;
    const STRIP_DRAG_BODY_CLASS = "se-rtab-dragging";

    /** The row after carrying `id` beside `targetId`. Null means the order would not change; the stored row is
     * never touched here, so a dragover can preview the gesture without committing it. */
    function moveStripTabIds(ids, id, targetId, after) {
      const from = ids.indexOf(id);
      const target = ids.indexOf(targetId);
      if (from < 0 || target < 0 || from === target) return null;
      const next = ids.slice();
      next.splice(from, 1);
      next.splice(next.indexOf(targetId) + (after === true ? 1 : 0), 0, id);
      return next.every((value, index) => value === ids[index]) ? null : next;
    }

    /** The row after lifting `id` out and putting it back at insertion index `slot` among the remaining tabs.
     * Returning null for the slot the tab already occupies keeps a release in place from publishing a change. */
    function moveStripTabTo(ids, id, slot) {
      const from = ids.indexOf(id);
      if (from < 0) return null;
      const rest = ids.filter((_, index) => index !== from);
      const at = Math.max(0, Math.min(rest.length, Math.trunc(Number(slot) || 0)));
      rest.splice(at, 0, id);
      return rest.every((value, index) => value === ids[index]) ? null : rest;
    }

    /** Which original tab position a neighbour occupies while `source` is lifted to `slot`. The source itself is
     * left out of the count: dragging right sends the crossed tabs one slot left, dragging left sends them right. */
    function stripDragTargetIndex(index, source, slot) {
      if (index === source) return index;
      const reduced = index < source ? index : index - 1;
      return reduced >= slot ? reduced + 1 : reduced;
    }

    /** The insertion slot under a pointer. Only the other tabs' midpoints vote, so crossing one flips the preview
     * once and the source never votes against itself. `rects` are in the dragged tab's original order. */
    function stripDropSlot(rects, source, pointerX) {
      if (!Array.isArray(rects) || rects.length < 2) return 0;
      let slot = 0;
      for (let index = 0; index < rects.length; index += 1) {
        if (index === source) continue;
        const rect = rects[index];
        if (pointerX >= rect.left + rect.width / 2) slot += 1;
      }
      return slot;
    }

    /** Put a new order of the visible tabs back into the complete opened store. Hidden/stale ids and sessions
     * that arrived during the gesture keep their places; only the slots held by the snapshotted visible tabs are
     * filled with their new order. */
    function mergeStripVisibleOrder(allIds, before, after) {
      const visible = new Set(before);
      const live = new Set(allIds);
      const incoming = after.filter((id) => visible.has(id) && live.has(id));
      let cursor = 0;
      return allIds.map((id) => visible.has(id) && live.has(id) && cursor < incoming.length ? incoming[cursor++] : id);
    }

    /** A plain geometry snapshot; DOMRect fields are read eagerly because some hosts hand out live objects. */
    function stripRectOf(node) {
      const rect = node?.getBoundingClientRect?.();
      if (!rect) return null;
      const left = Number(rect.left) || 0;
      const top = Number(rect.top) || 0;
      const width = Math.max(0, Number(rect.width) || 0);
      const height = Math.max(0, Number(rect.height) || 0);
      return { left, top, width, height, right: left + width, bottom: top + height };
    }

    /** Stop a possibly running edge-scroll loop without touching the gesture's state. */
    function stopStripDragScroll(gesture) {
      if (gesture.scrollRaf !== null && gesture.scrollRaf !== undefined) gesture.view?.cancelAnimationFrame?.(gesture.scrollRaf);
      gesture.scrollRaf = null;
    }

    /** Drop every document-level hook of a gesture. Called after a settle, on cancellation, mode change or unmount. */
    function disposeStripGesture(gesture) {
      if (!gesture) return;
      gesture.detach?.();
      gesture.detach = null;
      stopStripDragScroll(gesture);
      if (gesture.timer !== null && gesture.timer !== undefined) clearTimeout(gesture.timer);
      gesture.timer = null;
      gesture.body?.classList?.remove(STRIP_DRAG_BODY_CLASS);
    }

    /** Which tabs a close command on `anchorId` forgets. The anchor always stays: it is the tab the menu was
     * opened on and, when the current session is among the targets, the one the host opens next. */
    function stripCloseTargets(anchorId, scope, ids = openedTabs.ids) {
      const at = ids.indexOf(anchorId);
      if (at < 0) return [];
      if (scope === "others") return ids.filter((id) => id !== anchorId);
      if (scope === "left") return ids.slice(0, at);
      if (scope === "right") return ids.slice(at + 1);
      return [];
    }

    /** A context menu at a pointer, nudged so its measured box stays inside the viewport. It opens to the
     * right/below the pointer, flipping left/above when that edge has more room. */
    function stripMenuPosition(x, y, viewport, size) {
      const gap = 8;
      const width = Math.max(0, Number(size?.width) || 0);
      const height = Math.max(0, Number(size?.height) || 0);
      const viewWidth = Math.max(0, Number(viewport?.width) || 0);
      const viewHeight = Math.max(0, Number(viewport?.height) || 0);
      const pointerX = Number.isFinite(x) ? x : gap;
      const pointerY = Number.isFinite(y) ? y : gap;
      let left = pointerX;
      if (left + width > viewWidth - gap) left = pointerX - width;
      left = Math.max(gap, Math.min(left, viewWidth - gap - width));
      let top = pointerY;
      if (top + height > viewHeight - gap) top = pointerY - height;
      top = Math.max(gap, Math.min(top, viewHeight - gap - height));
      return { left, top };
    }

    /** The sessions this window opened, left to right in the order they were opened — the strip's `opened`
     * mode. Module state, not storage: a restart starts with an empty row, the way a browser without session
     * restore does, and nothing about the list is worth a settings write. `version` is bumped by every edit,
     * so the strip redraws without waiting for the host's hooks to publish a change. `current` is the session
     * the row last saw on screen: switching back to a closed tab re-opens it, closing the tab you are on does
     * not, and rearranging or closing neighbours never switches the session on screen. */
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
      /** Move one tab before or after another. `current` stays put, so returning to a tab never appends it
       * again, and a drop that would recreate the existing order is ignored without notifying anyone. */
      move(id, targetId, after = false) {
        const next = moveStripTabIds(openedTabs.ids, id, targetId, after);
        if (!next) return false;
        openedTabs.ids = next;
        openedTabs.bump();
        return true;
      },
      /** Commit a lifted tab's new visible order in one publication. */
      rearrange(before, after) {
        const next = mergeStripVisibleOrder(openedTabs.ids, before, after);
        if (next.every((value, index) => value === openedTabs.ids[index])) return false;
        openedTabs.ids = next;
        openedTabs.bump();
        return true;
      },
    };

    /** Close the tabs a context-menu command targets. The anchor stays. When the session on screen is one of
     * the tabs going away, open the anchor first: if the host refuses, none of the row is changed. A closed
     * tab is only forgotten by this shortcut list; its session is untouched.
     * @param {string} anchorId the tab the menu was opened on
     * @param {"others" | "left" | "right"} scope which side of the anchor to forget
     * @param {string | null} currentId the session on screen
     * @returns {string[]} the ids forgotten, empty when the command changed nothing */
    function closeOpenedTabs(anchorId, scope, currentId) {
      const targets = stripCloseTargets(anchorId, scope);
      if (!targets.length) return [];
      if (currentId !== null && currentId !== undefined && targets.includes(currentId) && !openSessionFromStrip(anchorId)) return [];
      const remove = new Set(targets);
      openedTabs.ids = openedTabs.ids.filter((id) => !remove.has(id));
      openedTabs.bump();
      return targets;
    }

    /** Move an opened tab beside another; returns false when the drop would leave the row unchanged. @param {string} id the tab dragged @param {string} targetId the tab it was dropped on @param {boolean} [after] drop on the right/later half */
    function moveOpenedTab(id, targetId, after = false) {
      return openedTabs.move(id, targetId, after);
    }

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
      // Open the neighbour first: if the host refuses, the tab being closed is still the only way back to
      // the session on screen, so it must stay.
      if (id === currentId) {
        if (!neighbour || !openSessionFromStrip(neighbour)) return null;
      }
      openedTabs.close(id);
      return id === currentId ? neighbour : null;
    }

    /** What a tab's dot reports: a session waiting on a person outranks a running turn, which outranks a
     * finished turn nobody has opened, which outranks idle — DSH's own ladder (see `statusOf`). The strip
     * invents no state of its own. Only running and pending are coloured alerts; finished-unread is kept as
     * `done` for state parity but draws neutral grey, because the session is idle until somebody opens it.
     * @param {any} session
     * @param {Map<string, { running?: boolean, pendingInteraction?: unknown, completionUnread?: boolean }> | null} statuses DSH's live snapshot
     * @returns {"" | "running" | "pending" | "done"} */
    function stripStateOf(session, statuses) {
      const entry = statuses?.get(session.id) ?? null;
      if (pendingKindOf(entry?.pendingInteraction)) return "pending";
      const running = entry ? entry.running === true : session.running === true;
      if (running) return "running";
      // A finished turn nobody has opened is done and unread, but still idle: it stays grey and steady, never
      // blinking or green. Nothing is waiting on the person and no work is in flight.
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
        const openableIds = new Set(openable.map((session) => session.id));
        // A tab whose session was deleted or archived leaves on its own: the row is a shortcut, and a
        // shortcut to nothing is a lie. A blank session stays: it can still be switched back to, and dropping it
        // the moment another session takes the screen would leave the new conversation with no tab to return to.
        openedTabs.ids = openedTabs.ids.filter((id) => openableIds.has(id));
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

    /** One tab: the dot marks the session on screen, and — while a turn runs or a person is being waited on —
     * pulses in the state's own colour; an unopened finished turn and an ordinary idle tab stay neutral grey.
     * The label is the session's title, and in `opened` mode a
     * close button forgets the tab — never the session, which stays exactly where it was.
     * The tab and its close button are siblings, not nested: a button inside a button is invalid HTML and a
     * press on one would fire both. `onClose` is null when the row has no other tab to fall back to.
     * While it is there the item wears `has-close`, which is what lets the stylesheet lay the × over the chip
     * instead of beside it (assets/panel.css, `.se-recent-item.has-close`).
     * In opened mode a sixth `arrange` argument supplies the pointer-down, activation and context-menu bindings;
     * the chip, not the item or its ×, starts a drag so a press on close still only closes. Without it a tab
     * renders exactly as before, which is also what recent mode (a read-only ranking) uses.
     * When `onClose` is present a middle click on the chip closes the tab just like its ×; the `auxclick`
     * default is prevented so the browser does not start autoscroll on the same press.
     * @param {"" | "running" | "pending" | "done"} state the dot's answer, from `stripStateOf` */
    function stripTab(t, session, currentId, state, onClose, arrange = null) {
      const current = session.id === currentId;
      const label = session.title || t("stripUntitled");
      const tab = h(
        "button",
        {
          type: "button",
          className: "se-recent-tab" + (current ? " is-current" : "") + (state ? " is-" + state : ""),
          title: label,
          "aria-current": current ? "true" : undefined,
          onClick: arrange?.onClick ?? (() => openSessionFromStrip(session.id)),
          onPointerDown: arrange?.onPointerDown,
          onAuxClick: onClose
            ? (event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose();
              }
            : undefined,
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
      const item = {
        key: session.id,
        className: "se-recent-item" + (close ? " has-close" : "") + (arrange?.itemClassName ?? ""),
      };
      if (arrange) {
        item["data-se-tab-id"] = session.id;
        item.onContextMenu = arrange.onContextMenu;
        if (arrange.style) item.style = arrange.style;
      }
      return h("span", item, tab, ...(close ? [close] : []));
    }

    /** The strip itself: a row of tabs over the host's live session list. Closing, renaming or archiving a
     * session arrives through the hooks and the row redraws. Only opened mode is rearrangeable: it is the list
     * the person curates. Recent mode is a ranking by last use, so it takes neither drag nor close commands.
     * @param {any} props slot props */
    function RecentStrip(props) {
      const t = slotT(props);
      const prefs = useSyncExternalStore(stripPrefs.subscribe, stripPrefs.snapshot, stripPrefs.snapshot);
      // A close or a move is a change the host's hooks cannot announce, so the strip listens to its own row too.
      useSyncExternalStore(openedTabs.subscribe, openedTabs.snapshot, openedTabs.snapshot);
      const list = typeof props?.useSessions === "function" ? props.useSessions((state) => state) : null;
      const workspaces = typeof props?.useWorkspaces === "function" ? props.useWorkspaces((state) => state) : null;
      useEffect(() => {
        void refreshStripPrefs();
      }, []);
      const statuses = useDshSessionStatus();
      const { rows, currentId } = stripRows(list, workspaces, prefs);
      const enabled = prefs.enabled === true && rows.length > 0;
      const opened = enabled && prefs.mode === "opened";
      const [drag, setDrag] = useState(null);
      const dragRef = useRef(null);
      const [menu, setMenu] = useState(null);
      const menuRef = useRef(null);
      const stripRef = useRef(null);
      const ghostRef = useRef(null);
      const suppressClickRef = useRef(false);
      const suppressTimerRef = useRef(null);
      const menuActive = opened && menu !== null;
      const menuId = menuActive && rows.some((session) => session.id === menu.id) ? menu.id : null;

      /** Close the popup. A keyboard dismissal or a chosen command returns focus to the tab it describes. */
      const closeStripMenu = (restoreFocus) => {
        setMenu(null);
        if (!restoreFocus || !menuId) return;
        // The id sits on the item (the drag/drop box); focus belongs on the button inside it.
        const items = stripRef.current?.querySelectorAll?.("[data-se-tab-id]") ?? [];
        for (const item of Array.from(items)) {
          if (item.getAttribute?.("data-se-tab-id") === menuId) {
            const tab = item.querySelector?.(".se-recent-tab") ?? item;
            tab.focus?.({ preventScroll: true });
            break;
          }
        }
      };

      // Closing the menu with Escape, another pointer press, a scroll or a resize keeps it from floating over
      // content it no longer describes. Arrow keys walk only the enabled commands, skipping the unavailable side.
      useEffect(() => {
        if (!menuActive) return undefined;
        if (!menuId) {
          setMenu(null);
          return undefined;
        }
        const onKeyDown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault?.();
            event.stopPropagation?.();
            closeStripMenu(true);
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const items = Array.from(menuRef.current?.querySelectorAll?.('[role="menuitem"]:not(:disabled)') ?? []);
          if (!items.length) return;
          event.preventDefault?.();
          event.stopPropagation?.();
          const at = items.indexOf(document.activeElement);
          let next = 0;
          if (event.key === "End") next = items.length - 1;
          else if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
          else if (event.key === "ArrowUp") next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
          items[next].focus?.({ preventScroll: true });
        };
        const onPointerDown = (event) => {
          if (menuRef.current?.contains?.(event.target)) return;
          closeStripMenu(false);
        };
        const dismiss = () => closeStripMenu(false);
        document.addEventListener("keydown", onKeyDown, true);
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("scroll", dismiss, true);
        window.addEventListener("resize", dismiss);
        window.addEventListener("blur", dismiss);
        const first = menuRef.current?.querySelector?.('[role="menuitem"]:not(:disabled)');
        first?.focus?.({ preventScroll: true });
        return () => {
          document.removeEventListener("keydown", onKeyDown, true);
          document.removeEventListener("pointerdown", onPointerDown, true);
          document.removeEventListener("scroll", dismiss, true);
          window.removeEventListener("resize", dismiss);
          window.removeEventListener("blur", dismiss);
        };
      }, [menuActive, menuId]);

      // The first render only knows an estimate; once the portal is in the document its real box decides
      // whether the menu stays below/right of the pointer or flips. Re-measuring only when the pointer moves
      // keeps this from looping on its own size update.
      useStripLayoutEffect(() => {
        if (!menuId || !menu) return;
        const rect = menuRef.current?.getBoundingClientRect?.();
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
        if (menu.width === rect.width && menu.height === rect.height) return;
        setMenu((previous) => previous && previous.id === menu.id && previous.x === menu.x && previous.y === menu.y
          ? { ...previous, width: rect.width, height: rect.height }
          : previous);
      }, [menuId, menu?.id, menu?.x, menu?.y, menu?.width, menu?.height]);

      const clearClickSuppression = () => {
        if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
      };

      // A menu or a drag gesture belongs to the live opened row. Turning the strip off or switching to
      // recent mode drops both, together with every document hook and the ghost, so nothing can linger.
      useEffect(() => {
        if (opened) return;
        const active = dragRef.current;
        dragRef.current = null;
        disposeStripGesture(active);
        if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
        if (drag !== null) setDrag(null);
        if (menu !== null) setMenu(null);
      }, [opened, drag, menu]);

      useEffect(() => () => {
        const active = dragRef.current;
        dragRef.current = null;
        disposeStripGesture(active);
        if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
      }, []);

      // Off draws nothing at all, not an empty row: a header that keeps a gap reads as a bug.
      if (!enabled) return null;

      const armClickSuppression = () => {
        suppressClickRef.current = true;
        if (suppressTimerRef.current !== null) clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = setTimeout(() => {
          suppressTimerRef.current = null;
          suppressClickRef.current = false;
        }, 0);
      };

      // A release after a real drag is followed by a click on whatever is under the pointer. That click is
      // the tail of the gesture, not a request to open or close a session.
      const activateStripTab = (id) => {
        if (suppressClickRef.current) {
          clearClickSuppression();
          return;
        }
        openSessionFromStrip(id);
      };

      const syncStripGhost = (gesture) => {
        gesture.dx = gesture.pointerX - gesture.offsetX - gesture.tabRect.left;
        gesture.dy = gesture.pointerY - gesture.offsetY - gesture.tabRect.top;
        const node = ghostRef.current;
        if (node?.style) node.style.transform = "translate3d(" + gesture.dx + "px, " + gesture.dy + "px, 0) scale(1.025)";
      };

      const slotAtPointer = (gesture) => {
        const scrolled = (Number(gesture.strip?.scrollLeft) || 0) - gesture.startScrollLeft;
        const shifted = gesture.rects.map((rect) => ({ left: rect.left - scrolled, width: rect.width }));
        return stripDropSlot(shifted, gesture.sourceIndex, gesture.pointerX);
      };

      const refreshDragSlot = (gesture) => {
        const slot = slotAtPointer(gesture);
        gesture.slot = slot;
        setDrag((previous) => previous && previous.id === gesture.id && previous.phase === "dragging"
          && (previous.slot !== slot || previous.dx !== gesture.dx || previous.dy !== gesture.dy)
          ? { ...previous, slot, dx: gesture.dx, dy: gesture.dy }
          : previous);
      };

      // Near either end of a scrollable strip the ghost stays under the pointer while the row scrolls beneath
      // it. One rAF loop per gesture; slot edges and the ghost footprint keep following the scrolled boxes.
      const scrollStripDuringDrag = (gesture) => {
        const raf = gesture.view?.requestAnimationFrame;
        if (gesture.scrollRaf !== null || typeof raf !== "function") return;
        const strip = gesture.strip;
        const max = Math.max(0, (Number(strip?.scrollWidth) || 0) - (Number(strip?.clientWidth) || 0));
        if (max <= 0) return;
        if (!(gesture.pointerX < gesture.stripRect.left + STRIP_DRAG_EDGE || gesture.pointerX > gesture.stripRect.right - STRIP_DRAG_EDGE)) return;
        const tick = () => {
          gesture.scrollRaf = null;
          if (dragRef.current !== gesture || gesture.phase !== "dragging") return;
          const leading = gesture.stripRect.left + STRIP_DRAG_EDGE;
          const trailing = gesture.stripRect.right - STRIP_DRAG_EDGE;
          let direction = 0;
          let distance = 0;
          if (gesture.pointerX < leading) {
            direction = -1;
            distance = leading - gesture.pointerX;
          } else if (gesture.pointerX > trailing) {
            direction = 1;
            distance = gesture.pointerX - trailing;
          }
          if (!direction) return;
          const velocity = direction * Math.max(STRIP_DRAG_MIN_SCROLL, Math.ceil(STRIP_DRAG_MAX_SCROLL * Math.min(1, distance / STRIP_DRAG_EDGE)));
          const current = Number(strip.scrollLeft) || 0;
          const next = Math.max(0, Math.min(max, current + velocity));
          if (next === current) return;
          strip.scrollLeft = next;
          refreshDragSlot(gesture);
          gesture.scrollRaf = raf.call(gesture.view, tick);
        };
        gesture.scrollRaf = raf.call(gesture.view, tick);
      };

      const finishStripDrag = (gesture, commit) => {
        if (dragRef.current !== gesture) return;
        dragRef.current = null;
        disposeStripGesture(gesture);
        if (commit) {
          const after = moveStripTabTo(gesture.ids, gesture.id, gesture.slot);
          if (after) openedTabs.rearrange(gesture.ids, after);
        }
        setDrag(null);
      };

      // Landing on the slot or returning to the origin is the same short transition. The store commits only
      // when the ghost has arrived, so the browser never paints the new order and the travelling ghost together.
      const settleStripDrag = (gesture, commit, slot) => {
        stopStripDragScroll(gesture);
        gesture.phase = "settling";
        const target = gesture.rects[Math.max(0, Math.min(gesture.rects.length - 1, slot))];
        const scrolled = (Number(gesture.strip?.scrollLeft) || 0) - gesture.startScrollLeft;
        gesture.dx = target.left - scrolled - gesture.tabRect.left;
        gesture.dy = target.top - gesture.tabRect.top;
        const duration = gesture.view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? 0 : STRIP_DRAG_SETTLE_MS;
        setDrag((previous) => previous && previous.id === gesture.id
          ? { ...previous, slot, phase: "settling", dx: gesture.dx, dy: gesture.dy, duration }
          : previous);
        gesture.timer = setTimeout(() => {
          gesture.timer = null;
          finishStripDrag(gesture, commit);
        }, duration);
      };

      const activateStripDrag = (gesture) => {
        gesture.phase = "dragging";
        gesture.slot = slotAtPointer(gesture);
        gesture.body?.classList?.add(STRIP_DRAG_BODY_CLASS);
        syncStripGhost(gesture);
        setDrag({
          id: gesture.id,
          sourceIndex: gesture.sourceIndex,
          slot: gesture.slot,
          phase: "dragging",
          dx: gesture.dx,
          dy: gesture.dy,
          left: gesture.tabRect.left,
          top: gesture.tabRect.top,
          width: gesture.tabRect.width,
          height: gesture.tabRect.height,
          rects: gesture.rects,
        });
        scrollStripDuringDrag(gesture);
      };

      const beginStripPress = (event, id) => {
        if (event?.button !== 0 || event.isPrimary === false) return;
        if (event.pointerType && event.pointerType !== "mouse") return;
        if (!opened || dragRef.current) return;
        const startX = Number(event.clientX);
        const startY = Number(event.clientY);
        if (!Number.isFinite(startX) || !Number.isFinite(startY)) return;
        const strip = stripRef.current;
        const tabRect = stripRectOf(event.currentTarget);
        if (!strip || !tabRect || !(tabRect.width > 0)) return;
        const nodes = Array.from(strip.querySelectorAll?.("[data-se-tab-id]") ?? []);
        if (nodes.length < 2) return;
        const ids = nodes.map((node) => node.getAttribute?.("data-se-tab-id"));
        const sourceIndex = ids.indexOf(id);
        if (sourceIndex < 0) return;
        const rects = nodes.map(stripRectOf);
        if (rects.some((rect) => !rect)) return;
        const stripRect = stripRectOf(strip) ?? tabRect;
        const doc = event.currentTarget?.ownerDocument ?? document;
        const view = doc.defaultView ?? window;
        const gesture = {
          id,
          ids,
          sourceIndex,
          strip,
          view,
          body: doc.body ?? null,
          tabRect,
          stripRect,
          rects,
          pointerId: Number.isFinite(event.pointerId) ? event.pointerId : null,
          startX,
          startY,
          pointerX: startX,
          pointerY: startY,
          offsetX: startX - tabRect.left,
          offsetY: startY - tabRect.top,
          startScrollLeft: Number(strip.scrollLeft) || 0,
          dx: 0,
          dy: 0,
          slot: sourceIndex,
          phase: "pending",
          timer: null,
          scrollRaf: null,
          detach: null,
        };
        const samePointer = (other) => gesture.pointerId === null || other.pointerId === undefined || Number(other.pointerId) === gesture.pointerId;
        const onMove = (move) => {
          if (!samePointer(move) || dragRef.current !== gesture) return;
          const x = Number(move.clientX);
          const y = Number(move.clientY);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return;
          gesture.pointerX = x;
          gesture.pointerY = y;
          if (gesture.phase === "pending") {
            if (Math.hypot(x - gesture.startX, y - gesture.startY) < STRIP_DRAG_THRESHOLD) return;
            move.preventDefault?.();
            activateStripDrag(gesture);
            return;
          }
          if (gesture.phase !== "dragging") return;
          move.preventDefault?.();
          syncStripGhost(gesture);
          refreshDragSlot(gesture);
          scrollStripDuringDrag(gesture);
        };
        const onUp = (up) => {
          if (!samePointer(up) || dragRef.current !== gesture) return;
          if (gesture.phase === "pending") {
            dragRef.current = null;
            disposeStripGesture(gesture);
            return;
          }
          if (gesture.phase !== "dragging") return;
          const x = Number(up.clientX);
          const y = Number(up.clientY);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            gesture.pointerX = x;
            gesture.pointerY = y;
            syncStripGhost(gesture);
          }
          up.preventDefault?.();
          armClickSuppression();
          settleStripDrag(gesture, true, slotAtPointer(gesture));
        };
        const cancel = () => {
          armClickSuppression();
          settleStripDrag(gesture, false, gesture.sourceIndex);
        };
        const onCancel = (cancelled) => {
          if (!samePointer(cancelled) || dragRef.current !== gesture || gesture.phase !== "dragging") return;
          cancel();
        };
        const onKeyDown = (key) => {
          if (key.key !== "Escape" || dragRef.current !== gesture || gesture.phase !== "dragging") return;
          key.preventDefault?.();
          key.stopPropagation?.();
          cancel();
        };
        const onBlur = () => {
          if (dragRef.current !== gesture) return;
          if (gesture.phase === "dragging") cancel();
        };
        gesture.detach = () => {
          doc.removeEventListener("pointermove", onMove, true);
          doc.removeEventListener("pointerup", onUp, true);
          doc.removeEventListener("pointercancel", onCancel, true);
          doc.removeEventListener("keydown", onKeyDown, true);
          view.removeEventListener("blur", onBlur);
        };
        dragRef.current = gesture;
        doc.addEventListener("pointermove", onMove, true);
        doc.addEventListener("pointerup", onUp, true);
        doc.addEventListener("pointercancel", onCancel, true);
        doc.addEventListener("keydown", onKeyDown, true);
        view.addEventListener("blur", onBlur);
      };

      const openMenu = (event, id) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        if (dragRef.current) return;
        const rect = event.currentTarget?.getBoundingClientRect?.();
        const x = Number.isFinite(event.clientX) ? event.clientX : (rect?.left ?? 8);
        const y = Number.isFinite(event.clientY) ? event.clientY : (rect?.bottom ?? 8);
        setMenu({ id, x, y, width: 0, height: 0 });
      };

      const children = [];
      // Every tab is closable while another remains; the last one keeps its place, since closing it would leave
      // the row with nothing to switch back to.
      const closable = opened && rows.length > 1;
      const draggable = opened && rows.length > 1;
      rows.forEach((session, index) => {
        if (index > 0) children.push(h("span", { key: "sep-" + session.id, className: "se-recent-sep", "aria-hidden": "true" }));
        const state = stripStateOf(session, statuses);
        const marker = drag?.id === session.id ? " is-dragging" : "";
        let shift;
        const slotRect = drag?.rects?.[index];
        if (drag && slotRect && session.id !== drag.id) {
          const to = stripDragTargetIndex(index, drag.sourceIndex, drag.slot);
          const delta = drag.rects[to].left - slotRect.left;
          if (delta) shift = { transform: "translate3d(" + delta + "px, 0, 0)" };
        }
        const arrange = opened ? {
          draggable,
          itemClassName: marker,
          style: shift,
          onPointerDown: draggable ? (event) => beginStripPress(event, session.id) : undefined,
          onClick: draggable ? () => activateStripTab(session.id) : undefined,
          onContextMenu: (event) => openMenu(event, session.id),
        } : null;
        children.push(stripTab(t, session, currentId, state, closable ? () => closeOpenedTab(session.id, currentId) : null, arrange));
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

      const ghostSession = drag ? rows.find((session) => session.id === drag.id) : null;
      if (drag && ghostSession) {
        const state = stripStateOf(ghostSession, statuses);
        const ghostCurrent = ghostSession.id === currentId;
        const settling = drag.phase === "settling";
        const ghost = h(
          "div",
          {
            key: "strip-drag-ghost",
            ref: ghostRef,
            className: "se-recent-tab se-recent-ghost" + (closable ? " has-close" : "") + (ghostCurrent ? " is-current" : "") + (state ? " is-" + state : ""),
            "aria-hidden": "true",
            style: {
              position: "fixed",
              left: drag.left + "px",
              top: drag.top + "px",
              width: drag.width + "px",
              height: drag.height + "px",
              transform: "translate3d(" + drag.dx + "px, " + drag.dy + "px, 0)" + (settling ? "" : " scale(1.025)"),
              transition: settling
                ? "transform " + (drag.duration ?? STRIP_DRAG_SETTLE_MS) + "ms cubic-bezier(.2,.8,.2,1), box-shadow " + (drag.duration ?? STRIP_DRAG_SETTLE_MS) + "ms ease, opacity " + (drag.duration ?? STRIP_DRAG_SETTLE_MS) + "ms ease"
                : "none",
            },
          },
          h("span", { className: "se-recent-dot", "aria-hidden": "true" }),
          h("span", { className: "se-recent-title" }, ghostSession.title || t("stripUntitled")),
          closable ? h("span", { className: "se-recent-close se-recent-ghost-close", "aria-hidden": "true" }, "×") : null,
        );
        children.push(portal(ghost));
      }

      if (menuId && menu) {
        const commands = [
          { scope: "others", label: "stripCloseOthers" },
          { scope: "left", label: "stripCloseLeft" },
          { scope: "right", label: "stripCloseRight" },
        ];
        const position = stripMenuPosition(
          menu.x, menu.y,
          { width: window.innerWidth, height: window.innerHeight },
          { width: menu.width || 188, height: menu.height || commands.length * 30 + 8 },
        );
        const popup = h(
          "div",
          {
            ref: menuRef,
            className: STRIP_TAB_MENU,
            role: "menu",
            style: { left: position.left + "px", top: position.top + "px" },
            onPointerDown: (event) => event.stopPropagation?.(),
            onContextMenu: (event) => { event.preventDefault?.(); event.stopPropagation?.(); },
            onKeyDown: (event) => { if (event.key === "Tab") setMenu(null); },
          },
          ...commands.map((command) => h(
            "button",
            {
              key: command.scope,
              type: "button",
              role: "menuitem",
              className: "se-recent-menu-item",
              disabled: stripCloseTargets(menuId, command.scope).length === 0,
              onClick: (event) => {
                event.preventDefault?.();
                event.stopPropagation?.();
                closeStripMenu(true);
                closeOpenedTabs(menuId, command.scope, currentId);
              },
            },
            t(command.label),
          )),
        );
        children.push(portal(popup));
      }

      // `nav`, not `tablist`: the children are ordinary buttons and the refresh nudge is not a tab, so a
      // tablist role would promise arrow-key movement and a selected tab that do not exist. The button's
      // `aria-current` still names the session on screen. The popup is portalled beside the strip, never laid
      // out inside its scrolling row.
      return h("nav", { ref: stripRef, className: "se-recent-strip" + (drag ? " is-reordering" : ""), "aria-label": t("stripLabel") }, ...children);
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
