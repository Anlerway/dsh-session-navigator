    // ── context menu hook ─────────────────────────────────────────────────
    // The row context menu: item sets per row kind, and the one-render delay that lets a right-click select its row first.
    function useContextMenu({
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
      keys,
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
    }) {
      /** Menu state: `{ left, top, items }`, anchored to the pointer. */
      const [contextMenu, setContextMenu] = useState(null);
      /** Open from the menu: a session goes to DSH's own main view, a node is entered in this panel, because a workspace has no chat to open. */
      const openContextTarget = useCallback(
        (kind, target) => {
          if (kind === "session") {
            openInDsh(target.id);
            return;
          }
          // A workspace node is navigated by its tree id, never by the native workspace id (w-<uuid> vs <uuid>).
          navigate(target.nodeId);
        },
        [navigate, openInDsh],
      );

      /** Rename as a command (toolbar, menu, F2); it applies to whatever the detail pane describes — the selected session, or the node the user stands in. */
      const renameCurrent = useCallback(() => {
        // One target, resolved once: a selected session, a selected container, or — when nothing is selected — the container the user stands in. Re-deriving the id space from `focusNode` is what once passed a workspace's tree id to the native rename and made the button look broken.
        // Rename names one thing: with several rows checked the first click would have to guess which name was meant, so it says so instead.
        if (checked.size > 1) {
          setHint(T("menu.oneItemRenamedTime"));
          return;
        }
        if (selectionTarget) {
          if (selectionTarget.kind === "session") {
            beginRename("session", selectionTarget.actionId);
            return;
          }
          if (!selectionTarget.editable) {
            setHint(T("menu.itemCannotRenamed"));
            return;
          }
          beginRename(selectionTarget.kind, selectionTarget.actionId);
          return;
        }
        const node = focusNode;
        if (!node || node.fixed) {
          setHint(T("menu.nothingRenamed"));
          return;
        }
        if (node.type === "workspace") beginRename("workspace", node.workspaceId ?? node.id);
        else beginRename("folder", node.id);
      }, [beginRename, current, focusNode, selectionTarget]);
      renameCurrentRef.current = renameCurrent;
      selectionTargetRef.current = selectionTarget;

      /** Per-row menu: the item set is derived from what the row *is* — a session can be opened/renamed/trashed, a workspace entered/renamed, a folder renamed and deleted — because a generic list of disabled items is noise. */
      const buildContextMenu = useCallback(
        // Called with a point and a descriptor, not with the DOM event: the menu is built one render *after* the right-click, so the selection has settled and the items act on the row the user pointed at (see openContextMenu below).
        (x, y, descriptor) => {
          const kind = descriptor.kind;
          const id = descriptor.id;
          const payload = descriptor.node ?? null;
          /** @type {any[]} */
          const items = [];
          // The tree id and the native workspace id are different things: the menu acts on the native id but navigation needs the tree node.
          const nodeId = kind === "workspace" ? descriptor.nodeId ?? null : id;
          const target = kind === "session" ? { id } : { id, nodeId };

          // Blank: the list's own background, not a row. Refresh, paste and new folder act on the container the user stands in, and nothing here reads or clears the selection, because no row was pointed at.
          if (kind === "blank") {
            const clipboardEmpty = clipboard.ids.length === 0 && (clipboard.nodes?.length ?? 0) === 0;
            const pasteBlockedHere = scope === FIXED.favorites || scope === FIXED.todos;
            const directoryClipboard = (clipboard.nodes?.length ?? 0) > 0;
            items.push({
              label: T("common.refresh"),
              icon: "refresh",
              key: "F5",
              run: () => {
                load(true);
                void requestDshRefresh();
              },
            });
            items.push({
              label: T("menu.paste"),
              icon: "paste",
              key: keys.paste,
              disabled: clipboardEmpty || pasteBlockedHere || (directoryClipboard ? !nodePasteTarget : !pasteTarget),
              onDisabled: () => {
                if (clipboardEmpty) setHint(T("common.clipboardEmptyCutCopyFirst"));
                else if (pasteBlockedHere) setHint(T("common.favoritesToDoPagesTakePasteUseStar"));
                else if (directoryClipboard) setHint(T("menu.clipboardHoldsFolderEnterFolderRootBefore"));
                else setHint(T("common.locationInsideWorkspaceEnterOneBeforePasting"));
              },
              run: () => pasteClipboard(),
            });
            items.push({ sep: true });
            items.push({
              label: T("common.newFolder"),
              icon: "folderplus",
              run: () => newFolder(),
            });
            setContextMenu({ left: x, top: y, items });
            return;
          }

          // A right-click inside a multi-selection acts on the whole selection, not on the row under the pointer. The trimmed menu is deliberate: a bulk tags/notes edit across unrelated rows is a different feature, and offering it here would silently apply one row's values to fifty others.
          const bulk = checked.size > 1 && (checked.has(id) || checked.has(nodeId));
          if (bulk) {
            const count = checked.size;
            // Copy is sessions only and cutOrCopy owns that rule (a container can be moved but not duplicated); saying so on the item beats a refusal two steps later.
            const bulkHasContainer = [...checked].some((checkedId) => !sessionsById.has(checkedId));
            items.push({
              label: T("menu.copyItems", [count]),
              icon: "copy",
              key: keys.copy,
              disabled: bulkHasContainer,
              onDisabled: () => setHint(T("common.foldersCutCopiedTickSessionsCopyThem")),
              run: () => cutOrCopy("copy"),
            });
            items.push({
              label: T("menu.cutItems", [count]),
              icon: "cut",
              key: keys.cut,
              run: () => cutOrCopy("cut"),
            });
            const clipboardEmpty = clipboard.ids.length === 0 && (clipboard.nodes?.length ?? 0) === 0;
            const pasteBlockedHere = scope === FIXED.favorites || scope === FIXED.todos;
            items.push({
              label: T("menu.pasteHere"),
              icon: "paste",
              key: keys.paste,
              disabled:
                clipboardEmpty ||
                pasteBlockedHere ||
                ((clipboard.nodes?.length ?? 0) > 0 ? !nodePasteTarget : !pasteTarget),
              onDisabled: () => {
                if (clipboardEmpty) setHint(T("common.clipboardEmptyCutCopyFirst"));
                else if (pasteBlockedHere) setHint(T("common.favoritesToDoPagesTakePasteUseStar"));
                else if ((clipboard.nodes?.length ?? 0) > 0) setHint(T("menu.clipboardHoldsFolderEnterFolderRootBefore"));
                else setHint(T("common.locationInsideWorkspaceEnterOneBeforePasting"));
              },
              run: () => pasteClipboard(),
            });
            // Favorite / todo / pin work row by row, so a mixed set (sessions and containers together) is fine; archive is DSH's session lifecycle, so it is offered only when every checked row is a session.
            const bulkIds = [...checked];
            const allSessions = bulkIds.length > 0 && bulkIds.every((checkedId) => sessionsById.has(checkedId));
            // Cut / copy / delete are per-log and work on a delegation too, but the flag verbs below write into the *parent's* run (domain/subagents.js) and the host refuses a bound id: say so on the item instead of failing a round-trip later.
            const bulkHasBound = bulkIds.some((checkedId) => sessionsById.get(checkedId)?.isSubagent === true);
            // Labels follow the direction the click will take, as archive does: a set already collected everywhere offers to take it back out.
            const everyIn = (container) => bulkIds.length > 0 && bulkIds.every((checkedId) => Boolean(flagMemberIn(container, checkedId)));
            const allFavorite = everyIn(FIXED.favorites);
            const allTodo = everyIn(FIXED.todos);
            const allPinned = bulkIds.length > 0 && bulkIds.every((checkedId) => isPinned(checkedId));
            // Quick access holds containers only (a session's name is already in the tree), so this item appears for a container-only set — the shape of archive above, which needs all sessions.
            const allContainers =
              bulkIds.length > 0 &&
              bulkIds.every((checkedId) => {
                const resolved = bulkTargetOf(checkedId);
                return Boolean(resolved && !resolved.sessionId);
              });
            const allParked = allContainers && bulkIds.every((checkedId) => isParked(checkedId));
            items.push({ sep: true });
            items.push({
              label: allFavorite ? T("menu.removeFavorites", [count]) : T("menu.addFavorites", [count]),
              icon: "star",
              disabled: bulkHasBound,
              onDisabled: () => setHint(T("menu.selectionIncludesSubagentFavoriteToDoPinArchive")),
              run: () => flagMany("favorite"),
            });
            items.push({
              label: allTodo ? T("menu.removeToDo", [count]) : T("menu.addToDo", [count]),
              icon: "todo",
              disabled: bulkHasBound,
              onDisabled: () => setHint(T("menu.selectionIncludesSubagentFavoriteToDoPinArchive")),
              run: () => flagMany("todo"),
            });
            items.push({
              label: allPinned ? T("menu.unpinItems", [count]) : T("menu.pinItems", [count]),
              icon: "pin",
              disabled: bulkHasBound,
              onDisabled: () => setHint(T("menu.selectionIncludesSubagentFavoriteToDoPinArchive")),
              run: () => pinMany(),
            });
            if (allContainers) {
              items.push({
                label: allParked ? T("menu.removeManyFromQuickAccess", [count]) : T("menu.addManyToQuickAccess", [count]),
                icon: "quick",
                run: () => quickMany(),
              });
            }
            if (allSessions) {
              const archived = bulkIds.every((checkedId) => sessionsById.get(checkedId)?.archived === true);
              items.push({
                label: archived ? T("menu.unarchiveItems", [count]) : T("menu.archiveItems", [count]),
                icon: "archive",
                disabled: bulkHasBound,
                onDisabled: () => setHint(T("menu.selectionIncludesSubagentFavoriteToDoPinArchive")),
                run: () => setArchive(!archived),
              });
            }
            // AI summary: handing a batch to a model in one go is why this menu exists for a multi-selection, so it sits with the bulk verbs; containers have no transcript, so only the sessions in the set go.
            const bulkSessionIds = bulkIds.filter((checkedId) => sessionsById.has(checkedId));
            if (bulkSessionIds.length > 0) {
              items.push({ sep: true });
              items.push({
                label: T("menu.aiSummary", [bulkSessionIds.length]),
                icon: "spark",
                run: () => startSummary(bulkSessionIds.map((checkedId) => {
                  const row = sessionsById.get(checkedId);
                  return { id: checkedId, title: row?.displayTitle ?? row?.title ?? checkedId };
                }), setHint),
              });
            }
            items.push({ sep: true });
            items.push({
              label: T("menu.deleteItems", [count]),
              icon: "trash",
              danger: true,
              // The batch this item counts is the batch it deletes: the checked ids, named explicitly so a selection changing under the menu cannot redirect it.
              run: () => deleteSelection(bulkIds),
            });
            setContextMenu({ left: x, top: y, items });
            return;
          }

          // A shortcut opens what it points at in its own branch below (kind === "shortcut"), so this generic open stays off it.
          if (kind !== "shortcut") {
            items.push({ label: kind === "session" ? T("menu.openSession") : T("common.open"), icon: "external", run: () => openContextTarget(kind, target) });
          }
          // New lives on container rows next to "open": creating a folder inside the folder just right-clicked is what a file manager puts here, and it saves a trip to the toolbar. A shortcut is a pointer — new under it would have to land somewhere else, and an entry that navigates before it acts lies about its destination.
          // The two entries answer different rules: new folder belongs to every real directory (a workspace, a folder, and the two fixed places holding them, root and ungrouped) because the plugin can write a folder wherever it draws; new session belongs only inside a workspace (see `canStartDraft`), since DSH files drafts under a workspace and one asked for from ungrouped would open in the *default* workspace.
          const creatableHere =
            kind === "workspace" ||
            kind === "folder" ||
            (kind === "fixed" && ((nodeId ?? id) === FIXED.root || (nodeId ?? id) === FIXED.ungrouped));
          const draftableHere =
            (kind === "workspace" || kind === "folder") && canStartDraft(nodeId ?? id, tree);
          if (draftableHere) {
            items.push({
              label: T("menu.newSession"),
              icon: "plus",
              run: () => {
                navigate(nodeId);
                // The node, not the entity id: a folder has no workspace of its own, so the answer comes from its parent chain; passing `undefined` for folders read the *previous* scope, because navigate() has not landed yet when this line runs.
                newSession(nodeId);
              },
            });
          }
          if (creatableHere) {
            items.push({
              label: T("menu.newFolder"),
              icon: "folderplus",
              run: () => newFolder(nodeId),
            });
          }
          items.push({ sep: true });
          // Every session row is the session itself: "all sessions" lists the real logs, so its menu is the session menu and delete bins the file. Only favorite / todo draw shortcut rows, and those go through kind === "shortcut".
          if (kind === "session") {
            const session = sessionsById.get(id) ?? payload;
            // A subagent is an ordinary session row for the three gestures that act on its own id: cut transfers its workspace membership, copy forks it through DSH (src/host/move.js), and delete bins its payload when it is cold. The verbs writing into its *parent's* run (favorite / todo / pin / archive / rename / fork) belong to the parent (domain/subagents.js) and the host refuses them, so they stay off this menu rather than produce a hint after a round-trip.
            if (session?.isSubagent === true) {
              // Go to session origin answers a question only favorite / todo raise: there the row is a membership, so where it really lives is not on screen.
              if (memberScope) {
                items.push({ label: T("menu.goSessionOriginalLocation"), icon: "locate", run: () => goToSessionOrigin(id) });
              }
              items.push({ label: T("menu.showFileManager"), icon: "folder", run: () => revealSessionDir(id) });
              items.push({ label: T("common.copyFilePath"), icon: "copy", run: () => copySessionPath(id) });
              items.push({
                label: T("menu.goParentSession"),
                icon: "branch",
                disabled: !session.parentSession,
                onDisabled: () => setHint(T("menu.subagentHasResolvableParentSession")),
                run: () => {
                  if (session.parentSession) selectAndReveal(session.parentSession);
                },
              });
              items.push({ sep: true });
              // Moving a delegation transfers only that session's workspace membership through DSH's registry; it never moves its log directory or rewrites its header. Cut and copy act on the selected row's id.
              items.push({
                label: T("menu.cut"),
                icon: "cut",
                key: keys.cut,
                disabled: session?.trashed === true,
                onDisabled: () => setHint(T("common.sessionsTrashCannotMovedRestoreThemFirst")),
                run: () => cutOrCopy("cut"),
              });
              items.push({
                label: T("menu.copy"),
                icon: "copy",
                key: keys.copy,
                disabled: session?.trashed === true,
                onDisabled: () => setHint(T("common.sessionsTrashCannotMovedRestoreThemFirst")),
                run: () => cutOrCopy("copy"),
              });
              items.push({ sep: true });
              // A summary is not a change to the store (it lands in its own sidecar), so a delegation can have one even though every other write belongs to its parent; a long-running subagent is exactly the session people never open, which is when a summary pays.
              items.push({
                label: summaryStore.snapshot().sessions?.[id] ? T("common.regenerate") : T("common.aiSummary"),
                icon: "spark",
                run: () => startSummary([{ id, title: session.displayTitle ?? id }], setHint),
              });
              items.push({ sep: true });
              items.push({
                label: T("menu.copySessionId"),
                icon: "copy",
                run: () => {
                  navigator.clipboard?.writeText(id).catch(() => {});
                  setHint(T("common.sessionIdCopied"));
                },
              });
              items.push({ sep: true });
              // Delete touches only the session's payload, and the bin accepts it only when DSH no longer has that session open. Restore puts the payload back; DSH's parent transcript keeps resolving the child by id. Inside the bin the same row offers the bin's two verbs.
              if (session?.trashed) {
                items.push({ label: T("common.restore"), icon: "restore", run: () => restoreSelection([id]) });
                items.push({ sep: true });
                items.push({ label: T("common.deletePermanently"), icon: "trash", danger: true, run: () => deleteSelection([id]) });
              } else {
                items.push({ label: T("menu.deleteTrash"), icon: "trash", danger: true, run: () => deleteSelection([id]) });
              }
              setContextMenu({ left: x, top: y, items });
              return;
            }
            items.push({ label: T("common.rename"), icon: "pencil", key: keys.rename, run: () => beginRenameAfterClick("session", id, descriptor.surface ?? "list") });
            if (session?.trashed) {
              items.push({ label: T("common.restore"), icon: "restore", run: () => restoreSelection([id]) });
              items.push({ sep: true });
              items.push({ label: T("common.deletePermanently"), icon: "trash", danger: true, run: () => deleteSelection([id]) });
            } else {
              items.push({
                label: session?.favorite ? T("common.removeFavorites") : T("common.favorites"),
                icon: "star",
                run: () => toggleFlag("favorite"),
              });
              items.push({ label: session?.todo ? T("common.removeToDo") : T("common.toDo"), icon: "todo", run: () => toggleFlag("todo") });
              items.push({ label: session?.archived ? T("common.unarchive") : T("common.archive"), icon: "archive", run: () => toggleArchive() });
              items.push({ label: T("common.fork"), icon: "branch", run: () => forkSession() });
              items.push({ sep: true });
              items.push({ label: T("menu.cut"), icon: "cut", key: keys.cut, run: () => cutOrCopy("cut") });
              items.push({ label: T("common.copy"), icon: "copy", key: keys.copy, run: () => cutOrCopy("copy") });
              const pasteBlockedHere = scope === FIXED.favorites || scope === FIXED.todos;
              items.push({
                label: pasteTarget ? T("menu.pasteInto", [pasteTarget.name]) : T("menu.pasteEnterWorkspaceFirst"),
                icon: "paste",
                key: keys.paste,
                disabled: clipboard.ids.length === 0 || !pasteTarget || pasteBlockedHere,
                onDisabled: () => {
                  if (clipboard.ids.length === 0 && (clipboard.nodes?.length ?? 0) === 0) {
                    setHint(T("common.clipboardEmptyCutCopyFirst"));
                  } else if (pasteBlockedHere) {
                    setHint(T("common.favoritesToDoPagesTakePasteUseStar"));
                  } else if ((clipboard.nodes?.length ?? 0) > 0) {
                    setHint(T("menu.clipboardHoldsFolderEnterFolderRootBefore"));
                  } else setHint(T("common.locationInsideWorkspaceEnterOneBeforePasting"));
                },
                run: () => pasteClipboard(),
              });
              // Shortcut here: one command, one destination — the directory the user stands in. Favorite / todo keep taking references by drag and by the header star, so a flyout of destinations only made "where did it go?" a question.
              if (shortcutParent) {
                items.push({ sep: true });
                items.push({
                  label: T("menu.createShortcutDirectory"),
                  icon: "shortcut",
                  run: () => createShortcutHere("session", id),
                });
                items.push({ sep: true });
              }
              items.push({ label: T("menu.exportMarkdown"), icon: "download", run: () => exportSession(id, "md") });
              items.push({ label: T("menu.exportJsonl"), icon: "download", run: () => exportSession(id, "jsonl") });
              items.push({ sep: true });
              // Summarize sits next to export: both produce a text about this session, and regenerate appears only once there is something to regenerate.
              items.push({
                label: summaryStore.snapshot().sessions?.[id] ? T("common.regenerate") : T("common.aiSummary"),
                icon: "spark",
                run: () => startSummary([{ id, title: session?.displayTitle ?? id }], setHint),
              });
              items.push({ sep: true });
              // Reveal in file manager opens the session's cwd; copy file path names the log itself — two questions, two host routes (/reveal-dir, /log-path).
              if (memberScope) {
                items.push({ label: T("menu.goSessionOriginalLocation"), icon: "locate", run: () => goToSessionOrigin(id) });
              }
              items.push({ label: T("menu.showFileManager"), icon: "folder", run: () => revealSessionDir(id) });
              items.push({ label: T("common.copyFilePath"), icon: "copy", run: () => copySessionPath(id) });
              items.push({ sep: true });
              items.push({ label: T("menu.deleteTrash"), icon: "trash", danger: true, run: () => deleteSelection([id]) });
            }
          } else if (kind === "workspace") {
            const pinned = Boolean(tree?.pins?.[nodeId]);
            const quick = Boolean(tree?.quickAccess?.[nodeId]);
            items.push({ label: T("menu.renameWorkspace"), icon: "pencil", key: keys.rename, run: () => beginRenameAfterClick("workspace", id, descriptor.surface) });
            items.push({
              label: pinned ? T("common.unpin") : T("common.pin"),
              icon: "pin",
              run: () => togglePinNode(nodeId, !pinned),
            });
            items.push({
              label: quick ? T("menu.removeFromQuickAccess") : T("menu.addToQuickAccess"),
              icon: "quick",
              run: () => toggleQuickAccess(nodeId, !quick),
            });
            items.push({
              label: T("menu.showFileManager"),
              icon: "locate",
              run: () => revealNode({ kind: "workspace", id }),
            });
            // Shortcut here: see the session menu — the destination is the current directory and nothing else.
            if (shortcutParent) {
              items.push({
                label: T("menu.createShortcutDirectory"),
                icon: "shortcut",
                run: () => createShortcutHere("workspace", id),
              });
            }
            items.push({ sep: true });
            items.push({
              label: T("menu.cut"),
              icon: "cut",
              key: keys.cut,
              run: () => cutOrCopy("cut"),
            });
            items.push({
              label: T("common.deleteWorkspace"),
              icon: "trash",
              danger: true,
              run: () => removeWorkspace(id),
            });
          } else if (kind === "mapping") {
            // A favorite / todo member naming a folder or a workspace is shown as that container, so its menu leads to it; the membership is the only thing this page owns, hence one item and nothing else.
            const member = payload?.mapped ?? null;
            const what = member?.container === FIXED.todos ? T("common.toDo") : T("common.favorites");
            items.push({
              label: T("menu.goOriginalPlace"),
              icon: "locate",
              // openId is always built for a member row, so this only trips when the target left the tree between snapshot and click.
              disabled: !member?.openId || !tree?.nodes?.[member.openId],
              onDisabled: () => setHint(T("menu.originalPlaceGone")),
              run: () => navigate(member.openId),
            });
            items.push({ sep: true });
            items.push({ label: T("common.remove", [what]), icon: "x", danger: true, run: () => deleteSelection([id]) });
          } else if (kind === "shortcut") {
            const shortcutNode = payload ?? tree?.nodes?.[id] ?? null;
            // Open on a pointer means the thing behind it: a bookmark to a session resumes that session, a bookmark to a place enters the place.
            items.push({
              label: T("common.open"),
              icon: "external",
              run: () => {
                if (!shortcutNode) return;
                if (shortcutNode.shortcutKind === "session") openInDsh(shortcutNode.targetId);
                else revealShortcutTarget(shortcutNode);
              },
            });
            items.push({
              label: T("menu.goOriginalPlace"),
              icon: "locate",
              run: () => revealShortcutTarget(shortcutNode),
            });
            items.push({ sep: true });
            // Deleting a shortcut removes the pointer, never the payload — the payload only goes away from its own folder or from the bin.
            items.push({
              label: T("menu.removeShortcut"),
              icon: "x",
              danger: true,
              run: () => deleteSelection([nodeId ?? id]),
            });
          } else if (kind === "fixed") {
            const fixedId = nodeId ?? id;
            if (fixedId === FIXED.todos || fixedId === FIXED.favorites) {
              items.push({
                label: T("menu.pasteShortcut"),
                icon: "paste",
                disabled: clipboard.ids.length === 0 && (clipboard.nodes?.length ?? 0) === 0,
                run: () => pasteAsShortcut(fixedId),
              });
              // A container of pointers can be emptied in one move; as a bulk unlink it carries the same promise — only the pointers go.
              const what = fixedId === FIXED.favorites ? T("common.favorites") : T("common.toDo");
              const pointers = Object.values(tree?.nodes ?? {}).filter(
                (node) => node?.kind === "shortcut" && node.parent === fixedId,
              ).length;
              items.push({
                label: T("common.empty", [what]),
                icon: "x",
                danger: true,
                disabled: pointers === 0,
                run: () => emptyContainer(fixedId),
              });
            }
            items.push({ sep: true });
            items.push({ label: T("menu.seeAll"), icon: "external", run: () => navigate(fixedId) });
          } else {
            items.push({ label: T("menu.renameFolder"), icon: "pencil", key: keys.rename, run: () => beginRenameAfterClick("folder", id, descriptor.surface) });
            const folderPinned = Boolean(tree?.pins?.[nodeId]);
            items.push({
              label: folderPinned ? T("common.unpin") : T("common.pin"),
              icon: "pin",
              run: () => togglePinNode(nodeId, !folderPinned),
            });
            items.push({
              label: tree?.quickAccess?.[nodeId] ? T("menu.removeFromQuickAccess") : T("menu.addToQuickAccess"),
              icon: "quick",
              run: () => toggleQuickAccess(nodeId, !tree?.quickAccess?.[nodeId]),
            });
            // Shortcut here: see the session menu — the destination is the current directory and nothing else.
            if (shortcutParent) {
              items.push({
                label: T("menu.createShortcutDirectory"),
                icon: "shortcut",
                run: () => createShortcutHere("folder", id),
              });
            }
            items.push({ sep: true });
            items.push({
              label: T("menu.cut"),
              icon: "cut",
              key: keys.cut,
              run: () => cutOrCopy("cut"),
            });
            // Deleting a folder acts on the scope, so the scope has to be the folder the menu was opened on, not wherever the user stood before.
            items.push({
              label: T("common.deleteFolder"),
              icon: "trash",
              danger: true,
              run: () => {
                navigate(nodeId);
                removeFolder(nodeId);
              },
            });
          }
          setContextMenu({ left: x, top: y, items });
        },
        // The menu closes over the current selection state on purpose: the items act on "what is selected now", not on what it was when the menu was opened.
        [
          beginRenameAfterClick,
          checked,
          clipboard,
          copySessionPath,
          createShortcutHere,
          cutOrCopy,
          deleteSelection,
          emptyContainer,
          exportSession,
          flagMany,
          flagMemberIn,
          forkSession,
          goToSessionOrigin,
          isParked,
          isPinned,
          load,
          memberScope,
          navigate,
          newFolder,
          newSession,
          nodePasteTarget,
          openContextTarget,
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
          sessionsById,
          setArchive,
          setHint,
          shortcutParent,
          startSummary,
          summaryStore,
          toggleArchive,
          toggleFlag,
          togglePinNode,
          toggleQuickAccess,
          tree,
        ],
      );

      // ── right-click, one render later ────────────────────────────────────
      // A row selects itself on right-click and then asks for the menu: doing both in one handler built the menu from the *previous* render, so its favorite/archive/fork acted on the old selection (right-clicking row B while A was selected starred A), and with nothing selected the items reported "select a session first" while the row was visibly selected. Recording the click and building the menu after React commits the selection is what makes the menu describe the row under the pointer.
      const pendingMenuRef = useRef(null);
      // The row under the pointer decides the subject of its own menu; a checked set that row is not part of belongs to an earlier gesture. A ref keeps openContextMenu stable — it is a prop on every row.
      const checkedRef = useRef(checked);
      checkedRef.current = checked;
      const [menuTick, setMenuTick] = useState(0);
      const openContextMenu = useCallback(
        // Two call shapes by design: tree/workspace rows pass a descriptor ({kind,id,nodeId,node}), list rows pass positional arguments, because that is what each component naturally has.
        (event, kindOrDescriptor, maybeId, maybeSession) => {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          const descriptor =
            kindOrDescriptor && typeof kindOrDescriptor === "object"
              ? kindOrDescriptor
              : {
                  kind: kindOrDescriptor,
                  id: maybeId,
                  nodeId: maybeId,
                  node: maybeSession ?? null,
                };
          const rect = event?.currentTarget?.getBoundingClientRect?.();
          const x = Number.isFinite(event?.clientX) && event.clientX > 0 ? event.clientX : (rect?.left ?? 200) + 20;
          const y = Number.isFinite(event?.clientY) && event.clientY > 0 ? event.clientY : (rect?.top ?? 100) + 20;
          const rowKey = descriptor.nodeId ?? descriptor.id ?? null;
          const checkedNow = checkedRef.current;
          // The row under the pointer becomes the subject of its own menu; a checked set that does not contain it belongs to an earlier gesture — letting the menu speak about this row while the verbs resolve "the selection" made one right-click star rows elsewhere, or (for delete) dissolve an unrelated workspace and drop its sessions into ungrouped. selectRow keeps a multi-selection already holding the row, so membership is the test, not the size.
          if (rowKey && !checkedNow.has(rowKey) && !checkedNow.has(descriptor.id)) {
            setChecked(new Set());
            setSelected(rowKey);
          }
          pendingMenuRef.current = { x, y, descriptor };
          setMenuTick((tick) => tick + 1);
        },
        [],
      );
      useEffect(() => {
        const pending = pendingMenuRef.current;
        if (!pending) return;
        pendingMenuRef.current = null;
        buildContextMenu(pending.x, pending.y, pending.descriptor);
      }, [buildContextMenu, menuTick]);
      return { contextMenu, setContextMenu, openContextMenu, renameCurrent };
    }
