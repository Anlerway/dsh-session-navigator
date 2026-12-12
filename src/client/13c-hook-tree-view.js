    // ── Panel hook: the tree's rows ────────────────────────────────────────
    // Which sessions the current node shows is one switch over data the host ships: the node's mode,
    // each session's home, the flag predicates and the hide-blank-sessions setting.

    /** The rows of the current scope, plus the session lookups derived from them: all projections of
     * `allSessions` + `tree`, nothing here writes. `sessionsById` / `parent` / `currentChildren` travel
     * with the rows because the detail pane reads them for the same selection. */
    function useTreeView({ allSessions, data, tree, scope, selected, listSettings, query, searchScopes, filter }) {
      // The host ships the node's mode (`node.scope`) and each session's home (`session.home`), so this is
      // one switch over data; the client keeps no copy of "a folder shows its subtree".
      /** The live sessions this panel lists, after the hide-blank-sessions setting: a session that never
       * started a turn holds nothing to read. The bin is never filtered, and the selected session stays
       * visible even when blank, so the switch cannot make the current row vanish underfoot. */
      const liveSessions = useMemo(() => {
        const live = allSessions.filter((session) => !session.trashed);
        if (!listSettings.hideBlank) return live;
        return live.filter((session) => session.blank !== true || session.id === selected);
      }, [allSessions, listSettings.hideBlank, selected]);

      const sessionsInScope = useMemo(() => {
        if (!data) return [];
        const nodes = tree?.nodes ?? {};
        // Standing *in* a shortcut to a session: the row has no children and its own scope is "none", so
        // the list would come out empty even though the reference is alive — a reference to a session
        // shows exactly that session.
        const self = nodes[scope];
        if (self?.kind === "shortcut" && self.shortcutKind === "session") {
          const target = allSessions.find((session) => session.id === self.targetId) ?? null;
          return target ? [target] : [];
        }
        const mode = nodes[scope]?.scope ?? "none";
        if (mode === "trash") return allSessions.filter((session) => session.trashed);
        // Everything outside the bin sees live sessions only: a trashed session keeps its flags in the
        // annotations sidecar but must not reappear under Favorites or Root while its payload is binned.
        const live = liveSessions;
        if (mode === "all") return live;
        // Favorites / Todos list the sessions that carry the flag; a reference row shows up as that
        // session, which is why the badge counts both.
        if (mode === "favorites") return live.filter((session) => session.favorite);
        if (mode === "todos") return live.filter((session) => session.todo);
        // Root lists containers, not sessions: the flat list is All Sessions.
        if (mode !== "tree") return [];
        // A container lists the sessions that live *in* it, never the ones below it: flattening the
        // subtree put a nested workspace's sessions on the folder's own level. A reference row still
        // shows what it points at.
        const holder = self?.kind === "shortcut" ? self.ref ?? scope : scope;
        return live.filter((session) => session.home === holder);
      }, [allSessions, data, scope, tree, liveSessions]);

      // What the list may draw: the container's own rows, or — once a needle is in the box — the whole
      // library (see searchBaseSessions).
      const scopeBase = useMemo(
        () =>
          searchBaseSessions({
            needle: query.trim(),
            place: searchScopes.place,
            scope,
            trashScope: FIXED.trash,
            own: sessionsInScope,
            library: liveSessions,
          }),
        [liveSessions, query, scope, sessionsInScope, searchScopes.place],
      );

      // The filter predicates apply on top of the scope and are a view, never a write: clearing them
      // restores exactly the scope's own listing. The bin ignores them, and the global filter scope
      // applies them to the whole library — "find every favorite" from three folders deep.
      const filteredInScope = useMemo(() => {
        if (scope === FIXED.trash) return sessionsInScope;
        const base = filter.scope === "all" ? liveSessions : scopeBase;
        return base.filter((session) => {
          if (filter.favorite !== "all" && session.favorite !== (filter.favorite === "yes")) return false;
          if (filter.archived !== "all" && session.archived !== (filter.archived === "yes")) return false;
          if (filter.todo !== "all" && session.todo !== (filter.todo === "yes")) return false;
          if (filter.tags.length > 0) {
            const tags = new Set(session.tags ?? []);
            // Every selected tag must be present: tags intersect, not union, so two tags narrow.
            if (!filter.tags.every((tag) => tags.has(tag))) return false;
          }
          return true;
        });
      }, [allSessions, filter, scope, scopeBase, liveSessions]);

      const current = useMemo(() => allSessions.find((session) => session.id === selected) ?? null, [allSessions, selected]);

      /** The container the detail pane describes when no session is selected: the *selection* first and
       * the scope second. Reading only the scope was a real bug — a selected workspace row left the pane
       * on Root, so it reported the folder as the workspace. */
      const focusNode = useMemo(() => {
        if (current) return null;
        const picked = selected ? tree?.nodes?.[selected] ?? null : null;
        return picked ?? tree?.nodes?.[scope] ?? null;
      }, [current, scope, selected, tree]);

      // Subagent relations, both directions: the detail pane shows where a child came from and how many
      // children a parent has. Forks are excluded — a fork is an independent session, not a child.
      const sessionsById = useMemo(() => new Map(allSessions.map((session) => [session.id, session])), [allSessions]);
      const parent = useMemo(
        () => (current?.isSubagent && current.parentSession ? sessionsById.get(current.parentSession) ?? null : null),
        [current, sessionsById],
      );
      const currentChildren = useMemo(
        () => (current ? allSessions.filter((session) => session.isSubagent && session.parentSession === current.id) : []),
        [allSessions, current],
      );
      return {
        liveSessions,
        sessionsInScope,
        scopeBase,
        filteredInScope,
        current,
        focusNode,
        sessionsById,
        parent,
        currentChildren,
      };
    }
