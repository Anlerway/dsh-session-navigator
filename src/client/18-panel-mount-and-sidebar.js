      // ── how the panel is mounted ─────────────────────────────────────────
      // One surface: the floating card over the optional scrim, sized by the rectangle the user dragged. A
      // separate window is a separate browser window, not another way to paint this card, so nothing branches.
      // The settings page hands over the document the host answered with, so a size picked while this
      // card is on screen lands now instead of at the next open. Re-reading the bootstrap would answer
      // the same thing for a whole session list, so the document travels and nothing is fetched.
      const settingsVersion = useSyncExternalStore(
        settingsStore.subscribe,
        settingsStore.getSnapshot,
        settingsStore.getSnapshot,
      );
      useEffect(() => {
        const answered = settingsStore.get();
        if (!answered) return;
        setBoot((previous) =>
          previous.data ? { ...previous, data: { ...previous.data, settings: answered } } : previous,
        );
      }, [settingsVersion]);
      // ── free drag ───────────────────────────────────────────────────────────
      // Drag the titlebar to move the card, any border or corner to resize it, and the rectangle the pointer
      // lands on is remembered as `modal.free`. A double-click on either handle drops it and the card returns
      // to the stylesheet's default box. What is stored is a share of the window plus the rule that says how
      // to read its width and height (see MODAL_SIZING): a window that grows carries the card along with it,
      // and the mode in settings decides whether the card keeps its pixels or its share.
      const sizing = settings?.shell?.modal?.sizing === "percent" ? "percent" : "fixed";
      const storedFree = settings?.shell?.modal?.free ?? null;
      const freeKey = storedFree
        ? `${storedFree.unit}:${storedFree.left},${storedFree.top},${storedFree.width},${storedFree.height}`
        : "";
      // The first paint has no document yet — boot is still in flight — so a card that waited for it would be
      // drawn at the default box and jump when the answer landed. The rectangle the last paint used is kept
      // next to the pane widths, and this first frame draws that; the answer replaces it a moment later, at
      // the same numbers.
      const [freeRect, setFreeRect] = useState(() => storedFree ?? cachedFreeRect());
      const [freeKeySeen, setFreeKeySeen] = useState(settings ? freeKey : "waiting");
      // A write from elsewhere — the settings page clearing the rectangle, another window moving the card —
      // has to win over the copy held here. Comparing the written numbers rather than the object keeps a drag
      // that is still under the pointer alive: this only fires when settings really changed.
      if (freeKey !== freeKeySeen) {
        setFreeKeySeen(freeKey);
        setFreeRect(storedFree);
      }
      // The copy the next open paints is written down on every answer, not only on a drag: a rectangle the
      // settings page wrote, or one this run never dragged, would otherwise be missing from layout and the
      // next open would have to paint the default box and then move. `saveFree` writes the same key.
      const answered = settings !== null;
      useEffect(() => {
        if (!answered) return;
        mergeLayout({ panelRect: storedFree });
      }, [freeKey, answered]);
      // ── maximised ─────────────────────────────────────────────────────────────────────────
      // The card at 100% of the workspace: the stylesheet's [data-maximized] rule places it — flush to the
      // right and bottom edges, starting where the app's own chrome ends (--dsh-frame-top-clearance, the
      // same edge the old 100% preset started at) — so a resize of the window is tracked by CSS without a
      // frame in between. It is not a stored rectangle: whatever is stored is left untouched for the click
      // that restores it.
      const [maximized, setMaximized] = useState(() => readLayout().maximized === true);
      const setMax = (next) => {
        if (next === maximized) return;
        setMaximized(next);
        // Remembered per run, so closing and reopening the card does not undo it. A restart is a new
        // port and so a new localStorage; what comes back then is the rectangle the document holds.
        mergeLayout({ maximized: next });
      };
      // The floor and the rectangle arithmetic live at module scope, below the panel: the clamp has to
      // run while the pointer is down, and the rule worth pinning down is where a rectangle stops, not
      // which pointer event carried it there. See clampedFree / resizedFree / rectPx / adaptRect.
      /** One write per gesture, at release, plus the local copy the next open paints before the host answers.
       * A failed write only means the next launch starts from the previous rectangle, so it is not worth a
       * message over a panel that has already been redrawn. */
      const saveFree = (rect) => {
        mergeLayout({ panelRect: rect });
        void apiSend("PUT", "/settings", { shell: { modal: { free: rect } } }).catch(() => {});
      };
      const resetFree = () => {
        if (!freeRect) return;
        setFreeRect(null);
        setFreeKeySeen("");
        saveFree(null);
      };
      // A window that changes size does not move the card, and in percent mode does not resize it either:
      // both are shares of the window, so the same rectangle is a different number of pixels on the next
      // frame. Nothing is written here — the rectangle itself did not change — the card is only measured
      // again, once per frame, however many resize events one drag of the window edge fires. A maximised
      // card is placed by the stylesheet and needs no measurement here.
      const [viewport, setViewport] = useState(viewportSize);
      useEffect(() => {
        if (!freeRect) return undefined;
        let frame = 0;
        const onWindowResize = () => {
          if (frame) return;
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            setViewport(viewportSize());
          });
        };
        window.addEventListener("resize", onWindowResize);
        return () => {
          window.removeEventListener("resize", onWindowResize);
          if (frame) window.cancelAnimationFrame?.(frame);
        };
      }, [freeRect === null]);
      /** Follow the pointer from this press to its release, then remember where it landed. `mode` says what
       * the gesture moves: "move" the whole card, or the border it names — "n" the top edge, "nw" the
       * top-left corner. Both run on window listeners, so a fast pointer that leaves the card keeps
       * dragging instead of sticking. */
      const beginFreeGesture = (event, mode) => {
        if (docked || event.button !== 0) return;
        // A maximised card has no edges to resize, but its titlebar is still a move handle: the first
        // real movement restores it under the pointer, the way a maximised window behaves on Windows.
        if (maximized && mode !== "move") return;
        const box = shellRef.current?.getBoundingClientRect?.();
        if (!box) return;
        const view = viewportSize();
        const restored = maximized
          ? restoredFree(
              (freeRect ? rectPx(adaptRect(freeRect, sizing, view), view) : null) ?? centeredFreeBox(view),
              event.clientX,
              view,
            )
          : null;
        const from = restored ?? { left: box.left, top: box.top, width: box.width, height: box.height };
        const startX = event.clientX;
        const startY = event.clientY;
        let landed = freeRect;
        let live = false;
        const onMove = (moveEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          // A few pixels of slack: a press that shifts by one pixel is still a click.
          if (!live && Math.abs(dx) + Math.abs(dy) < 3) return;
          if (!live && maximized) setMax(false);
          live = true;
          const pixels =
            mode === "move"
              ? clampedFree({ ...from, left: from.left + dx, top: from.top + dy })
              : resizedFree(from, dx, dy, mode);
          // Written the way the document keeps it: a share of the window, plus the rule in force.
          landed = encodeRect(pixels, sizing, viewportSize());
          setFreeRect(landed);
        };
        const onEnd = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onEnd);
          window.removeEventListener("pointercancel", onEnd);
          document.body.style.userSelect = "";
          if (live) saveFree(landed);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
        // Text under the cursor would otherwise be selected as the card slides over it.
        document.body.style.userSelect = "none";
        event.preventDefault();
      };
      // The rectangle is the only size there is — except in the side rail, where the host's pane owns the
      // frame: the tab is 100% of what it is given, and a stored rectangle means nothing inside a column. No
      // rectangle means the default box, which the stylesheet draws on its own.
      // What the card is drawn at: the stored rectangle re-expressed under the rule in force, then turned into
      // pixels for this window. A switch of mode therefore never changes the card — the same pixels are read
      // back under the other rule — and a card opened after a switch converts before it is ever painted.
      const shownRect = adaptRect(freeRect, sizing, viewport);
      // Maximised wins over the stored rectangle for as long as it is on: the card is the workspace, placed
      // by the stylesheet, and the saved rectangle is what the next click gives back. No pixel box is
      // written then — data-placed and --se-* stay off — or the stored box would pin it.
      const shownPx = maximized ? null : shownRect ? rectPx(shownRect, viewport) : null;
      // The conversion is remembered, not just drawn: the next open reads a rectangle that already carries
      // the rule in force. A drag writes the same way through saveFree.
      useEffect(() => {
        if (!freeRect || freeRect.unit === sizing) return;
        const converted = adaptRect(freeRect, sizing, viewportSize());
        if (!converted || converted.unit !== sizing) return;
        setFreeRect(converted);
        saveFree(converted);
      }, [freeRect?.unit, sizing]);
      // Drawn only once there is a rectangle to be drawn at: the document's, or the one this run's last open
      // painted. Before either exists the frame would be the stylesheet's centred default box, and the answer
      // landing on top of it is the jump — see placementReady, which also covers the run that has no record
      // at all because DSH serves every launch from a fresh port.
      const placed = placementReady({ docked, phase: boot.phase, rect: maximized || freeRect });
      const shellStyle = {
        "--nav-width": `${navWidth}px`,
        "--detail-width": `${detailWidth}px`,
        // Not drawn, not unmounted: the scrim is already up, and the answer lands with the first list.
        ...(placed ? {} : { visibility: "hidden" }),
        ...(docked || !shownPx
          ? {}
          : {
              "--se-x": `${shownPx.left}px`,
              "--se-y": `${shownPx.top}px`,
              "--se-w": `${shownPx.width}px`,
              "--se-h": `${shownPx.height}px`,
            }),
      };

      // The bin has its own vocabulary: everything acting on a live session (paste, cut, rename,
      // tags, pin) is meaningless there, so the two bars are told apart once, here.
      const inTrash = scope === FIXED.trash;
      const shell = h(
          "div",
          {
            className: "se-shell" + (docked ? " se-dock" : ""),
            ref: shellRef,
            "data-bp": bp,
            "data-view": view,
            "data-detail": showDetail ? "on" : "off",
            "data-material": "auto",
            // side rail: a tab body has its own frame, so the floating placement is not written there.
            // `data-placed="free"` is the one state left — a rectangle the user dragged. Absent means the
            // default box, and the stylesheet draws that without being told a size.
            "data-placed": docked ? undefined : shownPx ? "free" : undefined,
            // The stylesheet places a maximised card at 100% of the workspace below the app's chrome.
            "data-maximized": maximized ? "true" : undefined,
            style: shellStyle,
          },
          staleBuild
            ? h(
                "div",
                { className: "se-stale", role: "status" },
                h("span", null, T("sidebar.panelUpdatedOldVersion")),
                h(
                  "button",
                  {
                    type: "button",
                    onClick: () => {
                      if (typeof location !== "undefined" && typeof location.reload === "function") location.reload();
                    },
                  },
                  T("sidebar.reloadPanel"),
                ),
              )
            : null,
          // titlebar
          h(
            "div",
            {
              className: "titlebar",
              // The bar itself is the handle: no extra affordance to aim at, and DSH's own titlebar is not
              // ours to move. A double-click puts the card back on the preset.
              title: docked
                ? undefined
                : maximized
                  ? T("sidebar.doubleClickRestoreSize")
                  : T("sidebar.dragTitlebarMovePanelDoubleClickRestoreDefault"),
              onPointerDown: (event) => {
                // Whatever sits in the bar owns the pointer where it sits: tabs switch, buttons act.
                if (event.target?.closest?.("button, .tab, .x, input, select, textarea, a")) return;
                beginFreeGesture(event, "move");
              },
              onDoubleClick: (event) => {
                if (event.target?.closest?.("button, .tab, .x, input, select, textarea, a")) return;
                if (maximized) setMax(false);
                else resetFree();
              },
            },
            h(
              "div",
              { className: "tabs", role: "tablist" },
              tabs.map((tab, index) =>
                h(
                  "div",
                  {
                    key: tab.id,
                    role: "tab",
                    "aria-selected": index === activeTab,
                    className: "tab" + (index === activeTab ? " active" : ""),
                    draggable: true,
                    title: titleOfScope(tab.scope) + (index === activeTab ? "" : T("sidebar.clickSwitch")),
                    onClick: () => switchTab(index),
                    // Middle click closes a tab, as in every browser.
                    onAuxClick: (event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                        closeTab(index);
                      }
                    },
                    onDragStart: (event) => {
                      event.dataTransfer.setData("text/plain", "tab:" + index);
                      event.dataTransfer.effectAllowed = "move";
                    },
                    onDragOver: (event) => {
                      if (!String(event.dataTransfer?.types ?? "").includes("text")) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    },
                    onDrop: (event) => {
                      event.preventDefault();
                      const raw = event.dataTransfer.getData("text/plain");
                      if (!raw.startsWith("tab:")) return;
                      moveTab(Number(raw.slice(4)), index);
                    },
                  },
                  h("span", { className: "t-ic" }, h(Icon, { name: iconOfScope(tab.scope), size: 13 })),
                  h("span", { className: "tname" }, titleOfScope(tab.scope)),
                  tabs.length > 1
                    ? h(
                        "span",
                        {
                          className: "x",
                          title: T("sidebar.closeTab"),
                          onClick: (event) => {
                            event.stopPropagation();
                            closeTab(index);
                          },
                        },
                        h(Icon, { name: "x", size: 11 }),
                      )
                    : null,
                ),
              ),
              h("button", { type: "button", className: "tab-add", title: T("sidebar.newTabCtrlT"), onClick: addTab }, h(Icon, { name: "plus", size: 13 })),
            ),
            h(
              "div",
              { className: "wbtns" },
              // Three window actions: detach, maximise and close. Detach leads, and is absent *in* the
              // window: nothing to detach to, its titlebar owns the frame. Max is a toggle whose own face
              // says what the next click does, so the way back is the button that took it there; it is
              // absent in the window too (the window is already the whole frame) and in the side rail,
              // which is the host's pane.
              windowHost()
                ? null
                : h(
                    "button",
                    {
                      key: "detach",
                      type: "button",
                      className: "wbtn wide",
                      // Not disabled when the component is missing: the click opens the installer.
                      title: !componentReady
                        ? T("sidebar.openSeparateWindowNeedsElectronComponent")
                        : detachedOpen
                          ? T("sidebar.separateWindowOpenClickFocusCtrlShift")
                          : T("sidebar.openSeparateWindowCtrlShiftD"),
                      onClick: openDetachedWindow,
                    },
                    h(Icon, { name: "external", size: 12 }),
                  ),
              docked || windowHost()
                ? null
                : h(
                    "button",
                    {
                      key: "maximize",
                      type: "button",
                      className: "wbtn",
                      title: maximized ? T("sidebar.restoreSize") : T("sidebar.maximize"),
                      "aria-pressed": maximized,
                      onClick: () => setMax(!maximized),
                    },
                    h(Icon, { name: maximized ? "unmaximize" : "maximize", size: 12 }),
                  ),
              h(
                "button",
                {
                  key: "close",
                  type: "button",
                  className: "wbtn close",
                  title: T("common.close"),
                  // side rail: closing means closing the tab the host gave us, so the column does not
                  // keep an empty frame behind a panel that looks closed.
                  onClick: () => requestPanelClose("user"),
                },
                h(Icon, { name: "x", size: 13 }),
              ),
            ),
          ),
          // Resize handles: a strip per border and a square per corner, laid over the panel's own border
          // so a press on the frame resizes instead of reaching what is inside. Nothing is painted, not
          // even on hover: the cursor is the affordance, and the status bar under the bottom strip is why
          // the stylesheet lifts them to z-index 11. Corners are listed last so they win the overlap.
          // A maximised card has no edges to pull: its rectangle is derived from the window, so a border
          // under the pointer would either fight the derivation or have to store a size nobody chose.
          // Restoring puts the handles and the stored rectangle back together.
          docked || maximized
            ? null
            : FREE_HANDLES.map((dir) =>
                h("div", {
                  key: dir,
                  className: freeHandleClass(dir),
                  title: T("sidebar.dragResizePanelDoubleClickRestoreDefaultSize"),
                  onPointerDown: (event) => beginFreeGesture(event, dir),
                  onDoubleClick: resetFree,
                }),
              ),
          // navbar
          h(
            "div",
            { className: "navbar" },
            h("button", { type: "button", className: "nbtn", title: T("sidebar.back"), disabled: cursor <= 0, onClick: goBack }, h(Icon, { name: "back" })),
            h("button", { type: "button", className: "nbtn", title: T("sidebar.forward"), disabled: cursor >= history.length - 1, onClick: goForward }, h(Icon, { name: "fwd" })),
            h("button", { type: "button", className: "nbtn", title: T("sidebar.oneLevel"), onClick: () => navigate(tree?.nodes?.[scope]?.parent ?? FIXED.root) }, h(Icon, { name: "up" })),
            h("button", { type: "button", className: "nbtn", title: T("sidebar.rescan"), onClick: () => load(true) }, h(Icon, { name: "refresh" })),
            h(
              "div",
              { className: "crumbs" },
              crumbs.map((crumb, index) =>
                h(
                  React.Fragment,
                  { key: crumb.id },
                  index > 0 ? h("span", { className: "crumb-sep" }, h(Icon, { name: "chevright", size: 9 })) : null,
                  h("span", { className: "crumb" + (index === crumbs.length - 1 ? " cur" : ""), onClick: () => navigate(crumb.id) }, crumb.label),
                ),
              ),
            ),
            h(
              "label",
              { className: "search" },
              h(Icon, { name: "search", size: 13 }),
              h(SearchInput, {
                inputRef: searchRef,
                value: query,
                placeholder: scopePlaceholder,
                onCommit: setQuery,
              }),
            ),
            // search scope. A sibling of the search label, not a child: a button inside a <label> focuses
            // the input on its way to the click, and this control leaves the box alone.
            h(
              "button",
              {
                type: "button",
                className: "nbtn scopes" + (scopesNarrowed ? " on" : ""),
                title: T("common.search") + " · " + scopeSummary,
                "aria-label": T("common.search"),
                onClick: (event) => {
                  event.preventDefault();
                  setScopeOpen(true);
                },
              },
              h(Icon, { name: "filter", size: 13 }),
            ),
          ),
          // command bar — the write commands scroll, but the sort/view/details cluster is pinned to
          // the right edge so details stays reachable at any pane width (the prototype scrolls the
          // whole bar and loses it).
          h(
            "div",
            { className: "cmdbar" },
            h(
              "div",
              { className: "cmdscroll" },
              // One new entry with a menu: two adjacent buttons both starting with "new" read as one
              // long verb; the menu names both actions and leaves room for a third.
              h(
                "button",
                {
                  type: "button",
                  className: "cmd" + (createOpen ? " on" : ""),
                  title: T("sidebar.new"),
                  onClick: (event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setCreateOpen((previous) =>
                      previous ? null : { element: event.currentTarget, left: rect.left, bottom: rect.bottom },
                    );
                  },
                },
                h("span", { className: "ic", "data-i": "plus" }, h(Icon, { name: "plus", size: 14 })),
                h("span", null, T("sidebar.new")),
                h("span", { className: "ic", "data-i": "chevdown" }, h(Icon, { name: "chevdown", size: 11 })),
              ),
              h("span", { className: "cmsep" }),
              // The file-manager cluster reads in the order a user works: take it (cut/copy), put it
              // down (paste), name it, and only at the end throw it away. The bin is the exception —
              // a trashed session has no log to move, rename, tag or pin — so it gets restore / delete permanently /
              // clear in a bar of its own instead of a cluster of dead buttons.
              inTrash ? null : h(Btn, { className: "cmd", icon: "cut", iconOnly: true, title: T("sidebar.cutCtrlX"), disabled: targets.length === 0, onClick: () => cutOrCopy("cut") }),
              // Copy is for sessions only: a container cannot be duplicated (its children would have
              // to be, and the registry has no copied workspace). Cut covers both.
              inTrash ? null : h(Btn, {
                className: "cmd",
                icon: "copy",
                iconOnly: true,
                title: T("sidebar.copySessionCtrlC"),
                disabled: !targets.some((id) => sessionsById.has(id)),
                onClick: () => cutOrCopy("copy"),
              }),
              inTrash ? null : h(Btn, {
                className: "cmd" + (clipboard.ids.length > 0 || (clipboard.nodes?.length ?? 0) > 0 ? " on" : ""),
                icon: "paste",
                iconOnly: true,
                title: (() => {
                  if ((clipboard.nodes?.length ?? 0) > 0) {
                    return nodePasteTarget
                      ? T("sidebar.pasteFoldersCtrlV", [clipboard.nodes.length, nodePasteTarget.name])
                      : T("sidebar.pasteFoldersEnterFolderRootFirst");
                  }
                  return clipboard.ids.length > 0
                    ? T("sidebar.pasteSessionsCtrlV", [clipboard.ids.length, pasteTarget?.name ?? T("sidebar.currentWorkspace")])
                    : T("sidebar.pasteCtrlV");
                })(),
                disabled:
                  (clipboard.nodes?.length ?? 0) > 0
                    ? !nodePasteTarget
                    : clipboard.ids.length === 0 || !pasteTarget,
                onClick: pasteClipboard,
              }),
              // Rename is a command, not a double click: a double click means "open", and overloading
              // it made the first click select and the second silently start editing.
              inTrash
                ? null
                : h(Btn, {
                    className: "cmd",
                    icon: "rename",
                    iconOnly: true,
                    onClick: renameCurrent,
                    // Grey unless exactly one session, folder or workspace is selected.
                    disabled: !renameTarget,
                    title: renameTarget ? T("sidebar.renameF2") : T("sidebar.selectOneSessionFolderWorkspaceFirstF2"),
                  }),
              // Delete means "move to the bin" for a session and "delete the folder" for a folder; it
              // comes last in this cluster so it is never adjacent to paste. The bar is the one caller
              // that means "the selection" — passing the click event would be an accident.
              inTrash
                ? h(Btn, { className: "cmd", icon: "restore", onClick: () => restoreSelection() }, T("common.restore"))
                : h(Btn, { className: "cmd danger", icon: "trash", iconOnly: true, title: T("common.delete"), onClick: () => deleteSelection() }),
              inTrash ? h(Btn, { className: "cmd danger", icon: "trash", onClick: emptyTrashNow }, T("common.emptyTrash")) : null,
              inTrash ? null : h("span", { className: "cmsep" }),
              // flagMany, not toggleFlag: a folder or workspace can only be collected by reference,
              // and the session-only writer would post kind "session" for it — a row the tree then
              // refuses to draw.
              inTrash ? null : h(Btn, { className: "cmd", icon: "star", onClick: () => flagMany("favorite") }, T("common.favorites")),
              inTrash ? null : h(Btn, { className: "cmd", icon: "todo", onClick: () => flagMany("todo") }, T("common.toDo")),
              inTrash ? null : h(Btn, { className: "cmd", icon: "pin", onClick: togglePinOrNode }, T("common.pin")),
              inTrash ? null : h(Btn, { className: "cmd", icon: "archive", onClick: toggleArchive }, T("common.archive")),
              inTrash ? null : h(Btn, { className: "cmd", icon: "branch", title: T("sidebar.forkSession"), onClick: forkSession }, T("common.fork")),
              // One separator, and the only one: fork closed the flags group and filter opens the last.
              // The pair here drew two hairlines four pixels apart — a glitch, not a group break.
              h("span", { className: "cmsep" }),
              h(
                Btn,
                { className: "cmd" + (filterActive ? " on" : ""), icon: "tag", onClick: () => setFilterOpen(true) },
                T("common.filter"),
              ),
            ),
            h(
              "div",
              { className: "cmdfixed" },
              // The fixed cluster is icon+label; the separator before it is a real border (see CSS),
              // not an overlay, so nothing is painted over these buttons. Sort is a menu, not a cycle:
              // six states silently walked through made the user guess the next click.
              h(
                "button",
                {
                  type: "button",
                  className: "cmd" + (sortOpen ? " on" : ""),
                  title: T("sidebar.sortBy"),
                  onClick: (event) => {
                    const element = event.currentTarget;
                    const rect = element.getBoundingClientRect();
                    setSortOpen((previous) =>
                      previous ? null : { element, left: rect.left, bottom: rect.bottom },
                    );
                  },
                },
                h("span", { className: "ic", "data-i": "sort" }, h(Icon, { name: "sort", size: 14 })),
                h("span", null, T("sidebar.sort")),
                h("span", { className: "ic", "data-i": "chevdown" }, h(Icon, { name: "chevdown", size: 11 })),
              ),
              h(Btn, {
                className: "cmd",
                icon: "grid",
                title: T("sidebar.switchViewDetailsListIcons"),
                onClick: () => setView((previous) => (previous === "details" ? "icons" : "details")),
              }, T("sidebar.view")),
              h(Btn, { className: "cmd", icon: "more", iconOnly: true, title: T("sidebar.more"), onClick: moreMenu }),
              h("span", { className: "cmsep" }),
              h(Btn, { className: "cmd" + (showDetail ? " on" : ""), icon: "details", onClick: () => setShowDetail((previous) => !previous) }, T("sidebar.details")),
            ),
          ),
          // body
          h("div", { className: "body" }, body()),
          // status bar
          h(
            "div",
            { className: "status" },
            h("div", { className: "s-item" }, T("sidebar.items", [formatCount(filteredInScope.length)])),
            // Content search builds on first use; saying so separates a list that grows for a reason from
            // one that looks like it is guessing.
            contentPending
              ? h(
                  "div",
                  { className: "s-item on" },
                  T("sidebar.indexingSessionContent", [formatCount(contentState.indexed), formatCount(contentState.total)]),
                )
              : null,
            searchScopes.content && contentState?.error
              ? h("div", { className: "s-item s-error" }, T("sidebar.sessionContentSearchUnavailable"))
              : null,
            filterActive
              ? h(
                  "div",
                  {
                    className: "s-item clickable on",
                    title: T("sidebar.clearFilter"),
                    onClick: () => setFilter({ ...EMPTY_FILTER }),
                  },
                  T("sidebar.filteredClickClear"),
                )
              : null,
            filterActive && filter.scope === "all"
              ? h("div", { className: "s-item" }, T("sidebar.scopeAllSessions"))
              : null,
            archivedInScope > 0 ? h("div", { className: "s-item" }, T("sidebar.archived", [formatCount(archivedInScope)])) : null,
            h("div", { className: "s-item" }, checked.size > 0 ? T("sidebar.selected", [formatCount(checked.size)]) : T("sidebar.nothingSelected")),
            h("div", { className: "s-item" }, T("sidebar.total", [formatSize(totalSize) || "0 B"])),
            // A refusal is one readable line, not a wall: the chip clamps what it draws, still
            // dismisses on a click, and carries the whole sentence in its tooltip — a status bar that
            // grew to fit a registry error pushed every counter out of view.
            errorText
              ? h(
                  "div",
                  {
                    className: "s-item s-error clickable on",
                    title: T("sidebar.clickDismiss"),
                    onClick: () => setErrorText(""),
                  },
                  // The tooltip is the whole sentence: the clamp is for the bar, not for the reader.
                  h("span", { className: "s-err-text", title: errorText }, clampErrorText(errorText)),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "s-err-copy",
                      title: T("sidebar.copyErrorLog"),
                      onClick: (event) => {
                        event.stopPropagation();
                        void copyErrorLog(errorText);
                      },
                    },
                    T("common.copy"),
                  ),
                )
              : null,
            hint ? h("div", { className: "s-item clickable on" }, hint) : null,
            h(
              "div",
              { className: "status-right" },
              // The summary runs on the host and outlives the menu that started it, so the bar rides just
              // left of the view switch — always on screen, next to the controls. The component
              // subscribes by itself, so a running batch repaints this bar and nothing else.
              h(SummaryRunProgress, { onError: setErrorText }),
              h(
                "div",
                { className: "viewswitch" },
                h("button", { type: "button", className: "vsw" + (view === "details" ? " on" : ""), title: T("sidebar.details"), onClick: () => setView("details") }, h(Icon, { name: "details", size: 13 })),
                h("button", { type: "button", className: "vsw" + (view === "icons" ? " on" : ""), title: T("sidebar.icons"), onClick: () => setView("icons") }, h(Icon, { name: "grid", size: 13 })),
              ),
            ),
          ),
          // Popovers live *inside* the shell so the --sm-* token bridge and the theme apply to them;
          // the CSS positioning is viewport-fixed, so being a descendant costs nothing.
          h(CommandMenu, { anchor: more, items: moreItems, onClose: () => setMore(null) }),
          h(CommandMenu, { anchor: sortOpen, items: sortItems, onClose: () => setSortOpen(null) }),
          h(CommandMenu, { anchor: createOpen, items: createItems, onClose: () => setCreateOpen(null) }),
          h(CommandMenu, {
            anchor: contextMenu,
            items: contextMenu?.items ?? [],
            onClose: () => setContextMenu(null),
          }),
          // The dialog host is not here: it is mounted with the sidebar entry (DialogChannel), so a
          // dialog asked for from DSH's own row menu survives that menu closing. The filter dialog
          // and its menus still render inside the shell, to inherit its token scope.
          h(FilterDialog, {
            open: filterOpen,
            value: filter,
            library: data?.tagLibrary ?? EMPTY_LIST,
            active: filterActive,
            onApply: (next) => {
              setFilter(next);
              setFilterOpen(false);
              setHint(T("sidebar.filterApplied"));
            },
            // Clear-filter drops the filter in effect and closes in one step: the alternative — read the
            // dialog, find everything already unchecked, press apply — is a second errand.
            onClear: () => {
              setFilter({ ...EMPTY_FILTER });
              setFilterOpen(false);
              setHint(T("sidebar.filterCleared"));
            },
            onClose: () => setFilterOpen(false),
          }),
          h(SearchScopeDialog, {
            open: scopeOpen,
            value: searchScopes,
            onApply: (next) => {
              setSearchScopes(normalizeSearchScopes(next));
              setScopeOpen(false);
              setHint(T("sidebar.searchRangeApplied"));
            },
            onClose: () => setScopeOpen(false),
            // Search index settings: close first, then go; leaving the dialog open under a page about to
            // unmount would strand it there on the way back.
            onManage: () => {
              setScopeOpen(false);
              openSettingsPage();
            },
          }),
      );

      // One surface: the scrim (invisible at the default dim=0) behind the card. The side rail renders in
      // place: the tab body is already in the page, so a portal would only move the panel out of its
      // own pane.
      return docked ? shell : portalFragment([scrim, shell]);
    }

    // Keeps a failed panel from taking the sidebar entry down with it: a plugin slot is one React
    // subtree, so without a boundary a throw in `Panel` unmounts the whole slot and the sidebar button
    // goes with it ("clicked the entry, it crashed, then the entry was gone"). It drops back to closed and shows a readable message.
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error) {
        // Do NOT close the store here: closing unmounts the boundary together with the panel, so the
        // message flashes and the user is left with a button that seems to do nothing.
        try {
          console.error("[session-navigator] panel render failed", error);
        } catch {
          /* logging must never mask the original error */
        }
      }

      render() {
        if (this.state.error) {
          // Portaled like the panel: the sidebar clips its own subtree, and a fixed element inside a
          // transformed ancestor is clipped too.
          return portalFragment([h(
            "div",
            { className: "se-crash", role: "alert" },
            h("div", { className: "t" }, T("sidebar.panelFailedRender")),
            h("div", { className: "s" }, String(this.state.error?.message ?? this.state.error)),
            h(
              "div",
              { className: "row-btns" },
              h(
                "button",
                {
                  type: "button",
                  className: "act",
                  onClick: () => this.setState({ error: null }),
                },
                T("common.retry"),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "act",
                  onClick: () => requestPanelClose("user"),
                },
                T("common.close"),
              ),
            ),
          )]);
        }
        return this.props.children;
      }
    }

    // ── the arithmetic behind a free rectangle ──────────────────────────────────────────────────
    // A gesture works in pixels — the pointer reports them — while the document keeps a share of the window
    // and a rule for how to read the size. rectPx and encodeRect are the two directions, adaptRect re-reads
    // one under the other rule, and clampedFree / resizedFree are what a gesture may do to the pixels in
    // between. They sit outside Panel because the panel is driven by pointer events, and what is worth
    // pinning down is where a rectangle stops, not which event carried the pointer there.
    /** The floor for a resize, mirrored from MODAL_FREE_MIN in src/domain/settings.js: the client cannot
     * import a host module, and it has to clamp while the pointer is down, not after the write. */
    const freeMin = Object.freeze({ width: 560, height: 360 });
    /** One axis as a low/high pair, written so a viewport smaller than the floor cannot invert it: a high
     * below the low means the low wins rather than the range flipping. */
    const clampAxis = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
    /** Keep a rectangle on screen: a card whose titlebar is dragged above the window cannot be picked up
     * again, and a resize is not allowed to leave a sliver of a panel behind. The 8px of slack is the
     * shadow's; a viewport of zero (unit tests, SSR) clamps nothing, the same as the floating ball. */
    function clampedFree(rect, view = viewportSize()) {
      const safeTop = view.top > 0 ? view.top : 0;
      const width = Math.round(clampAxis(rect.width, freeMin.width, Math.max(freeMin.width, view.width - 8)));
      const height = Math.round(clampAxis(rect.height, freeMin.height, Math.max(freeMin.height, view.height - safeTop - 8)));
      return {
        left: Math.round(clampAxis(rect.left, 0, Math.max(0, view.width - width))),
        top: Math.round(clampAxis(rect.top, safeTop, Math.max(safeTop, view.height - height))),
        width,
        height,
      };
    }
    /** The stylesheet's centred default box in pixels: width min(1100px, 94vw), height min(720px, 90vh),
     * centred below the same safe top, and clamped like any other rectangle. A maximised card whose drag
     * begins before any rectangle was ever stored restores to this box, not to nothing. */
    function centeredFreeBox(view) {
      const safeTop = view.top > 0 ? view.top : 0;
      const width = Math.min(1100, view.width * 0.94);
      const height = Math.min(720, view.height * 0.9);
      return clampedFree(
        {
          left: (view.width - width) / 2,
          top: safeTop + (view.height - safeTop - height) / 2,
          width,
          height,
        },
        view,
      );
    }
    /** Where a maximised card lands when its titlebar is dragged. Windows restores the window at its
     * previous size and keeps the pointer at the same share of the width, so the titlebar stays under the
     * hand instead of the box jumping to a corner; the restored top edge is the safe top the maximised box
     * occupied, which preserves the pointer's offset inside the unchanged titlebar. */
    function restoredFree(box, pointerX, view) {
      const share = view.width > 0 ? clampAxis(pointerX / view.width, 0, 1) : 0.5;
      return clampedFree(
        {
          left: pointerX - box.width * share,
          top: view.top > 0 ? view.top : 0,
          width: box.width,
          height: box.height,
        },
        view,
      );
    }
    /** A border resize moves both edges of the pair its direction names and leaves the other pair where it
     * is, so the card grows away from the side that stayed put instead of sliding. Pulling a west edge in
     * stops at the floor with the *right* edge fixed; dragging that right edge along would make the panel
     * jump under a pointer that is still travelling left. */
    function resizedFree(from, dx, dy, dir) {
      const view = viewportSize();
      const safeTop = view.top > 0 ? view.top : 0;
      const west = dir.includes("w");
      const east = dir.includes("e");
      const north = dir.includes("n");
      const south = dir.includes("s");
      let left = from.left;
      let right = from.left + from.width;
      let top = from.top;
      let bottom = from.top + from.height;
      if (west) left = clampAxis(left + dx, 0, Math.max(0, right - freeMin.width));
      if (east) right = clampAxis(right + dx, left + freeMin.width, Math.max(left + freeMin.width, view.width - 8));
      if (north) top = clampAxis(top + dy, safeTop, Math.max(safeTop, bottom - freeMin.height));
      if (south) bottom = clampAxis(bottom + dy, top + freeMin.height, Math.max(top + freeMin.height, view.height - 8));
      return {
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(right - left),
        height: Math.round(bottom - top),
      };
    }
    /** The two units a stored rectangle can carry, mirrored from MODAL_SIZING for the same reason as the
     * floor: the client cannot import a host module. */
    const FREE_UNITS = Object.freeze(["fixed", "percent"]);
    /** A share, kept to the four places the document rounds to, so a rectangle read back is the one stored. */
    const toShare = (value, total) => (total > 0 ? Math.round((value / total) * 1e4) / 1e4 : 0);
    /** Pixels the pointer produced, written the way the document keeps them: the position always a share of
     * the window, the size a share only under `percent`. */
    function encodeRect(px, unit, view) {
      return {
        unit: unit === "percent" ? "percent" : "fixed",
        left: toShare(px.left, view.width),
        top: toShare(px.top, view.height),
        width: unit === "percent" ? toShare(px.width, view.width) : Math.round(px.width),
        height: unit === "percent" ? toShare(px.height, view.height) : Math.round(px.height),
      };
    }
    /** A stored rectangle in pixels for the window in hand, clamped like any other: the card may not be
     * smaller than the floor, wider than the screen, or hanging off an edge. A percent rectangle needs a
     * window to be a share of, so an unmeasured one (unit tests, SSR) leaves it unplaced rather than guessing
     * at a size the first real frame would contradict. */
    function rectPx(rect, view) {
      const rawWidth = rect.unit === "percent" ? rect.width * view.width : rect.width;
      const rawHeight = rect.unit === "percent" ? rect.height * view.height : rect.height;
      if (!(view.width > 0) || !(view.height > 0)) {
        return rect.unit === "percent"
          ? null
          : { left: 0, top: 0, width: Math.round(rawWidth), height: Math.round(rawHeight) };
      }
      const width = Math.round(clampAxis(rawWidth, freeMin.width, Math.max(freeMin.width, view.width - 8)));
      const safeTop = view.top > 0 ? view.top : 0;
      const height = Math.round(clampAxis(rawHeight, freeMin.height, Math.max(freeMin.height, view.height - safeTop - 8)));
      return {
        left: Math.round(clampAxis(rect.left * view.width, 0, Math.max(0, view.width - width))),
        top: Math.round(clampAxis(rect.top * view.height, safeTop, Math.max(safeTop, view.height - height))),
        width,
        height,
      };
    }
    /** A stored rectangle re-expressed under another rule: the same pixels, read back under the other unit.
     * Switching fixed ↔ percent changes what the numbers mean, never what the card looks like — and a card
     * opened after a switch converts here, before it is painted. */
    function adaptRect(rect, unit, view) {
      if (!rect || rect.unit === unit) return rect;
      const px = rectPx(rect, view);
      return px ? encodeRect(px, unit, view) : rect;
    }
    /** The rectangle the last paint used, for the frame before the host's answer arrives. A hint, not a
     * setting: the document wins as soon as it lands, and a hint the document denies is dropped. */
    function cachedFreeRect() {
      const cached = readLayout().panelRect;
      if (!cached || typeof cached !== "object" || !FREE_UNITS.includes(cached.unit)) return null;
      const numbers = [cached.left, cached.top, cached.width, cached.height].map(Number);
      return numbers.every((number) => Number.isFinite(number)) ? cached : null;
    }
    /** Whether the card may be drawn yet. Its place is one of two rectangles — the one the document holds, or
     * the one this run last painted — and until one of them exists a frame would be the stylesheet's centred
     * box, which the answer then moves. A docked card is sized by the host's pane and never waits, and an
     * answer that failed is drawn anyway: an error has to have a surface to appear on. */
    function placementReady({ docked, phase, rect }) {
      return docked === true || Boolean(rect) || phase !== "loading";
    }
    /** The eight handles, sides before corners so a corner wins where they meet. */
    const FREE_HANDLES = Object.freeze(["n", "e", "s", "w", "nw", "ne", "sw", "se"]);
    /** Which class a handle wears: one letter is a side, two are a corner of that pair. */
    function freeHandleClass(dir) {
      return (dir.length === 1 ? "se-edge se-edge-" : "se-corner se-corner-") + dir;
    }

    // ── Sidebar footer entry + floating ball ──────────────────────────────────────
    // The plugin's own mark: a folder, because the explorer is a folder-shaped place. Three-rules
    // icons read as a generic "menu", indistinguishable from DSH's own list controls.
    function entryGlyph(size) {
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.4,
        "aria-hidden": "true",
        style: { flex: "0 0 auto", display: "block" },
      },
        h("path", { d: "M2 4.4h4l1.2 1.6H14V13H2z", strokeLinejoin: "round" }),
      );
    }

    // The face of the floating ball. Names are file stems and the route table serves exactly these
    // five, so normalising here keeps a stale store value from becoming a 404 image in the corner.
    function ballArt(style) {
      const face = BALL_STYLES.includes(style) ? style : "folder";
      return API + "/ui/ball-" + face + ".png";
    }

    // ── the floating ball's position ────────────────────────────────────────────────────────
    // The ball is a real ball: it can be thrown anywhere in the window. Where it lands is view state,
    // not a preference — it belongs to this browser, so it lives in localStorage (a second window
    // must not inherit a spot that only makes sense on this screen).
    const BALL_SIZE = 64;
    const BALL_GAP = 8;
    const BALL_SPOT_KEY = "session-navigator.ball-spot";
    // The feel follows dsh-pet 0.3.8 (src/shared/physics.ts): gravity pulls down, walls keep 78% of
    // the speed, only the floor rubs off horizontal motion. No air drag — the old 4.2/s exponential
    // bleed made a throw feel like pushing through treacle. Units: pixels and milliseconds.
    const BALL_GRAVITY = 0.0014;          // px/ms² (dsh-pet 1400 px/s²)
    const BALL_RESTITUTION = 0.78;        // dsh-pet RESTITUTION
    const BALL_GROUND_FRICTION = 0.0025;  // per ms (dsh-pet 2.5/s)
    const BALL_REST_VY = 0.04;            // px/ms (dsh-pet 40 px/s)
    const BALL_REST_VX = 0.015;           // px/ms (dsh-pet 15 px/s)
    const BALL_MAX_STEP = 50;             // ms (dsh-pet MAX_STEP_DT)
    // A release is measured over the last 150ms, never from one pointermove; a
    // pause before letting go is a placement, and a slow drag does not throw.
    const BALL_VELOCITY_WINDOW = 150;     // ms (dsh-pet RELEASE_WINDOW_MS)
    const BALL_VELOCITY_SPAN = 20;        // ms (dsh-pet MIN_SPAN_MS)
    const BALL_SEGMENT_MIN = 8;           // ms (dsh-pet SEG_MIN_DT_MS)
    const BALL_PEAK_WEIGHT = 0.5;         // dsh-pet PEAK_WEIGHT
    const BALL_ACCEL_REF = 8000;          // px/s² (dsh-pet ACCEL_REF)
    const BALL_ACCEL_GAIN = 0.6;          // dsh-pet ACCEL_GAIN_MAX
    const BALL_THROW_MIN = 500;           // px/s (dsh-pet DEAD_ZONE_SPEED)
    const BALL_MAX_SPEED = 3600;          // px/s (dsh-pet MAX_THROW_SPEED)
    // The spot is kept twice over: `ballSpot` in pixels (a throw integrates in pixels), `ballRatio` as
    // a fraction of the travel the ball has (viewport minus the ball and both gaps). The fraction
    // survives a resize and is what localStorage keeps, so the spot means the same in a smaller window.
    let ballRatio = null;
    let ballSpot = readBallSpot();
    let ballThrown = false;
    let ballCaught = false;
    let glideFrame = 0;
    let glideStop = null;

    function viewportSize() {
      if (typeof window === "undefined") return { width: 0, height: 0 };
      return { width: window.innerWidth || 0, height: window.innerHeight || 0, top: frameTopInset() };
    }

    /** DSH's upper chrome is a CSS length, not a number JS can read from the custom property. A zero-size probe
     * with the same safe-top padding as the centred and maximized cards resolves it to pixels; without a layout
     * engine (tests, SSR) the inset is zero. */
    let topProbe = null;
    function frameTopInset() {
      if (typeof getComputedStyle !== "function" || typeof document === "undefined" || !document.body) return 0;
      if (!topProbe) {
        topProbe = document.createElement("div");
        topProbe.setAttribute("aria-hidden", "true");
        topProbe.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;padding-top:var(--dsh-frame-top-clearance, max(24px, var(--dsh-frame-overlay-top, 24px)))";
        document.body.appendChild(topProbe);
      }
      const inset = Number.parseFloat(getComputedStyle(topProbe).paddingTop);
      return Number.isFinite(inset) && inset > 0 ? inset : 0;
    }

    // Keep the whole ball on screen. A viewport of zero means there is no layout to clamp against
    // (unit tests, SSR), so the raw spot is returned unchanged.
    function clampBall(left, top, width, height) {
      if (!(width > 0) || !(height > 0)) return { left, top };
      return {
        left: Math.min(Math.max(BALL_GAP, left), Math.max(BALL_GAP, width - BALL_SIZE - BALL_GAP)),
        top: Math.min(Math.max(BALL_GAP, top), Math.max(BALL_GAP, height - BALL_SIZE - BALL_GAP)),
      };
    }

    /** How far the ball's corner can travel on each axis, which is what a ratio divides by. */
    function ballTravel(view) {
      return {
        x: Math.max(0, (view?.width || 0) - BALL_SIZE - 2 * BALL_GAP),
        y: Math.max(0, (view?.height || 0) - BALL_SIZE - 2 * BALL_GAP),
      };
    }

    // A pixel spot as a fraction of that travel: 0 is hard against the top/left margin, 1 against the
    // bottom/right. `null` without a layout (unit tests, SSR) — a fraction of zero travel means
    // nothing, so the spot stays pixels.
    function ratioOf(spot) {
      if (!spot) return null;
      const travel = ballTravel(viewportSize());
      const clamp01 = (value) => Math.min(Math.max(value, 0), 1);
      return {
        x: travel.x > 0 ? clamp01((spot.left - BALL_GAP) / travel.x) : 0,
        y: travel.y > 0 ? clamp01((spot.top - BALL_GAP) / travel.y) : 0,
        scalable: travel.x > 0 || travel.y > 0,
      };
    }

    /** The inverse: a fraction back to pixels this window can draw. */
    function spotOf(ratio) {
      if (!ratio || ratio.scalable !== true) return null;
      const view = viewportSize();
      const travel = ballTravel(view);
      const clamp01 = (value) => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1);
      return clampBall(
        Math.round(BALL_GAP + clamp01(ratio.x) * travel.x),
        Math.round(BALL_GAP + clamp01(ratio.y) * travel.y),
        view.width,
        view.height,
      );
    }

    // The speed of the gesture, not of the last pointermove: a fast drag often ends with a one-pixel
    // correction, and reading only the last segment would throw it away and make the ball feel dead.
    // Window, peak weight and acceleration gain are dsh-pet's; a pause before release throws nothing.
    function throwVelocity(samples, now) {
      const recent = samples.filter((sample) => sample.at >= now - BALL_VELOCITY_WINDOW);
      if (recent.length < 2) return { vx: 0, vy: 0 };
      const first = recent[0];
      const last = recent[recent.length - 1];
      const span = Math.max(BALL_VELOCITY_SPAN, last.at - first.at);
      const baseVx = ((last.x - first.x) / span) * 1000;
      const baseVy = ((last.y - first.y) / span) * 1000;
      const baseSpeed = Math.hypot(baseVx, baseVy);
      if (baseSpeed < 1e-6) return { vx: 0, vy: 0 };
      // Segment speeds catch a flick whose displacement sits in a short slice of the window; the last
      // segment's acceleration adds up to 60% to a throw still speeding up when the finger lifted.
      const segments = [];
      let px = first.x;
      let py = first.y;
      let pt = first.at;
      for (const sample of recent.slice(1)) {
        const dt = sample.at - pt;
        if (dt < BALL_SEGMENT_MIN) continue;
        segments.push({ speed: (Math.hypot(sample.x - px, sample.y - py) / dt) * 1000, at: sample.at });
        px = sample.x;
        py = sample.y;
        pt = sample.at;
      }
      const peakSpeed = segments.length ? Math.max(...segments.map((segment) => segment.speed)) : baseSpeed;
      let accel = 0;
      if (segments.length >= 2) {
        const firstSegment = segments[0];
        const lastSegment = segments[segments.length - 1];
        accel = (lastSegment.speed - firstSegment.speed) / Math.max((lastSegment.at - firstSegment.at) / 1000, BALL_VELOCITY_SPAN / 1000);
      }
      const gain = 1 + Math.min(Math.max(accel, 0) / BALL_ACCEL_REF, 1) * BALL_ACCEL_GAIN;
      const beforeClamp = ((1 - BALL_PEAK_WEIGHT) * baseSpeed + BALL_PEAK_WEIGHT * peakSpeed) * gain;
      const speed = softClampSpeed(beforeClamp);
      if (speed < BALL_THROW_MIN) return { vx: 0, vy: 0 };
      return { vx: (baseVx / baseSpeed) * speed / 1000, vy: (baseVy / baseSpeed) * speed / 1000 };
    }

    /** dsh-pet's soft ceiling: every speed stays distinct, none reaches the cap. */
    function softClampSpeed(speed) {
      if (!(speed > 0)) return 0;
      return BALL_MAX_SPEED * (1 - Math.exp(-speed / BALL_MAX_SPEED));
    }

    // One tick of the thrown ball: gravity, move, then the four edges. Pure so the tests can throw it
    // without a DOM, a timer or a frame. `bounced` marks a real impact worth squashing; `atRest` says
    // the ball is on the floor and slow enough for the frame loop to stop.
    function ballStep(state, dt, view) {
      const step = Math.min(Math.max(dt, 0), BALL_MAX_STEP);
      let vx = state.vx;
      let vy = state.vy + BALL_GRAVITY * step;
      let left = state.left + vx * step;
      let top = state.top + vy * step;
      const maxLeft = Math.max(BALL_GAP, view.width - BALL_SIZE - BALL_GAP);
      const maxTop = Math.max(BALL_GAP, view.height - BALL_SIZE - BALL_GAP);
      let bounced = false;
      if (left < BALL_GAP) {
        left = BALL_GAP;
        bounced = Math.abs(vx) > 0.12;
        vx = Math.abs(vx) * BALL_RESTITUTION;
      } else if (left > maxLeft) {
        left = maxLeft;
        bounced = Math.abs(vx) > 0.12;
        vx = -Math.abs(vx) * BALL_RESTITUTION;
      }
      if (top < BALL_GAP) {
        top = BALL_GAP;
        bounced = bounced || Math.abs(vy) > 0.12;
        vy = Math.abs(vy) * BALL_RESTITUTION;
      } else if (top >= maxTop) {
        top = maxTop;
        const impact = Math.abs(vy);
        // Only the floor rubs: a ball skidding along it slows, then stops.
        vx *= Math.max(0, 1 - BALL_GROUND_FRICTION * step);
        if (impact < BALL_REST_VY) vy = 0;
        else vy = -impact * BALL_RESTITUTION;
        bounced = bounced || impact > 0.12;
      }
      const speed = Math.hypot(vx, vy);
      const atRest =
        (top >= maxTop - 1 && Math.abs(vy) < 0.001 && Math.abs(vx) < BALL_REST_VX)
        || (bounced && speed < BALL_REST_VY && Math.abs(vy) < 0.001);
      return { left, top, vx, vy, bounced, atRest };
    }

    // Read the remembered spot. Two shapes live in storage: v2 names the fraction (`{v:2,x,y}`), v1
    // the pixels of whatever window wrote it. Both are read, so an update keeps the ball where the
    // user left it; a v1 record becomes a fraction here and the next save writes v2.
    function readBallSpot() {
      try {
        const raw = globalThis.localStorage?.getItem(BALL_SPOT_KEY);
        if (!raw) return null;
        const saved = JSON.parse(raw);
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
          const ratio = { x: saved.x, y: saved.y, scalable: true };
          const spot = spotOf(ratio);
          if (!spot) return null;
          ballRatio = ratioOf(spot);
          return spot;
        }
        if (!Number.isFinite(saved?.left) || !Number.isFinite(saved?.top)) return null;
        const view = viewportSize();
        return clampBall(saved.left, saved.top, view.width, view.height);
      } catch {
        return null;
      }
    }

    // Write the spot down. The fraction is preferred — it still means the same in a window of another
    // size; without a layout to divide by (unit tests, SSR) the pixels go in as the v1 shape.
    function saveBallSpot() {
      if (!ballSpot) return;
      ballRatio = ratioOf(ballSpot);
      const record = ballRatio?.scalable === true
        ? {
          v: 2,
          x: Math.round(ballRatio.x * 1e6) / 1e6,
          y: Math.round(ballRatio.y * 1e6) / 1e6,
        }
        : { left: ballSpot.left, top: ballSpot.top };
      try {
        globalThis.localStorage?.setItem(BALL_SPOT_KEY, JSON.stringify(record));
      } catch {
        // Forgetting where the ball was is cheaper than breaking the click: storage can be full or
        // switched off entirely.
      }
    }

    function ballStyle() {
      // The layer is click-through on purpose; this opt-in makes the ball itself hittable even if
      // the stylesheet loads late.
      const base = { pointerEvents: "auto" };
      if (!ballSpot) return base;
      // A window that shrank after the throw would leave the ball outside the viewport; the render
      // path re-clamps for free.
      const view = viewportSize();
      ballSpot = clampBall(ballSpot.left, ballSpot.top, view.width, view.height);
      ballRatio = ratioOf(ballSpot);
      return {
        ...base,
        left: ballSpot.left + "px",
        top: ballSpot.top + "px",
        right: "auto",
        bottom: "auto",
      };
    }

    // Stop a ball that is still flying; returns whether there was anything to stop, so a press on a
    // moving ball reads as catching it rather than as a click that opens the panel.
    function stopGlide(persist, node) {
      if (!glideFrame && !glideStop) return false;
      if (glideFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(glideFrame);
      glideFrame = 0;
      glideStop = null;
      if (node?.style) node.style.transform = "";
      if (persist && ballSpot) saveBallSpot();
      return true;
    }

    // Throw: keep moving after the pointer lets go, let gravity pull the ball down, bounce it off the
    // edges with restitution, rub speed off along the floor and squash a little on impact. The spot is
    // saved at release and at settle, so a reload mid-flight puts it back on screen.
    function glideBall(node, vx, vy) {
      // A throw is the control's own feedback, not decoration: reduced motion still gets the flight,
      // only the squash below is optional. Zero speed is a placement, not a throw — no frames start.
      if (!(Math.hypot(vx, vy) >= BALL_THROW_MIN / 1000)) return;
      if (!ballSpot || typeof requestAnimationFrame !== "function") return;
      const view = viewportSize();
      if (!(view.width > 0) || !(view.height > 0)) return;
      let state = { left: ballSpot.left, top: ballSpot.top, vx, vy };
      let last = performance.now();
      const write = () => {
        ballSpot = { left: Math.round(state.left), top: Math.round(state.top) };
        // The fraction follows the flight tick by tick: a settle saves it, a mid-air reload saves the
        // release below.
        ballRatio = ratioOf(ballSpot);
        if (node.style) {
          node.style.left = ballSpot.left + "px";
          node.style.top = ballSpot.top + "px";
          node.style.right = "auto";
          node.style.bottom = "auto";
        }
      };
      const squash = (sx) => {
        if (typeof node.animate !== "function") return;
        if (typeof globalThis.matchMedia === "function"
          && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        node.animate(
          [{ transform: "scale(" + sx + "," + (2 - sx).toFixed(2) + ")" }, { transform: "scale(1)" }],
          { duration: 180, easing: "ease-out" },
        );
      };
      const settle = () => {
        glideFrame = 0;
        glideStop = null;
        write();
        saveBallSpot();
        if (node.style) node.style.transform = "";
        squash(1.06);
      };
      const step = (now) => {
        // The setting can change while the ball is in the air; "no physics" must stop the flight, not
        // wait for it to land.
        if (!entryPhysics.on) { stopGlide(true, node); return; }
        const dt = Math.min(BALL_MAX_STEP, Math.max(0, now - last));
        last = now;
        const next = ballStep(state, dt, view);
        state = { left: next.left, top: next.top, vx: next.vx, vy: next.vy };
        write();
        if (next.bounced) squash(1.1);
        if (next.atRest) { settle(); return; }
        glideFrame = requestAnimationFrame(step);
      };
      glideStop = settle;
      glideFrame = requestAnimationFrame(step);
    }

    // Drag, in one piece of geometry: pointerdown remembers the corner, pointermove turns the delta
    // into a clamped left/top, pointerup writes it down. A press that travelled under 4px is still a
    // click — that threshold is what lets one button both open the panel and be thrown.
    function dragBall(event) {
      if (event.button !== 0) return;
      const node = event.currentTarget;
      if (!node || typeof node.addEventListener !== "function") return;
      // A flying ball stops under the finger; the click trailing this press belongs to the catch, not
      // to opening the panel.
      if (stopGlide(true, node)) ballCaught = true;
      const rect = node.getBoundingClientRect?.() ?? { left: 0, top: 0 };
      const startX = event.clientX;
      const startY = event.clientY;
      let moved = false;
      const samples = [{ x: startX, y: startY, at: performance.now() }];

      const onMove = (move) => {
        const dx = move.clientX - startX;
        const dy = move.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        samples.push({ x: move.clientX, y: move.clientY, at: performance.now() });
        if (samples.length > 16) samples.shift();
        if (node.classList) node.classList.add("dragging");
        const view = viewportSize();
        ballSpot = clampBall(rect.left + dx, rect.top + dy, view.width, view.height);
        ballRatio = ratioOf(ballSpot);
        if (node.style) {
          node.style.left = ballSpot.left + "px";
          node.style.top = ballSpot.top + "px";
          node.style.right = "auto";
          node.style.bottom = "auto";
        }
      };

      const finish = () => {
        node.removeEventListener("pointermove", onMove);
        node.removeEventListener("pointerup", finish);
        node.removeEventListener("pointercancel", finish);
        if (node.classList) node.classList.remove("dragging");
        if (moved) {
          ballThrown = true;
          ballCaught = false;
          // Remember where the hand let go even if the ball keeps flying: a mid-air reload must not
          // resurrect the previous window's spot.
          saveBallSpot();
          if (entryPhysics.on) {
            const { vx, vy } = throwVelocity(samples, performance.now());
            // A placement is not a throw: below the threshold the ball hovers where the hand left it.
            if (vx || vy) glideBall(node, vx, vy);
          }
          // The click that follows this pointerup belongs to the throw; clear the flag afterwards so
          // the next press is a plain click again.
          setTimeout(() => { ballThrown = false; }, 0);
        }
      };

      node.addEventListener("pointermove", onMove);
      node.addEventListener("pointerup", finish);
      node.addEventListener("pointercancel", finish);
      // No preventDefault here: cancelling pointerdown can swallow the click a throw-less press still
      // owes the button. touch-action:none and user-select:none already stop scrolling and selecting.
      node.setPointerCapture?.(event.pointerId);
    }


    // A resize does not necessarily re-render the footer, so the mounted ball is moved by hand. The
    // listener reads ballSpot, never the DOM, and re-derives the pixels from the fraction instead of
    // re-clamping, so a growing window keeps the same *proportion* (re-clamping pinned it to an edge).
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => {
        if (!ballSpot && !ballRatio) return;
        const node = globalThis.document?.querySelector?.(".se-ball");
        stopGlide(false, node);
        ballSpot = spotOf(ballRatio) ?? ballSpot;
        if (!ballSpot) return;
        ballRatio = ratioOf(ballSpot);
        if (node?.style) {
          node.style.left = ballSpot.left + "px";
          node.style.top = ballSpot.top + "px";
          node.style.right = "auto";
          node.style.bottom = "auto";
        }
      });
    }

    function FooterAction(props) {
      const t = typeof props.t === "function" ? props.t : identityT;
      const open = useSyncExternalStore(
        panelStore.subscribe,
        panelStore.getSnapshot,
        panelStore.getSnapshot,
      );
      // side rail: a docked panel is open in DSH's own column, and the overlay has to know or the
      // explorer would be painted twice. Subscribed rather than read at render, because the dock
      // mounts a tick after `open` flips.
      const dockOnScreen = useSyncExternalStore(
        dockOnScreenStore.subscribe,
        dockMounted,
        dockMounted,
      );
      const entry = useSyncExternalStore(
        entryMode.subscribe,
        entryMode.snapshot,
        entryMode.snapshot,
      );
      const physics = useSyncExternalStore(
        entryPhysics.subscribe,
        entryPhysics.snapshot,
        entryPhysics.snapshot,
      );
      const art = useSyncExternalStore(
        entryStyle.subscribe,
        entryStyle.snapshot,
        entryStyle.snapshot,
      );
      // open-panel is dispatched from the plugin root (24-entry-point): it must answer while the panel is
      // shut, and with entry position = off nothing else is on screen — a listener here would unmount
      // with the footer. Read once on the first mount: the store's default (bottom-left) is only a guess.
      useEffect(() => {
        void refreshEntryMode();
      }, []);
      const wide = props.wide !== false;
      // The ball stays on top while the panel is open: it must never be buried, so it may also close
      // what it opened. Off (entry === "off") draws neither shape — the keyboard is the way in,
      // see the panel.open handler below.
      const showButton = entry === "sidebar" || entry === "both";
      // The detached window is the panel already; a second floating entry there
      // has nothing to open, and it would sit on top of the window it belongs to.
      const showBall = (entry === "ball" || entry === "both") && !windowHost();
      // physics off, or the ball hidden by another entry mode, has to stop a
      // flight already in progress. A ball that is merely sitting in the air
      // stays there: placement and throwing are different gestures.
      useEffect(() => {
        const node = globalThis.document?.querySelector?.(".se-ball") ?? null;
        if (!physics || !showBall) stopGlide(true, node);
      }, [physics, showBall]);
      return h(React.Fragment, null,
        showButton
          ? h("button", {
              type: "button",
              className: "se-footerBtn" + (wide ? "" : " se-footerBtn-rail"),
              title: wide ? undefined : t("footerLabel"),
              "aria-label": t("footerLabel"),
              "aria-expanded": open,
              // default open mode decides where a *launch* lands — the same setting the More menu
              // honours — but the button still takes back what it opened: one control must not leave
              // two windows in front of the user with no way to tell which one is live.
              onClick: () => {
                if (open) {
                  requestPanelClose("user");
                  return;
                }
                void launchExplorer();
              },
            },
            entryGlyph(wide ? 14 : 18),
            wide ? h("span", { className: "se-footerBtn-label" }, t("footerLabel")) : null,
          )
          : null,
        showBall
          ? portalBall(
              h("button", {
                type: "button",
                className: "se-ball",
                style: ballStyle(),
                "data-style": art,
                title: t("footerLabel"),
                "aria-label": t("footerLabel"),
                "aria-expanded": open,
                onPointerDown: dragBall,
                onClick: () => {
                  // Catching a flying ball and landing a throw are both
                  // gestures, not presses: neither may open the panel.
                  if (ballCaught) {
                    ballCaught = false;
                    return;
                  }
                  if (ballThrown) {
                    ballThrown = false;
                    return;
                  }
                  if (open) {
                    requestPanelClose("user");
                    return;
                  }
                  void launchExplorer();
                },
              },
              h("img", {
                className: "se-ball-face",
                src: ballArt(art),
                alt: "",
                "aria-hidden": "true",
                draggable: false,
              }),
              ),
            )
          : null,
        // side rail: a docked panel is drawn by the host's own pane, so the overlay stands down while
        // one is on screen — otherwise the explorer is painted twice, once over the conversation it
        // stands beside.
        open && !dockOnScreen ? h(PanelBoundary, null, h(Panel, { t })) : null,
        // mount container: a companion plugin's element, filled through the same tree so no second React
        // root has to exist anywhere.
        h(DockPortal, { t }),
        // update notes: mounted with the entry, so an announcement lands when DSH starts instead of
        // waiting for the panel to open. It portals to the page root: the sidebar clips its subtree.
        h(NotesGate, { t }),
        // the guide: mounted with the entry for the same reason — a first launch has to be asked where
        // the plugin should live before the panel opens. It asks once per version, then stands down.
        h(GuideGate),
        // Always mounted, so cancel/delete from DSH's own row menu lands on a host that outlives it.
        h(DialogChannel),
      );
    }
