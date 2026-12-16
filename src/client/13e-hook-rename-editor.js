    // ── Panel hook: the inline rename editor ───────────────────────────────
    // Selecting a row is enough to rename it: the name turns into an input in place, so the list never
    // loses its context the way a dialog would. The draft and the three entry points are one piece of
    // state; who may be renamed is a rule, not a UI detail.

    /** The panel's rename draft and its entry points. Named `useRenameEditor`, not `useDialogs`:
     * 13-dialogs.js owns that name in this factory scope for DSH's own dialog channel. */
    function useRenameEditor({ mutate, tree, sessionsById, setHint, blockedByBinding }) {
      // The row being renamed: { kind, id, value, original, surface }. One at a time — two open
      // editors would race on the same list.
      const [renaming, setRenaming] = useState(null);
      // One rename entry point for all three surfaces (detail title row, list row, tree row). `kind`
      // says which store owns the name: sessions and workspaces are DSH's own (native calls, nothing
      // stored here), a folder is the plugin's own node.
      const renameEntity = useCallback(
        (kind, id, value) => {
          if (!id || !value) return;
          if (kind === "session") {
            mutate(
              () => apiSend("POST", `/sessions/${encodeURIComponent(id)}/rename`, { title: value }),
              T("rename.sessionRenamed", [value]),
            );
            return;
          }
          if (kind === "workspace") {
            mutate(
              () => apiSend("POST", `/workspaces/${encodeURIComponent(id)}/rename`, { title: value }),
              T("rename.workspaceRenamed", [value]),
            );
            return;
          }
          mutate(() => apiSend("PATCH", `/folders/${encodeURIComponent(id)}`, { name: value }), T("rename.renamed"));
        },
        [mutate],
      );

      // A workspace is addressed by its native workspaceId, a folder by its own node id: the two id
      // spaces never mix.
      const nodeOfEntity = useCallback(
        (kind, id) => {
          if (kind === "folder") return tree?.nodes?.[id] ?? null;
          if (kind === "workspace") {
            return Object.values(tree?.nodes ?? {}).find((node) => node.workspaceId === id) ?? null;
          }
          return null;
        },
        [tree],
      );

      /** Translate whatever the caller has into the id the owning store expects: the list row hands
       * over a *tree node id* for a workspace (`w-<uuid>`) while DSH's rename takes its own, and a
       * request sent with `w-…` comes back workspace/not-found. Normalised here, not per call site. */
      const resolveRenameTarget = useCallback(
        (kind, id) => {
          if (kind === "folder") return id;
          if (kind !== "workspace") return id;
          const node = tree?.nodes?.[id] ?? null;
          if (node?.workspaceId) return node.workspaceId;
          // Already a native id (the context menu and the detail pane pass one).
          return id.startsWith("w-") ? id.slice(2) : id;
        },
        [tree],
      );

      const beginRename = useCallback(
        (kind, id, surface) => {
          if (!id) return;
          id = resolveRenameTarget(kind, id);
          let initial = "";
          if (kind === "session") {
            const session = sessionsById.get(id);
            // A trashed session has no log to append a title event to, so the rename would fail at the
            // host: say so instead of opening an editor that cannot commit.
            if (session?.trashed) {
              setHint(T("rename.sessionsTrashCannotRenamedRestoreThemFirst"));
              return;
            }
            // A delegation has no title of its own: the title event goes to the parent's log, so the
            // parent is what the user names.
            if (blockedByBinding([id])) return;
            // The displayed name, not the raw title: an untitled session shows its cwd folder name,
            // and the user should edit what they see.
            initial = session?.displayTitle ?? session?.title ?? "";
          } else {
            const node = nodeOfEntity(kind, id);
            initial = node?.name ?? "";
          }
          // Where the editor appears. A folder or workspace is drawn in both panes, so "all surfaces"
          // would mount two editors and the second steals focus from the first; blur means commit, so
          // the field would vanish before a key is typed. Only the surface that started it draws it.
          const home = surface ?? (kind === "session" ? "list" : "tree");
          setRenaming({ kind, id, value: initial, original: initial, surface: home });
        },
        [blockedByBinding, nodeOfEntity, resolveRenameTarget, sessionsById],
      );

      const cancelRename = useCallback(() => setRenaming(null), []);

      // A context-menu item is activated by mouse, and the browser hands focus back to the row the
      // moment the menu unmounts, so mounting the editor inside that click blurs it at once — and blur
      // commits. The menu defers the mount past the click; F2 and the detail pane have no pointer event.
      const beginRenameAfterClick = useCallback(
        (kind, id, surface) => {
          window.setTimeout(() => beginRename(kind, id, surface), 0);
        },
        [beginRename],
      );

      const commitRename = useCallback(() => {
        const draft = renaming;
        setRenaming(null);
        if (!draft) return;
        const value = String(draft.value ?? "").trim();
        // An unchanged or emptied name is a cancel, not a write: a blank title would make the session
        // fall back to its cwd and look like a bug.
        if (!value || value === draft.original) return;
        renameEntity(draft.kind, draft.id, value);
      }, [renaming, renameEntity]);

      const renameProps = useMemo(
        () =>
          renaming
            ? {
                kind: renaming.kind,
                id: renaming.id,
                surface: renaming.surface,
                value: renaming.value,
                onChange: (next) => setRenaming((previous) => (previous ? { ...previous, value: next } : previous)),
                onCommit: commitRename,
                onCancel: cancelRename,
              }
            : null,
        [cancelRename, commitRename, renaming],
      );
      // `renameEntity` travels out too: the list and tree rows take it as `onRename`, so the panel
      // commits through this same function.
      return { renaming, beginRename, beginRenameAfterClick, cancelRename, commitRename, renameProps, renameEntity };
    }
