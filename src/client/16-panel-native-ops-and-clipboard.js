      // ── native operations ────────────────────────────────────────────────
      // Rename, fork, archive and pin all exist in DSH itself: these callbacks only forward to
      // the host routes wrapping the native services, so the official UI and this panel always
      // agree and the plugin stores none of it (hard constraint 2 / S8).

      // The editor lives in 13e-hook-rename-editor.js: one entry point for the three surfaces,
      // the draft, and the commit rule (an unchanged or emptied name is a cancel, not a write).
      const { renaming, beginRename, beginRenameAfterClick, cancelRename, commitRename, renameProps, renameEntity } = useRenameEditor({
        mutate,
        tree,
        sessionsById,
        setHint,
        blockedByBinding,
      });

      /** Run one native session operation over every target session. A container can sit in the
       * check-set, and a session route must not be sent one — but skipping it silently would leave
       * the user believing the folders went along, so the success hint names how many were skipped. */
      const forEachTarget = useCallback(
        async (path, body, successHint) => {
          const ids = targets.filter((id) => sessionsById.has(id));
          const skipped = targets.length - ids.length;
          if (ids.length === 0) {
            setHint(targets.length > 0 ? T("native.actionsApplySessionsSelectSessionFirst") : T("common.selectSessionFirst"));
            return;
          }
          // Archive, pin and unarchive belong to the parent: a child inherits both.
          if (blockedByBinding(ids)) return;
          await mutate(async () => {
            for (const id of ids) {
              await apiSend("POST", `/sessions/${encodeURIComponent(id)}${path}`, body ?? {});
            }
          }, skipped > 0 ? T("native.foldersSkipped", [successHint, skipped]) : successHint);
          // Archive and pin live in DSH's workspace registry, and it announces nothing when they
          // change, so the panel — which made the change — tells DSH to re-pull.
          await requestDshRefresh();
        },
        [blockedByBinding, mutate, sessionsById, targets],
      );

      const togglePin = useCallback(() => {
        if (targets.length === 0) {
          setHint(T("native.selectSessionPin"));
          return;
        }
        if (!sessionsById.has(targets[0])) {
          setHint(T("native.sessionsPinned"));
          return;
        }
        // The first *session* decides the direction: a container in front of it must not make
        // the whole action a refusal.
        const firstSession = targets.find((id) => sessionsById.has(id));
        if (!firstSession) {
          setHint(T("native.sessionsPinned"));
          return;
        }
        // Newest pin comes first, so "all pinned" means "the first target is pinned".
        const pinned = sessionsById.get(firstSession)?.pinned === true;
        forEachTarget(pinned ? "/unpin" : "/pin", {}, pinned ? T("common.unpinned") : T("common.pinned"));
      }, [forEachTarget, sessionsById, targets]);

      /** Archive / unarchive, where `value` makes the direction explicit so the More menu can offer
       * both items without guessing while the toolbar button toggles (undefined); archiving keeps
       * the log and the position, it only de-emphasises the row (hard constraint 3). */
      const setArchive = useCallback(async (value) => {
        if (targets.length === 0) {
          setHint(T("native.selectSessionArchive"));
          return;
        }
        if (!targets.some((id) => sessionsById.has(id))) {
          setHint(T("native.sessionsArchived"));
          return;
        }
        // true = archive, false = unarchive, undefined = toggle off the first row.
        const wantArchive = value === undefined
          ? sessionsById.get(targets[0])?.archived !== true
          : value === true;
        if (!wantArchive) {
          forEachTarget("/unarchive", {}, T("native.unarchived"));
          return;
        }
        // Archiving with running work is supported by WorkspaceController.archiveSession({ stopActivity: true }).
        // Confirm the interruption before asking the public command to stop activity and archive the session.
        const running = targets.some((id) => sessionsById.get(id)?.running === true);
        if (running) {
          const confirmed = await dialogs.confirm({
            title: T("native.sessionRunning"),
            message: T("native.oneThemStillRunningStopArchiveUnfinished"),
            confirmLabel: T("native.stopArchive"),
            danger: true,
          });
          if (!confirmed) return;
          forEachTarget("/archive", { stopActivity: true }, T("native.stoppedArchived"));
          return;
        }
        forEachTarget("/archive", {}, T("common.archived"));
      }, [dialogs, forEachTarget, sessionsById, targets]);
      const toggleArchive = useCallback(() => setArchive(undefined), [setArchive]);

      const forkSession = useCallback(() => {
        const session = selected ? sessionsById.get(selected) : null;
        if (!session) {
          setHint(T("native.selectOneSessionFork"));
          return;
        }
        // A fork of a delegation would be a standalone copy of part of a run.
        if (blockedByBinding([session.id])) return;
        mutate(async () => {
          const result = await apiSend("POST", `/sessions/${encodeURIComponent(session.id)}/fork`, {});
          if (result?.sessionId) setSelected(result.sessionId);
        }, T("native.forkedNewSession"));
      }, [blockedByBinding, mutate, selected, sessionsById]);

      // ── commands that are still placeholders ─────────────────────────────
      // Toggle, not open: the outside-mousedown handler cannot close a menu the same pointer
      // press is about to re-open, so the button owns the switch.
      const moreMenu = useCallback((event) => {
        const element = event?.currentTarget ?? null;
        const rect = element?.getBoundingClientRect?.();
        setMore((previous) =>
          previous
            ? null
            : { element, left: rect?.left ?? 200, bottom: rect?.bottom ?? 100 },
        );
      }, []);

      // Cut / copy / paste lives in 13f-hook-clipboard.js: the clipboard state, the two paste
      // targets, the three transactions and Ctrl+X/C/V.
      const {
        clipboard,
        setClipboard,
        cutOrCopy,
        pasteTarget,
        nodePasteTarget,
        placeSessions,
        pasteClipboard,
        moveSessionsTo,
      } = useClipboard({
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
      });

      /** New session. DSH owns creation: `uiWorkspace.startSession(workspaceId)` opens a draft
       * bound to a workspace, and anything else would produce a session DSH's own sidebar does
       * not know about, so the plugin asks the host instead of writing. */
      const newSession = useCallback((targetWorkspaceId) => {
        const uiWorkspace = serviceOf("uiWorkspace");
        if (!uiWorkspace || typeof uiWorkspace.startSession !== "function") {
          setHint(T("common.dshVersionExposesNewSessionApi"));
          return;
        }
        // The draft belongs where the user is standing: the row they asked from (a workspace, a
        // folder inside one, a session), else the scope's nearest workspace. `workspaceForDraft`
        // owns that rule; reading `node.workspaceId` here would send a folder draft to the default.
        const workspaceId = workspaceForDraft(targetWorkspaceId, scope, tree);
        // No workspace means refuse rather than redirect to DSH's default: the menus do not offer
        // it there, but the keyboard (Ctrl+N) and the detached window arrive without a menu.
        if (!workspaceId) {
          setHint(T("common.newSessionHasStartedInsideWorkspace"));
          return;
        }
        // A folder is not a place DSH knows about. Arm the host *before* the draft exists, so the
        // baseline it remembers makes the new row recognisable, and it files the session into the
        // folder the moment DSH's log appears, panel open or not.
        const folder = draftFolderOf(targetWorkspaceId, scope, tree, workspaceId);
        if (folder) void armDraftPlacement(folder);
        try {
          uiWorkspace.startSession(workspaceId);
          // Same rule as opening: an overlay steps aside for the draft it just opened; a window
          // does not — it would be closing itself.
          if (windowHost()) setHint(T("native.newSessionStartedDsh"));
          else panelStore.set(false);
        } catch (error) {
          setHint(String(error?.message ?? error));
        }
      }, [scope, tree]);

      useEffect(() => {
        if (!hint) return;
        const timer = setTimeout(() => setHint(""), 2600);
        return () => clearTimeout(timer);
      }, [hint]);
