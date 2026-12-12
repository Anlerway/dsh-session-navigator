    // ── Panel hook: picking rows ───────────────────────────────────────────
    // Selection is a gesture, not a state: the panel owns `selected` and `checked`, this hook
    // owns what each gesture does to them. A plain click picks one row, a modifier or the checkbox
    // adds to the set, the header box means "the rows on screen", and a right-click never
    // collapses a multi-selection.

    /** Row gestures: click, right-click highlight, checkbox, marquee. The two setters come in from
     * Panel because the toolbar and every multi-row command read the same state. */
    function useSessionSelection({ setSelected, setChecked, filteredInScope, checked, selected }) {
      /** One row under the pointer, and only that one: the check-set becomes this row, since every
       * multi-row command reads it, while a modifier toggles and `preserve` (right-click) keeps a
       * multi-selection intact — the menu acts on the set as it stood when the press arrived. */
      const selectRow = useCallback((id, event) => {
        const modifier = Boolean(event && (event.ctrlKey || event.metaKey));
        setSelected(id);
        setChecked((previous) => {
          if (modifier) {
            const next = new Set(previous);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          }
          if (event?.preserve === true && previous.size > 1 && previous.has(id)) return previous;
          return previous.size === 1 && previous.has(id) ? previous : new Set([id]);
        });
      }, []);

      /** A container right-click selects without entering: entering clears the checked set and
       * would collapse a multi-selection onto the row under the pointer. */
      const highlightNode = useCallback((id) => {
        if (!id) return;
        setSelected(id);
        setChecked((previous) => (previous.size > 1 && previous.has(id) ? previous : new Set()));
      }, []);

      /** Check one row, or "all". The second argument is the mode for the header box (toggle)
       * versus Ctrl+A (idempotent); the third is the pane's own id list, the only place that knows
       * the rows actually drawn — folders, workspaces and references included, not just sessions. */
      const checkRow = useCallback((id, mode = "toggle", ids = null) => {
        setChecked((previous) => {
          if (id === null) return new Set();
          if (id === "all") {
            // "All" means the rows this view lists, not "if anything is checked, uncheck
            // everything" — the set it fills comes from the rows on screen, not from the scope.
            const visible = ids ?? filteredInScope.map((session) => session.id);
            if (mode === "on") return new Set(visible);
            const everything = visible.length > 0 && visible.every((each) => previous.has(each));
            return everything ? new Set() : new Set(visible);
          }
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }, [filteredInScope]);

      /** Marquee selection: a press on the blank part of the list and the box it drags write
       * straight into the check set, one id per touched row, live; a press that never moved is a
       * click on nothing, and clears the selection rather than leaving a stale set. */
      const marqueeStart = useCallback((event, pane, rect) => {
        marqueeDrag({
          event,
          pane,
          rect,
          checked,
          // Rows only drag when they are picked, so a press on one of those is that drag; every
          // unpicked row is surface, and drags a box over itself.
          canDragRow: (id) => rowDraggable({ selected: id === selected, checked: checked.has(id) }),
          onPick: (ids) => {
            if (ids === null) {
              setChecked(new Set());
              setSelected(null);
              return;
            }
            setChecked(new Set(ids));
          },
        });
      }, [checked, selected]);
      return { selectRow, highlightNode, checkRow, marqueeStart };
    }
