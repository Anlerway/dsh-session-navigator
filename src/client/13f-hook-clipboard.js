    // ── Panel hook: the clipboard ──────────────────────────────────────────
    // The panel's own clipboard, not the OS one: it names ids and a mode, never a file, so a cut that was never pasted leaves every payload where it was. The host route underneath transfers workspace membership through DSH's public registry without rewriting the session log or its header (src/host/move.js).

    /** Cut / copy / paste, the two paste targets and the drag-move transaction. The setters it writes (`hint`, `errorText`, the undo stack) stay in Panel: every other write in the panel reports through the same three. */
    function useClipboard({
      idsToActOn,
      nodeIdsToActOn,
      setHint,
      sessionsById,
      tree,
      scope,
      load,
      setErrorText,
      describeError,
      undoStack,
      mutate,
      moveFailureHint,
      dialogOpenRef,
      keymap,
    }) {
      const [clipboard, setClipboard] = useState({ mode: null, ids: [], nodes: [] });

      const cutOrCopy = useCallback(
        (mode) => {
          const sessions = idsToActOn();
          const nodes = nodeIdsToActOn();
          if (sessions.length === 0 && nodes.length === 0) {
            setHint(T("clipboard.selectSessionFolderFirst"));
            return;
          }
          const blocked = sessions.find((id) => sessionsById.get(id)?.trashed);
          if (blocked) {
            setHint(T("common.sessionsTrashCannotMovedRestoreThemFirst"));
            return;
          }
          // A delegation is cut and copied like any session (its log is a session directory), and moving the parent takes the children along on the host side. A container is only ever moved: duplicating a folder would duplicate its children, and the registry has no notion of a copied workspace. The rule lives here — the menu and the command bar disable copy to say it before the click, and paste refuses a stale copy again below.
          if (mode === "copy" && nodes.length > 0) {
            setHint(T("common.foldersCutCopiedTickSessionsCopyThem"));
            return;
          }
          // A container is not pasted into a workspace: it moves to another *folder*. The clipboard carries both kinds so one cut/copy button works on whichever row is selected.
          setClipboard({ mode, ids: sessions, nodes });
          const total = sessions.length + nodes.length;
          const noun = nodes.length > 0 && sessions.length === 0 ? T("common.folders") : T("common.sessions");
          setHint(
            mode === "cut"
              ? T("clipboard.cutGoTargetPaste", [total, noun])
              : T("clipboard.copiedGoTargetPaste", [total, noun]),
          );
        },
        [idsToActOn, nodeIdsToActOn, sessionsById],
      );

      /** Where a paste would land, as a native workspace id. The clipboard needs a *workspace*, not a tree node: a folder is the plugin's own grouping, and moving a session into it is a virtual placement, not a file move. The nearest workspace is read off the tree, the same rule the rest of the panel uses. */
      const pasteTarget = useMemo(() => {
        const nodes = tree?.nodes ?? {};
        let cursor = nodes[scope] ?? null;
        const guard = new Set();
        while (cursor && !guard.has(cursor.id)) {
          guard.add(cursor.id);
          if (cursor.workspaceId) return { workspaceId: cursor.workspaceId, name: nodeLabel(cursor, tree) };
          cursor = cursor.parent ? nodes[cursor.parent] ?? null : null;
        }
        return null;
      }, [scope, tree]);

      /** Where a *container* paste would land: the node the user is standing in. Sessions need a workspace (that is where a session lives); folders and workspaces need a container, and the current scope already is one. The two targets stay separate because the two pastes have different validity rules. */
      const nodePasteTarget = useMemo(() => {
        const node = tree?.nodes?.[scope] ?? null;
        if (!node) return null;
        // A fixed view (favorites / todos / trash) is not a directory; ungrouped is one — it holds real sessions and, since folders may live there, directories too.
        if (node.fixed && node.id !== FIXED.root && node.id !== FIXED.ungrouped) return null;
        return { nodeId: node.id, name: nodeLabel(node, tree) };
      }, [scope, tree]);

      /** Put sessions into a container. The host stores the placement in the tree sidecar; a folder in another workspace also needs a workspace membership transfer because the tree only accepts sessions from its own workspace. Session logs and headers are never rewritten. */
      const placeSessions = useCallback(
        async (ids, parentId) => {
          if (!ids?.length || !parentId) return false;
          const name = nodeLabel(tree?.nodes?.[parentId], tree) || T("common.ungrouped");
          // The workspace each session is filed in *now*, so undo can move sessions that changed workspace back where they came from.
          const before = new Map();
          for (const id of ids) before.set(id, sessionsById.get(id)?.workspaceId ?? null);
          let result = null;
          try {
            // `move: true`: for a folder in another workspace, the host first transfers workspace membership and then files the session inside the folder. A same-workspace target keeps the purely virtual write.
            result = await apiSend("POST", "/sessions/placement", { ids, parent: parentId, move: true });
            await load(true);
          } catch (error) {
            setErrorText(describeError(error));
            setHint("");
            if (error?.code === "revision-conflict") await load(true);
            return false;
          }
          const moved = Array.isArray(result?.moved) ? result.moved.filter((id) => typeof id === "string") : [];
          const failed = Array.isArray(result?.failed) ? result.failed.filter((row) => row?.sessionId) : [];
          if (moved.length > 0) {
            // A workspace transfer changes DSH's own sidebar grouping. Notify it to refresh, exactly as cut/paste does.
            await requestDshRefresh();
          }
          if (failed.length > 0) {
            // Half a batch landed; name the ones that did not instead of implying the whole drop was accepted.
            setErrorText(describeError(failed[0]));
            setHint("");
            if (moved.length === 0) return false;
          } else {
            setErrorText("");
            setHint(
              moved.length > 0
                ? T("clipboard.movedSessions", [ids.length, name])
                : T("clipboard.putSessions", [ids.length, name]),
            );
          }
          setClipboard({ mode: null, ids: [], nodes: [] });
          undoStack.current.push({
            label:
              moved.length > 0
                ? T("clipboard.movedSessionsBackWorkspace", [ids.length])
                : T("clipboard.restored", [ids.length]),
            run: async () => {
              await apiSend("POST", "/sessions/placement", { ids, parent: "" });
              if (moved.length === 0) return;
              // Undoing a workspace transfer moves each session back to the workspace it came from.
              const groups = new Map();
              for (const id of moved) {
                const workspaceId = before.get(id) ?? null;
                if (!workspaceId) continue;
                const bucket = groups.get(workspaceId) ?? [];
                bucket.push(id);
                groups.set(workspaceId, bucket);
              }
              for (const [workspaceId, backIds] of groups) {
                await apiSend("POST", "/move", { ids: backIds, target: { workspaceId } });
              }
              await requestDshRefresh();
            },
          });
          return true;
        },
        [describeError, load, refreshDshViews, sessionsById, tree],
      );

      const pasteClipboard = useCallback(async () => {
        if (clipboard.ids.length === 0 && (clipboard.nodes?.length ?? 0) === 0) {
          setHint(T("common.clipboardEmptyCutCopyFirst"));
          return;
        }
        // Favorites and todos are pages of references, not destinations: a session paste would have to invent a workspace and a folder paste a container, and quietly turning either into "add a shortcut" would make the page's own verbs (the star, the favorites count, the shortcut paste on a container row) ambiguous.
        if (scope === FIXED.favorites || scope === FIXED.todos) {
          setHint(T("common.favoritesToDoPagesTakePasteUseStar"));
          return;
        }
        // Containers first: they are the operation the user can see in the tree, and a session paste below still needs its own workspace target.
        if ((clipboard.nodes?.length ?? 0) > 0) {
          if (!nodePasteTarget) {
            setHint(T("clipboard.foldersCannotPlacedEnterFolderRootBefore"));
            return;
          }
          if (clipboard.mode === "copy") {
            setHint(T("clipboard.foldersCannotCopiedPastedDragThemInstead"));
            return;
          }
          const moving = clipboard.nodes;
          const ok = await mutate(async () => {
            for (const nodeId of moving) {
              if (nodeId === nodePasteTarget.nodeId) continue;
              await apiSend("POST", `/nodes/${encodeURIComponent(nodeId)}/move`, { parent: nodePasteTarget.nodeId });
            }
          }, T("common.movedFolders", [moving.length, nodePasteTarget.name]));
          if (!ok) return;
          setClipboard({ mode: null, ids: [], nodes: [] });
          setHint(T("common.movedFolders", [moving.length, nodePasteTarget.name]));
          return;
        }
        // Standing inside a folder makes that folder the destination: A cut transfers workspace membership when needed and then places the session inside the folder; a copy asks DSH to fork the sessions and files the *new* ids. Without this branch the paste landed in the workspace root, one level above the folder the user had just opened.
        const hereNode = tree?.nodes?.[scope] ?? null;
        const folderHere =
          hereNode && hereNode.type === "folder" && hereNode.kind === "folder" && !hereNode.fixed ? hereNode : null;
        if (folderHere) {
          const folderIds = clipboard.ids;
          const folderCopy = clipboard.mode !== "cut";
          if (!folderCopy) {
            const placed = await placeSessions(folderIds, scope);
            if (placed) setClipboard({ mode: null, ids: [], nodes: [] });
            return;
          }
          if (!pasteTarget) {
            setHint(T("common.locationInsideWorkspaceEnterOneBeforePasting"));
            return;
          }
          try {
            const result = await apiSend("POST", "/move", {
              ids: folderIds,
              target: { workspaceId: pasteTarget.workspaceId },
              copy: true,
            });
            const fresh = (Array.isArray(result?.results) ? result.results : [])
              .filter((row) => row && row.ok !== false && typeof row.sessionId === "string")
              .map((row) => row.sessionId);
            if (fresh.length > 0) await apiSend("POST", "/sessions/placement", { ids: fresh, parent: scope });
            await load(true);
            await requestDshRefresh();
            const problem = moveFailureHint(result, true);
            if (problem) {
              setErrorText(problem);
              setHint("");
              return;
            }
            setErrorText("");
            setHint(T("clipboard.copiedSessions", [fresh.length, nodeLabel(folderHere, tree)]));
          } catch (error) {
            setErrorText(describeError(error));
            setHint("");
            if (error?.code === "revision-conflict") await load(true);
          }
          return;
        }
        if (!pasteTarget) {
          setHint(T("common.locationInsideWorkspaceEnterOneBeforePasting"));
          return;
        }
        const ids = clipboard.ids;
        const copy = clipboard.mode !== "cut";
        const previous = ids.map((id) => sessionsById.get(id)).filter(Boolean);
        const ok = await mutate(
          () => apiSend("POST", "/move", { ids, target: { workspaceId: pasteTarget.workspaceId }, copy }),
          copy ? T("clipboard.copiedSessions", [ids.length, pasteTarget.name]) : T("clipboard.movedSessions", [ids.length, pasteTarget.name]),
          (payload) => moveFailureHint(payload, copy),
        );
        if (!ok) return;
        // A cut is consumed by a successful paste; a copy stays on the clipboard for several workspaces. Notify DSH's sidebar of a workspace membership change before the undo entry, while the toast is still on screen.
        await requestDshRefresh();
        if (!copy) {
          setClipboard({ mode: null, ids: [], nodes: [] });
          // Undo (S6) sends the sessions back to the workspace they came from, which is itself a move; it is registered only for a cut — undoing a copy would mean deleting the copy, far more dangerous than the operation being taken back.
          const groups = new Map();
          for (const session of previous) {
            if (!session.workspaceId || session.workspaceId === pasteTarget.workspaceId) continue;
            const bucket = groups.get(session.workspaceId) ?? [];
            bucket.push(session.id);
            groups.set(session.workspaceId, bucket);
          }
          if (groups.size > 0) {
            undoStack.current.push({
              label: T("clipboard.movedSessionsBackWorkspace", [ids.length]),
              run: async () => {
                for (const [workspaceId, movedIds] of groups) {
                  await apiSend("POST", "/move", { ids: movedIds, target: { workspaceId } });
                }
                // Undoing a move is a move too — the sidebar was told about the forward direction, so it has to be told about this.
                await requestDshRefresh();
              },
            });
          }
        }
      }, [
        clipboard,
        describeError,
        idsToActOn,
        load,
        moveFailureHint,
        mutate,
        nodePasteTarget,
        pasteTarget,
        placeSessions,
        refreshDshViews,
        scope,
        sessionsById,
        tree,
      ]);

      /** Drag a session row onto a workspace row: the same transaction as paste, with the target taken from the row dropped on. */
      const moveSessionsTo = useCallback(
        async (ids, workspaceId, copy) => {
          const target = Object.values(tree?.nodes ?? {}).find((node) => node.workspaceId === workspaceId);
          const name = target?.name ?? workspaceId;
          const previous = ids.map((id) => sessionsById.get(id)).filter(Boolean);
          // A session already *shown* in this workspace only needs its virtual placement cleared; moving it there would detach and reattach the same workspace membership for no visible change. `homeOverride` is the host's answer to "does a placement override exist", so the client never reads the placement map itself.
          const settled = copy
            ? []
            : ids.filter((id) => {
                const session = sessionsById.get(id);
                return Boolean(session?.homeOverride) && session.workspaceId === workspaceId;
              });
          if (settled.length > 0) {
            await mutate(
              () => apiSend("POST", "/sessions/placement", { ids: settled, parent: "" }),
              T("clipboard.restoredInto", [settled.length, name]),
            );
          }
          // A delegation shown inside a folder because its parent is there has no placement row of its own, so clearing one would be a no-op and it would stay in the folder; filing it at the workspace node is the explicit row that pulls it out (its own row wins over what it would inherit — see src/domain/tree.js).
          const inherited = copy
            ? []
            : ids.filter((id) => {
                const session = sessionsById.get(id);
                return Boolean(session?.homeInherited) && session.workspaceId === workspaceId;
              });
          if (inherited.length > 0 && target?.id) {
            await mutate(
              () => apiSend("POST", "/sessions/placement", { ids: inherited, parent: target.id }),
              T("clipboard.restoredInto", [inherited.length, name]),
            );
          }
          const moving = ids.filter((id) => !settled.includes(id) && !inherited.includes(id));
          if (moving.length === 0) return true;
          const ok = await mutate(
            () => apiSend("POST", "/move", { ids: moving, target: { workspaceId }, copy }),
            copy ? T("clipboard.copiedSessions", [moving.length, name]) : T("clipboard.movedSessions", [moving.length, name]),
            (payload) => moveFailureHint(payload, copy),
          );
          if (ok) await requestDshRefresh();
          if (ok && !copy) setClipboard({ mode: null, ids: [] });
          if (ok && !copy) {
            // Same undo entry as a paste: a drag-move is a move, and S6 asks for every destructive write to be reversible.
            const groups = new Map();
            for (const session of previous) {
              if (!session.workspaceId || session.workspaceId === workspaceId) continue;
              const bucket = groups.get(session.workspaceId) ?? [];
              bucket.push(session.id);
              groups.set(session.workspaceId, bucket);
            }
            if (groups.size > 0) {
              undoStack.current.push({
                label: T("clipboard.movedSessionsBackWorkspace", [ids.length]),
                run: async () => {
                  for (const [fromId, movedIds] of groups) {
                    await apiSend("POST", "/move", { ids: movedIds, target: { workspaceId: fromId } });
                  }
                  await requestDshRefresh();
                },
              });
            }
          }
          return ok;
        },
        [moveFailureHint, mutate, refreshDshViews, sessionsById, tree],
      );

      // Ctrl+X / Ctrl+C / Ctrl+V belong to the list, not to the browser: the panel has its own clipboard and the OS one would carry text. A field keeps the native shortcuts (the keymap ignores fields) and a dialog stands them down. Only these three ids are claimed: the panel's dispatcher runs from the same keymap and each listener answers only what it has a handler for, so the two never fight over a key.
      useKeymap(
        {
          "list.cut": () => cutOrCopy("cut"),
          "list.copy": () => cutOrCopy("copy"),
          "list.paste": () => pasteClipboard(),
        },
        { bindings: keymap, blocked: () => dialogOpenRef.current },
      );
      return {
        clipboard,
        setClipboard,
        cutOrCopy,
        pasteTarget,
        nodePasteTarget,
        placeSessions,
        pasteClipboard,
        moveSessionsTo,
      };
    }
