      // ── shortcuts, pins, export, reveal ─────────────────────────────────
      const addShortcutTo = useCallback(
        (parent, kind, targetId) => {
          if (!parent || !targetId) return;
          mutate(() => apiSend("POST", "/shortcuts", { parent, kind, targetId }), T("export.shortcutAddedStays"));
        },
        [mutate],
      );

      /** The same, for several sessions at once (a drag of a checked set). */
      const addShortcutMany = useCallback(
        (parent, kind, targetIds) => {
          const ids = Array.isArray(targetIds) ? targetIds.filter(Boolean) : [];
          if (!parent || ids.length === 0) return;
          mutate(async () => {
            for (const id of ids) await apiSend("POST", "/shortcuts", { parent, kind, targetId: id });
          }, T("export.addedShortcutsStay", [ids.length]));
        },
        [mutate],
      );

      /** Add a *container* to favorites / todos by reference. A workspace keeps its own id space (DSH's), a
       * folder its node id, so the kind is read off the node instead of assumed from the caller. */
      const addShortcutForNode = useCallback(
        (parent, nodeId) => {
          const node = tree?.nodes?.[nodeId] ?? null;
          if (!parent || !node) return;
          if (node.kind === "shortcut") {
            setHint(T("export.shortcutCannotGoFavoritesToDo"));
            return;
          }
          const kind = node.type === "workspace" ? "workspace" : "folder";
          const targetId = kind === "workspace" ? node.workspaceId ?? node.id : node.id;
          addShortcutTo(parent, kind, targetId);
        },
        [addShortcutTo, tree],
      );

      // Favorites / todos are the pages where a row *is* a membership, so "where does this live originally" is a
      // question that only arises there.
      const memberScope = scope === FIXED.favorites || scope === FIXED.todos;

      /** Where "create shortcut here" files the reference: the container the user stands in and nowhere else.
       * Views (root, all sessions) are not containers and membership pages (favorites, todos) take references by
       * drag and by the star in the session header, so both explain themselves instead of quietly filing. */
      const shortcutParent =
        tree?.nodes?.[scope]?.accepts?.shortcut && !memberScope ? scope : null;

      /** Create a shortcut for one entity, in the container the user is standing in. */
      const createShortcutHere = useCallback(
        (kind, id) => {
          if (!id) return;
          if (!shortcutParent) {
            setHint(T("export.shortcutNeedsContainerEnterFolderWorkspaceFirst"));
            return;
          }
          if (kind === "session") {
            addShortcutTo(shortcutParent, "session", id);
            return;
          }
          // A workspace's tree id is its native id with the `w-` prefix; the
          // shortcut stores the native id, which is what `addShortcutForNode` reads.
          addShortcutForNode(shortcutParent, kind === "workspace" ? "w-" + id : id);
        },
        [addShortcutForNode, addShortcutTo, setHint, shortcutParent],
      );


      /** Drop whatever is being dragged onto a fixed rail entry. The rail entries carry the host's answers, so
       * nothing here names a fixed id: ungrouped takes sessions (a virtual placement) and directories (a real
       * move), favorites / todos take anything as a *reference* and never move the target. */
      const dropOnFixed = useCallback(
        (targetId, event) => {
          const node = tree?.nodes?.[targetId] ?? null;
          const ids = draggedSessionIds(event);
          if (ids.length > 0) {
            if (node?.accepts?.session) {
              // Ungrouped owns real sessions, so this is a virtual placement: the payload stays in its
              // workspace directory, the row moves here.
              placeSessions(ids, targetId).catch(() => {});
            } else if (node?.accepts?.shortcut) {
              // Favorites / todos hold *references*: a session dropped here becomes a shortcut and never moves.
              addShortcutMany(targetId, "session", ids);
            } else {
              setHint(T("export.sessionsGoUngroupedWorkspaceFavoritesToDoDrag"));
            }
            return;
          }
          const nodeIds = draggedNodeIds();
          if (nodeIds.length === 0) return;
          if (node?.accepts?.folder) moveNodesTo(nodeIds, targetId);
          else if (node?.accepts?.shortcut) {
            for (const id of nodeIds) addShortcutForNode(targetId, id);
          }
        },
        [addShortcutForNode, addShortcutMany, moveNodesTo, placeSessions, tree],
      );

      const canDropOnFixed = useCallback(
        (targetId) => {
          const node = tree?.nodes?.[targetId];
          if (!node) return false;
          // Favorites / todos take anything as a reference; ungrouped takes real sessions and real directories. A
          // check-set can hold both kinds, so the rail lights up when *either* half may land here.
          if (draggedSessionIds().length > 0 && (node.accepts?.session || node.accepts?.shortcut)) return true;
          if (draggedNodeIds().length > 0 && (node.accepts?.folder || node.accepts?.shortcut)) return true;
          return false;
        },
        // `dragPayload` is module state, not a prop: it changes during a drag
        // gesture the same way `dragging` does, and this predicate is only ever
        // called mid-gesture.
        [tree],
      );

      /** Paste the clipboard into favorites / todos as *shortcuts*. The clipboard carries ids of things that may
       * live anywhere; this is the one paste that must not move them, so it creates one reference per id. */
      const pasteAsShortcut = useCallback(
        async (parent) => {
          const ids = clipboard.ids ?? [];
          const nodes = clipboard.nodes ?? [];
          if (ids.length === 0 && nodes.length === 0) {
            setHint(T("export.clipboardEmptyCopySessionFolderFirst"));
            return;
          }
          const ok = await mutate(async () => {
            for (const id of ids) await apiSend("POST", "/shortcuts", { parent, kind: "session", targetId: id });
            for (const nodeId of nodes) {
              const node = tree?.nodes?.[nodeId] ?? null;
              if (!node) continue;
              const kind = node.type === "workspace" ? "workspace" : "folder";
              const targetId = kind === "workspace" ? node.workspaceId ?? nodeId : nodeId;
              await apiSend("POST", "/shortcuts", { parent, kind, targetId });
            }
          }, T("export.addedShortcuts", [ids.length + nodes.length]));
          if (ok) setClipboard({ mode: null, ids: [], nodes: [] });
        },
        [clipboard, mutate, tree],
      );

      /** Jump to what a shortcut points at: select and reveal the target, never copy it. A deleted target says so
       * instead of navigating nowhere. */
      const revealShortcutTarget = useCallback(
        (shortcut) => {
          if (!shortcut) return;
          if (shortcut.shortcutKind === "session") {
            const session = sessionsById.get(shortcut.targetId);
            if (!session) {
              setHint(T("export.sessionShortcutPointsGone"));
              return;
            }
            // A reference has to land on what it names. The session lives in its own workspace, and that page is
            // where a row for it can be revealed; selecting the id from here would only highlight something the
            // current page does not draw. Leaving a search also makes the revealed row actually visible.
            setQuery("");
            if (session.home && scope !== session.home) navigate(session.home);
            selectAndReveal(shortcut.targetId);
            return;
          }
          const nodeId = shortcut.shortcutKind === "workspace" ? "w-" + shortcut.targetId : shortcut.targetId;
          if (!tree?.nodes?.[nodeId]) {
            setHint(T("export.folderShortcutPointsGone"));
            return;
          }
          setQuery("");
          navigate(nodeId);
        },
        [navigate, scope, selectAndReveal, sessionsById, tree],
      );

      /** "Go to the session's original location": stand where the session actually lives. All sessions and the
       * membership pages can show a session away from its workspace, so a row there is no proof of where the file
       * is; the home the host resolved is, and walking there plus revealing the row is the pair a shortcut uses. */
      const goToSessionOrigin = useCallback(
        (id) => {
          const session = sessionsById.get(id);
          if (!session) {
            setHint(T("export.sessionLongerExists"));
            return;
          }
          if (!session.home) {
            setHint(T("export.sessionHasOriginalLocationGo"));
            return;
          }
          if (scope !== session.home) navigate(session.home);
          selectAndReveal(id);
        },
        [navigate, scope, selectAndReveal, sessionsById],
      );

      /** Delete a workspace registration. DSH keeps the files and sessions. */
      const removeWorkspace = useCallback(
        (workspaceId) => {
          if (!workspaceId) return;
          const node = tree?.nodes?.["w-" + workspaceId] ?? null;
          dialogs
            .confirm({
              title: T("common.deleteWorkspace"),
              message: T("export.removeWorkspaceRegistrationFolderSessionsStayReturn", [node?.name ?? workspaceId]),
              confirmLabel: T("common.delete"),
              danger: true,
            })
            .then((confirmed) => {
              if (!confirmed) return;
              mutate(
                () => apiSend("POST", `/workspaces/${encodeURIComponent(workspaceId)}/delete`, {}),
                T("export.workspaceRemovedSessionsUngrouped"),
              );
            });
        },
        [dialogs, mutate, tree],
      );

      // Unlinking a shortcut goes through `deleteSelection`: the row is a normal row in the tree and the list, so
      // delete on it has to do the obvious thing — remove the pointer (DELETE /shortcuts/:id) and leave the payload
      // alone. What the panel must never do is delete a *payload* through a reference, which is why every row under
      // "all sessions" is refused instead.

      /** Pin a folder or a workspace. Sessions keep DSH's own pin. */
      const togglePinNode = useCallback(
        (nodeId, pinned) => {
          if (!nodeId) return;
          mutate(() => apiSend("POST", `/nodes/${encodeURIComponent(nodeId)}/pin`, { pinned }), pinned ? T("common.pinned") : T("common.unpinned"));
        },
        [mutate],
      );

      /** Quick access: park a container in the strip above the tree. Separate from pinning on purpose — a pin
       * reorders the row where it lives, a bookmark adds a button that stays in reach — so this writes its own
       * map and the tree reads it back as `quickAccessNodes`. */
      const toggleQuickAccess = useCallback(
        (nodeId, on) => {
          if (!nodeId) return;
          mutate(
            () => apiSend("POST", `/nodes/${encodeURIComponent(nodeId)}/quick-access`, { quickAccess: on }),
            on ? T("export.movedQuickAccess") : T("export.removedQuickAccess"),
          );
        },
        [mutate],
      );

      /** A drop on the quick-access *label*: parks a container in the strip and nothing else. The strip is one
       * sequence, a new bookmark goes last, and the host is given the whole order (`POST /quick-access`). A drop
       * on one of its *rows* is not this gesture — a row is the folder itself, so the drop goes inside it. */
      const dropOnQuickAccess = useCallback(
        (sourceIds) => {
          const nodesById = tree?.nodes ?? {};
          const list = (Array.isArray(sourceIds) ? sourceIds : [sourceIds]).map(String).filter(Boolean);
          if (list.length === 0) return;
          // Quick access lists entry points, so it takes exactly the nodes that are a place. The band already
          // refused the obvious cases while hovering; deciding it again here is what keeps the hint honest when the
          // drop arrives from a window that had no payload to validate.
          const legal = [];
          const refused = [];
          for (const id of list) (isBookmarkableNode(nodesById[id]) ? legal : refused).push(id);
          if (legal.length === 0) {
            setHint(T("common.quickAccessHoldsFoldersWorkspaces"));
            return;
          }
          // A multi-drag parks every container it carries; the ones already in the strip are skipped, so dropping
          // a set on quick access twice does not reorder it.
          const current = tree?.quickAccessNodes ?? [];
          const added = legal.filter((id) => !current.includes(id));
          if (added.length === 0) {
            // A bookmark that is already parked used to be dropped without a word, which reads as a broken
            // gesture rather than as a no-op.
            setHint(T("export.alreadyQuickAccess"));
            return;
          }
          const hint =
            refused.length > 0
              ? T("export.addedCannotBookmarkedFoldersWorkspaces", [added.length, refused.length])
              : T("export.movedQuickAccess");
          mutate(
            () => apiSend("POST", "/quick-access", { ids: [...current, ...added] }),
            hint,
            // The host answers 200 even when it skipped an id, so the response is the last place a refusal can
            // still be reported; without this the toast claims a park for a bookmark that was never written.
            (result) => {
              const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
              return skipped.length > 0
                ? T("export.bookmarkedFoldersWorkspaces", [skipped.length])
                : null;
            },
          );
        },
        [mutate, setHint, tree],
      );

      /** Pin a whole check-set: a session uses DSH's pin, a container the plugin's own — the same split as
       * togglePinOrNode, applied row by row, and in one direction read from the row under the pointer. */
      const pinMany = useCallback(() => {
        if (targets.length === 0) {
          setHint(T("common.selectSomethingActFirst"));
          return;
        }
        // Same rule as flagMany: unpin only when everything is pinned already.
        const pinned = targets.every((id) => isPinned(id));
        if (blockedByBinding(targets)) return;
        mutate(async () => {
          for (const id of targets) {
            const target = bulkTargetOf(id);
            if (!target) continue;
            if (target.sessionId) {
              await apiSend("POST", "/sessions/" + encodeURIComponent(target.sessionId) + (pinned ? "/unpin" : "/pin"), {});
              continue;
            }
            await apiSend("POST", "/nodes/" + encodeURIComponent(target.targetId) + "/pin", { pinned: !pinned });
          }
        }, pinned ? T("common.unpinned") : T("common.pinned"));
      }, [blockedByBinding, bulkTargetOf, isPinned, mutate, targets]);

      /** Quick access of one row: the container it points at is parked in the strip. */
      const isParked = useCallback(
        (id) => {
          const target = bulkTargetOf(id);
          if (!target || target.sessionId) return false;
          return Boolean(tree?.quickAccess?.[target.targetId]);
        },
        [bulkTargetOf, tree],
      );

      /** Quick access for a whole check-set. Sessions are not part of this list at all — a bookmark is a
       * *container* button — so the menu item is only offered for a container-only set and this loop skips
       * anything else rather than inventing a home for it. One direction, read once, exactly like pinMany. */
      const quickMany = useCallback(() => {
        if (targets.length === 0) {
          setHint(T("common.selectSomethingActFirst"));
          return;
        }
        const parked = targets.every((id) => isParked(id));
        if (blockedByBinding(targets)) return;
        mutate(async () => {
          for (const id of targets) {
            const target = bulkTargetOf(id);
            if (!target || target.sessionId) continue;
            await apiSend("POST", "/nodes/" + encodeURIComponent(target.targetId) + "/quick-access", { quickAccess: !parked });
          }
        }, parked ? T("export.removedQuickAccess") : T("export.movedQuickAccess"));
      }, [blockedByBinding, bulkTargetOf, isParked, mutate, targets]);
      /** Pin whatever is selected: a session uses DSH's pin, a container uses the plugin's own. One button, one
       * visual band, two stores. */
      const togglePinOrNode = useCallback(() => {
        const nodeId = focusNode && !focusNode.fixed && focusNode.kind !== "shortcut" ? focusNode.id : null;
        if (nodeId && targets.every((id) => !sessionsById.has(id))) {
          togglePinNode(nodeId, !(tree?.pins?.[nodeId]));
          return;
        }
        togglePin();
      }, [focusNode, sessionsById, targets, togglePin, togglePinNode, tree]);

      /** Export one session. The route answers with the file itself, not an envelope, so this is a plain
       * navigation to a download URL: the browser writes the bytes and the panel never has to hold them. */
      const exportSession = useCallback(
        (sessionId, format) => {
          if (!sessionId) return;
          const kind = format === "jsonl" ? "jsonl" : "md";
          try {
            const url = `${API}/export?sessionId=${encodeURIComponent(sessionId)}&format=${kind}&download=1`;
            if (typeof document !== "undefined" && document.body) {
              const link = document.createElement("a");
              link.href = url;
              link.rel = "noopener";
              link.download = "";
              document.body.appendChild(link);
              link.click();
              link.remove();
            }
            setHint(T("export.exported", [kind === "jsonl" ? "JSONL" : "Markdown"]));
          } catch (error) {
            setHint(String(error?.message ?? error));
          }
        },
        [],
      );

      /** Reveal a workspace's directory in the OS file manager. Sessions go through the id-based routes
       * (`revealSessionDir`, `copySessionPath`): their directory is the host's answer to give. A workspace node
       * is different — its id maps to exactly one directory, and the host resolves that one. */
      const revealNode = useCallback(
        async (target) => {
          const descriptor = target && typeof target === "object" ? target : null;
          const id = descriptor?.id ?? (typeof target === "string" ? target : "");
          if (!id) return;
          // The host reports whether the window actually reached the front: an Explorer window opened behind the
          // panel looks exactly like one that never opened, so "opened" alone would be a lie half the time.
          try {
            const result = await apiSend("POST", `/workspaces/${encodeURIComponent(id)}/reveal`, {});
            const path = result?.path ?? T("export.workspaceFolder");
            const detail = result?.detail ?? "";
            if (detail === "behind") setHint(T("export.openedWindowComeFront", [path]));
            else if (detail === "activated") setHint(T("export.openedConfirmCameFront", [path]));
            else setHint(T("export.openedFileManager", [path]));
          } catch (error) {
            setHint(T("export.open", [error?.message ?? error]));
          }
        },
        [],
      );

      /** Copy file path for one session: the host resolves the log file, the panel puts that path on the
       * clipboard. Nothing is opened, so it works where the host is not; the hint names the file, because a
       * clipboard write that silently failed looks exactly like one that worked. */
      const copySessionPath = useCallback(
        async (id) => {
          if (typeof id !== "string" || !id) return;
          try {
            const result = await apiSend("POST", `/sessions/${encodeURIComponent(id)}/log-path`, {});
            const path = typeof result?.path === "string" ? result.path : "";
            if (!path) throw new Error(T("export.hostReturnedPath"));
            const copied = await copyText(path);
            setHint(copied ? T("export.filePathCopied", [result?.name ?? path]) : T("export.copyFailedCopyHand", [path]));
          } catch (error) {
            setHint(T("export.getPath", [error?.message ?? error]));
          }
        },
        [],
      );

      /** Copy folder path for a workspace: "copy file path" one level up. The host owns the mapping from a
       * workspace id to its directory (the registry can move or rename it), so the panel asks for the path
       * rather than reading it out of the node it happens to be showing. */
      const copyNodePath = useCallback(
        async (id) => {
          if (typeof id !== "string" || !id) return;
          try {
            const result = await apiSend("POST", `/workspaces/${encodeURIComponent(id)}/path`, {});
            const path = typeof result?.path === "string" ? result.path : "";
            if (!path) throw new Error(T("export.hostReturnedPath"));
            const copied = await copyText(path);
            setHint(copied ? T("export.folderPathCopied", [path]) : T("export.copyFailedCopyHand", [path]));
          } catch (error) {
            setHint(T("export.getPath", [error?.message ?? error]));
          }
        },
        [],
      );

      /** "Show in file manager" for a session: open the directory it ran in. Goes through the host by id for the
       * same reason as locating the session file — the panel does not know whether a session still has a cwd,
       * and a path the client builds itself is a path DSH never verified. */
      const revealSessionDir = useCallback(
        async (id) => {
          if (typeof id !== "string" || !id) return;
          try {
            const result = await apiSend("POST", `/sessions/${encodeURIComponent(id)}/reveal-dir`, {});
            await load(true);
            setHint(T("export.openedFileManager", [result?.path ?? T("export.sessionFolder")]));
          } catch (error) {
            setHint(T("export.open", [error?.message ?? error]));
            await load(true);
          }
        },
        [load],
      );

      const body = () => {
        if (boot.phase === "loading") {
          return h("div", { className: "se-searching" }, h("div", { className: "empty" }, h("div", { className: "t" }, T("export.readingSession"))));
        }
        if (boot.phase === "error") {
          return h(
            "div",
            { className: "empty", style: { flex: 1 } },
            h("div", { className: "big" }, h(Icon, { name: "x", size: 30 })),
            h("div", { className: "t" }, T("export.failedLoad")),
            h("div", { className: "s" }, boot.error ?? ""),
            h("button", { className: "act", onClick: () => load(true) }, T("common.retry")),
          );
        }
        return h(
          React.Fragment,
          null,
          h(TreePane, {
            tree,
            scope,
            onSelect: navigate,
            expanded,
            onToggle: toggleExpanded,
            width: navWidth,
            // A drop may carry a whole check-set; `moveNodesTo` takes a single id too, so the tree's one-node
            // gesture is unchanged.
            onMove: moveNodesTo,
            onDropSessions: moveSessionsTo,
            onPlaceSessions: placeSessions,
            // Sessions dropped on a user folder become a *shortcut*: the payload stays in its workspace
            // directory (hard constraint 1).
            onDropShortcut: (nodeId, ids) => addShortcutMany(nodeId, "session", ids),
            onHint: setHint,
            rename: renameProps,
            onBeginRename: beginRename,
            onNodeContextMenu: openContextMenu,
            onShortcutContextMenu: openContextMenu,
            onBlankContextMenu: (event) => openContextMenu(event, { kind: "blank" }),
            onHighlight: highlightNode,
            onOpenShortcut: revealShortcutTarget,
            onDropOnFixed: dropOnFixed,
            canDropOnFixed: canDropOnFixed,
            pins: tree?.pins ?? {},
            quickAccess: tree?.quickAccessNodes ?? [],
            onDropOnQuick: dropOnQuickAccess,
            sessionsById,
          }),
          h("div", { className: "rsz", title: T("export.dragResizeLeftPaneDoubleClickReset"), onMouseDown: (event) => resizePane(event, "tree"), onDoubleClick: () => resetPane("tree") }),
          h(ListPane, {
            sessions: filteredInScope,
            sessionsById,
            tree,
            latestTimes: containerTimes,
            onOpenShortcut: revealShortcutTarget,
            scope,
            selected,
            onSelect: selectRow,
            onCheck: checkRow,
            onMarquee: marqueeStart,
            selectAllIdsRef,
            selectAllKey,
            checked,
            query,
            // The pane tests metadata locally; DSH supplies content hits, and contentPending marks
            // its partial answers while the official index is still warming up.
            searchScopes,
            contentHits,
            contentPending,
            sortKey,
            onSort: cycleSort,
            sortDir,
            showArchived: listSettings.showArchived,
            // Filtering turns the list into a result view: only what matched, with the containers that hold it.
            // The pane needs both halves of that state.
            filterActive,
            filterAll: filter.scope === "all",
            now,
            view,
            // Entering a folder or workspace from search lands on its contents, not on the same filtered
            // result rows under a new breadcrumb. The search box mirrors this reset through SearchInput.
            onOpenWorkspace: (id) => {
              setQuery("");
              navigate(id);
            },
            colWidths,
            onResizeColumn: resizeColumn,
            listRef: null,
            collapsed: effectiveCollapsed,
            onToggleChildren: toggleChildren,
            foldedBands,
            onToggleBand: toggleBand,
            rename: renameProps,
            onBeginRename: beginRename,
            onRename: renameEntity,
            onRowContextMenu: openContextMenu,
            onNodeContextMenu: openContextMenu,
            clipboard,
            onDropSessions: moveSessionsTo,
            onPlaceSessions: placeSessions,
            onDropShortcut: (nodeId, ids) => addShortcutMany(nodeId, "session", ids),
            onCanAcceptNode: canDropHere,
            onDropNode: moveNodeHere,
            onOpenSession: openInDsh,
            onBlankContextMenu: (event) => openContextMenu(event, { kind: "blank" }),
            onHint: setHint,
          }),
          detailMode === "dock"
            ? h("div", { className: "rsz rsz-detail", title: T("export.dragResizeDetailsPaneDoubleClickReset"), onMouseDown: (event) => resizePane(event, "detail"), onDoubleClick: () => resetPane("detail") })
            : null,
          h(DetailPane, {
            // Column or card: the same pane, laid out as the third column or as a card over the body. Only the
            // card needs its geometry and its handles; the column is sized by --detail-width like any other pane.
            floating: detailMode === "float",
            cardStyle: detailCardStyle,
            onToggleMode: toggleDetailMode,
            onDragStart: dragDetail,
            onResizeStart: resizeDetailCard,
            session: current,
            // With no session selected, the detail pane describes the container the user picked (or, failing
            // that, the one they are standing in), so a workspace or folder can be renamed from the same title row
            // and is labelled by its real type.
            node: focusNode,
            tree,
            sessionOf: (id) => sessionsById.get(id) ?? null,
            now,
            parent,
            children: currentChildren,
            forks: currentForks,
            forkSource,
            onOpen: selectAndReveal,
            onEnterNode: navigate,
            onOpenSession: openInDsh,
            onClose: () => setShowDetail(false),
            onHint: setHint,
            // Applying a field writes to the session record (title) or to the annotations document (note, tags),
            // so the list, the tag picker and this pane are all stale until the bootstrap payload is re-read.
            onApplied: () => load(true),
            tagLibrary: data?.tagLibrary ?? EMPTY_LIST,
            onAddTag: addTag,
            onRemoveTag: removeTag,
            onNewTag: newTag,
            onDropTag: dropTag,
            onSetNote: setNote,
            onToggleFlag: toggleFlag,
            onArchive: toggleArchive,
            onFork: forkSession,
            onRename: renameEntity,
            // DetailPane names the row it is describing when it calls these, so deleting from the pane and
            // deleting on that session's own row are the same request.
            onRestore: restoreSelection,
            onDelete: deleteSelection,
            onExport: exportSession,
            onReveal: revealNode,
            onCopyPath: copySessionPath,
            onCopyNodePath: copyNodePath,
            onRevealDir: revealSessionDir,
          }),
        );
      };

      // The scrim and the shell are siblings: the scrim paints behind the shell and only exists when
      // settings.shell.modal.dim is above zero. With the default settings (dim = 0) it renders nothing at all, so
      // a wallpaper is never darkened (hard constraint 10). The right sidebar draws none of it: the tab stands
      // beside the conversation rather than over it, and a backdrop there would darken the very pane it keeps.
      const scrim = docked
        ? null
        : h("div", {
            className: "se-scrim",
            "data-clickable": closeOnBackdrop && modalDim > 0 ? "1" : "0",
            style: { "--se-dim": String(modalDim) },
            onClick: closeOnBackdrop && modalDim > 0 ? () => requestPanelClose("user") : undefined,
          });

      /** The sort menu: a field section and a direction section. Direction is shown as its own two rows rather
       * than a toggle, because a check mark on the current state is easier to read than a button whose label is
       * the *next* state. */
      const sortItems = [
        ...SORT_FIELDS.map((field) => ({
          label: field.label,
          icon: sortKey === field.key ? "check" : "minus",
          run: () => {
            setSortKey(field.key);
            if (sortKey !== field.key) setSortDir(SORT_DEFAULT_DIR[field.key] ?? "desc");
          },
        })),
        { sep: true },
        {
          label: T("export.increase"),
          icon: sortDir === "asc" ? "check" : "minus",
          run: () => setSortDir("asc"),
        },
        {
          label: T("export.decrease"),
          icon: sortDir === "desc" ? "check" : "minus",
          run: () => setSortDir("desc"),
        },
      ];

      /** The new menu: a session is DSH's own draft (the panel is a browser, not a chat surface), a folder the
       * plugin's own; both land where the user is standing. A session is only listed inside a workspace (see
       * `canStartDraft`), since from the root or ungrouped it would open somewhere the user was not looking at. */
      newSessionRef.current = newSession;
      openInDshRef.current = openInDsh;

      const createItems = [
        ...(canStartDraft(scope, tree)
          ? [{ label: T("common.newSession"), icon: "plus", key: "Ctrl+N", run: () => newSession() }]
          : []),
        { label: T("common.newFolder"), icon: "folderplus", run: () => newFolder() },
      ];

      // "More" is a short list of things that have nowhere else to live. A command that already has a control on
      // screen (new / rename / archive in the command bar, select all in the column head, new tab on the tab strip)
      // does not belong here: a menu that repeats the toolbar is just a slower toolbar, and it buries the three
      // entries that matter.
      const moreItems = [
        // Undo belongs here as well as on Ctrl+Z: a mouse-only user has no
        // other way to reach it (S6).
        { label: T("export.undo"), icon: "refresh", key: "Ctrl+Z", run: () => undo() },
        // Refresh means both halves: this list, and DSH's own sidebar. A window can only ask for the second one
        // through the Host.
        { label: T("common.refresh"), icon: "refresh", key: "F5", run: () => { load(true); void requestDshRefresh(); } },
        { sep: true },
        {
          label: listSettings.autoCollapse ? T("export.autoCollapseOn") : T("export.autoCollapseOff"),
          icon: listSettings.autoCollapse ? "check" : "minus",
          run: () => saveListSettings({ autoCollapse: !listSettings.autoCollapse }),
        },
        {
          label: listSettings.showArchived ? T("export.showArchivedSessions") : T("export.hideArchivedSessions"),
          icon: listSettings.showArchived ? "check" : "minus",
          run: () => saveListSettings({ showArchived: !listSettings.showArchived }),
        },
        {
          // "Filter empty sessions" — a shortcut to the settings switch, not a second copy of the preference:
          // both write the same `list.hideBlank`.
          label: listSettings.hideBlank ? T("export.hideEmptySessionsOn") : T("export.hideEmptySessionsOff"),
          icon: listSettings.hideBlank ? "check" : "minus",
          run: () => saveListSettings({ hideBlank: !listSettings.hideBlank }),
        },
        { sep: true },
        { label: T("export.settings"), icon: "settings", run: () => openSettingsPage() },
      ];

      // The row context menu (target resolution, item list, and the one-render delay before it opens) lives in
      // useContextMenu. It prints the same chords the dispatchers answer, so a rebound verb is labelled with its
      // new key.
      const menuKeys = {
        cut: formatChord(keymap.map["list.cut"], keymapMac),
        copy: formatChord(keymap.map["list.copy"], keymapMac),
        paste: formatChord(keymap.map["list.paste"], keymapMac),
        rename: formatChord(keymap.map["session.rename"], keymapMac),
      };
      const { contextMenu, setContextMenu, openContextMenu, renameCurrent } = useContextMenu({
        beginRename,
        beginRenameAfterClick,
        bulkTargetOf,
        checked,
        clipboard,
        copySessionPath,
        createShortcutHere,
        current,
        cutOrCopy,
        deleteSelection,
        emptyContainer,
        exportSession,
        flagMany,
        flagMemberIn,
        focusNode,
        forkSession,
        goToSessionOrigin,
        isParked,
        isPinned,
        keys: menuKeys,
        load,
        memberScope,
        navigate,
        newFolder,
        newSession,
        nodePasteTarget,
        openInDsh,
        pasteAsShortcut,
        pasteClipboard,
        pasteTarget,
        pinMany,
        quickMany,
        removeFolder,
        removeWorkspace,
        restoreSelection,
        revealNode,
        revealSessionDir,
        revealShortcutTarget,
        scope,
        selectAndReveal,
        selectionTarget,
        sessionsById,
        setArchive,
        setChecked,
        setHint,
        setSelected,
        shortcutParent,
        toggleArchive,
        toggleFlag,
        togglePinNode,
        toggleQuickAccess,
        tree,
        renameCurrentRef,
        selectionTargetRef,
      });
