    // ── Panel hook: dropping a container ───────────────────────────────────
    // The tree and the list both accept a dropped folder or workspace. What may land where is decided
    // by canDropInTree (module scope, shared with the tree pane's own highlight); this hook is the
    // write side: one node, a batch, and the per-row legality filter.

    /** The wire half of a container move: one request per node, because the host route takes a single
     * id. Module scope, not a closure, because the sidebar rail moves containers too and owns its own
     * refresh; one shared description, not a copy that drifts.
     * @param {string[]} nodeIds
     * @param {string} parentId */
    async function sendNodeMoves(nodeIds, parentId) {
      for (const id of nodeIds) {
        if (!id || id === parentId) continue;
        await apiSend("POST", `/nodes/${encodeURIComponent(id)}/move`, { parent: parentId });
      }
    }

    /** The drop targets: single, batch, the hover question, and the list drop. */
    function useDragAndDrop({ mutate, tree, setHint }) {      const moveNodeTo = useCallback(
        (nodeId, parentId) => {
          mutate(() => apiSend("POST", `/nodes/${encodeURIComponent(nodeId)}/move`, { parent: parentId }), T("drag.moved"));
        },
        [mutate],
      );

      /** Move several containers under one parent: one request per node, but a single `mutate`, so one
       * refresh and one toast instead of N of each; a one-item batch stays on `moveNodeTo`, which
       * carries the single-container toast.
       * @param {string | string[]} nodeIds
       * @param {string} parentId */
      const moveNodesTo = useCallback(
        (nodeIds, parentId) => {
          const list = (Array.isArray(nodeIds) ? nodeIds : [nodeIds]).filter((id) => id && id !== parentId);
          if (list.length === 0) return;
          if (list.length === 1) {
            moveNodeTo(list[0], parentId);
            return;
          }
          const name = tree?.nodes?.[parentId]?.name ?? parentId;
          mutate(async () => {
            await sendNodeMoves(list, parentId);
          }, T("common.movedFolders", [list.length, name]));
        },
        [moveNodeTo, mutate, tree],
      );

      /** May any container currently being dragged land on `targetId`? */
      const canDropHere = useCallback(
        (targetId) => {
          const sources = draggedNodeIds();
          if (sources.length === 0) return false;
          return sources.some((source) => canDropInTree(source, targetId, tree?.nodes ?? {}, tree?.children ?? {}));
        },
        [tree],
      );

      /** Drop a dragged container — or a whole check-set of them — onto another one (list surface). */
      const moveNodeHere = useCallback(
        (targetId, sourceIds) => {
          const list = (Array.isArray(sourceIds) ? sourceIds : [sourceIds]).filter((id) => id && id !== targetId);
          if (list.length === 0) return;
          // Each node is checked on its own: a folder carrying a workspace may not land where a plain
          // folder could, and one illegal member must not cancel the move of the rest.
          const legal = list.filter((id) => canDropInTree(id, targetId, tree?.nodes ?? {}, tree?.children ?? {}));
          if (legal.length === 0) {
            setHint(T("common.fitWorkspaceCannotGoInsideWorkspaceFolder"));
            return;
          }
          if (legal.length < list.length) {
            setHint(T("common.fitWorkspaceCannotGoInsideWorkspaceFolder"));
          }
          moveNodesTo(legal, targetId);
        },
        [moveNodesTo, tree],
      );
      return { moveNodeTo, moveNodesTo, canDropHere, moveNodeHere };
    }
