    // ── Small building blocks ──────────────────────────────────────────────
    function Btn({ className, title, onClick, disabled, children, icon, iconOnly }) {
      return h(
        "button",
        {
          type: "button",
          className: className + (iconOnly ? " icon-only" : ""),
          title,
          disabled: disabled === true,
          onClick,
        },
        icon ? h("span", { className: "ic", "data-i": icon }, h(Icon, { name: icon })) : null,
        iconOnly ? null : h("span", null, children),
      );
    }

    /** Inline editor for a row's name: the row keeps its geometry and swaps only the label for an input, so a
     * rename never opens a dialog or moves the list under the pointer. Enter commits, Escape cancels, leaving
     * commits — Explorer's contract; `done` keeps it from running twice (Enter, then the unmounting blur). */
    function RenameInput({ className, value, onChange, onCommit, onCancel }) {
      const ref = useRef(null);
      const done = useRef(false);
      useEffect(() => {
        const element = ref.current;
        if (!element) return;
        element.focus();
        if (typeof element.select === "function") element.select();
      }, []);
      const finish = (run) => {
        if (done.current) return;
        done.current = true;
        run();
      };
      return h("input", {
        ref,
        className,
        value,
        spellCheck: false,
        autoComplete: "off",
        onClick: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
        onDoubleClick: (event) => event.stopPropagation(),
        onChange: (event) => onChange(event.target.value),
        onKeyDown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            finish(onCommit);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish(onCancel);
          }
        },
        onBlur: () => finish(onCommit),
      });
    }

    function Trow({ scope, icon, label, count, active, tone, depth = 0, hasKids = false, expanded = false, pinned = false, onToggle, onSelect, draggable, onDragStart, onDrop, onDropNode, canDropNode, dropRefusal, onRefuse, dropActive, rename, onBeginRename, onContextMenu }) {
      // Native drag feedback: "ok" paints the accent outline, "bad" greys the row. The browser knows nothing
      // of our tree rules, so an impossible move has to be visible *before* the pointer is released.
      const [dropState, setDropState] = useState(null);
      // The sentence already shown for this payload: dragover fires per pointer frame, and a row that
      // explained itself each time would repaint the status bar sixty times a second.
      const [refused, setRefused] = useState(null);
      // A row answers a hover when it can *decide* about it, even if it cannot take the drop: "all sessions" and
      // the bin refuse by greying out and saying why, instead of letting the gesture look broken.
      const answersDrag =
        typeof onDrop === "function" ||
        typeof onDropNode === "function" ||
        typeof canDropNode === "function" ||
        typeof dropRefusal === "function";
      return h(
        "div",
        {
          className:
            "trow" +
            (tone === "ws" ? " ws" : "") +
            (tone === "shortcut" ? " sc" : "") +
            (active ? " sel" : "") +
            (pinned ? " pinned" : "") +
            (dropState === "ok" || dropActive ? " drop" : "") +
            (dropState === "bad" ? " bad" : ""),
          "data-scope": scope,
          "data-drop": dropState ?? undefined,
          style: { paddingLeft: 6 + depth * 14 },
          // A row being renamed must not start a drag: the pointer is in the input.
          draggable: draggable === true && !rename,
          onDragStart: draggable && !rename ? onDragStart : undefined,
          onDragEnd: () => {
            // The drag source owns the shared payload; clearing it here covers dropped and aborted.
            setDropState(null);
            dragPayload = null;
          },
          onDragOver: answersDrag
            ? (event) => {
                // Two payloads arrive: a bare node id ("text/plain") from a container drag and the JSON id list
                // on SESSION_DRAG_TYPE from a session drag; the validator decides per payload.
                const types = Array.from(event.dataTransfer?.types ?? []);
                const sessionDrag = types.includes(SESSION_DRAG_TYPE);
                if (!sessionDrag && !types.includes("text/plain")) return;
                // Reading data during dragover is forbidden for custom types in most browsers, so the source id
                // comes from the shared drag state the row set when the drag began.
                const kind = sessionDrag ? "session" : "node";
                const verdict = canDropNode ? canDropNode(scope, kind) : true;
                // A row that can decide but owns no handler for this half must still refuse: accepting a drop
                // nothing acts on would lose the payload.
                const handler = sessionDrag ? onDrop : onDropNode;
                if (verdict && typeof handler === "function") {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropState !== "ok") setDropState("ok");
                } else {
                  // Refusing the default is what makes the browser show 🚫 and the row grey out.
                  event.dataTransfer.dropEffect = "none";
                  if (dropState !== "bad") setDropState("bad");
                  // Grey is a verdict, not an explanation: say which rule refused, once per hover.
                  const reason = typeof dropRefusal === "function" ? dropRefusal(scope, kind) : null;
                  if (reason && reason !== refused) {
                    setRefused(reason);
                    onRefuse?.(reason);
                  }
                }
              }
            : undefined,
          onDragLeave: answersDrag
            ? () => {
                setDropState(null);
                setRefused(null);
              }
            : undefined,
          onDrop: answersDrag
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                setDropState(null);
                setRefused(null);
                const types = Array.from(event.dataTransfer?.types ?? []);
                const sessionDrag = types.includes(SESSION_DRAG_TYPE);
                const verdict = canDropNode ? canDropNode(scope, sessionDrag ? "session" : "node") : true;
                if (!verdict) return;
                const handler = sessionDrag ? onDrop : onDropNode;
                if (typeof handler === "function") handler(scope, event);
              }
            : undefined,
          onClick: (event) => {
            event.stopPropagation();
            if (!rename) onSelect(scope);
          },
          // A double click on a tree row enters it like a single click; without this the browser selected the
          // label text instead, which read as "a double click does not open a workspace".
          onDoubleClick: (event) => {
            event.stopPropagation();
            if (!rename) onSelect(scope);
          },
          onContextMenu,
        },
        h(
          "span",
          {
            className: "caret" + (hasKids ? "" : " hidden"),
            onClick: (event) => {
              if (!hasKids) return;
              event.stopPropagation();
              onToggle(scope);
            },
          },
          hasKids ? h(Icon, { name: expanded ? "chevdown" : "chevright", size: 14 }) : null,
        ),
        h("span", { className: "ic" }, h(Icon, { name: icon, size: 14 })),
        rename
          ? h(RenameInput, {
              className: "lbl-edit",
              value: rename.value,
              onChange: rename.onChange,
              onCommit: rename.onCommit,
              onCancel: rename.onCancel,
            })
          : h("span", { className: "lbl" }, label),
        // The pinned mark: the row stays where it lives and only sorts first, so this glyph is the whole
        // visible difference (see the .tpin rule).
        pinned ? h("span", { className: "tpin", title: T("common.pinned") }, h(Icon, { name: "pin", size: 10 })) : null,
        // A shortcut is a reference and says so in words: the row keeps the target's glyph, the label marks it
        // as a pointer, and the hint carries the lifecycle rule — deleting it is refused, unlinking is the way out.
        tone === "shortcut"
          ? h(
              "span",
              { className: "sctag", title: T("tree.shortcutDeletingRemovesMarkFileStays") },
              T("common.shortcut"),
            )
          : null,
        // Same affordance as a list row: the pencil appears on hover/selection only.
        !rename && onBeginRename
          ? h(
              "span",
              {
                className: "nm-editbtn",
                title: T("common.rename"),
                onClick: (event) => {
                  event.stopPropagation();
                  onBeginRename();
                },
              },
              h(Icon, { name: "pencil", size: 10 }),
            )
          : null,
        Number.isFinite(count) ? h("span", { className: "cnt" }, formatCount(count)) : null,
      );
    }

    function Empty({ icon, title, hint }) {
      return h(
        "div",
        { className: "empty" },
        h("div", { className: "big" }, h(Icon, { name: icon, size: 34 })),
        h("div", { className: "t" }, title),
        hint ? h("div", { className: "s" }, hint) : null,
      );
    }

    // ── Tree pane ──────────────────────────────────────────────────────────
    function TreePane({
      tree,
      scope,
      onSelect,
      expanded,
      onToggle,
      width,
      onMove,
      onDropSessions,
      onPlaceSessions,
      onDropShortcut,
      // Hints leave the tree through a prop: TreePane is module-level, so Panel's `setHint` is not in scope.
      onHint,
      rename,
      onBeginRename,
      onNodeContextMenu,
      onDropOnFixed,
      canDropOnFixed,
      onShortcutContextMenu,
      // Blank area in the rail: refresh / paste / new folder, the three commands the list offers too — the rail
      // has no other background to stand on. Rows stop their own event; this fires only in the gaps.
      onBlankContextMenu,
      onHighlight,
      // Activating a *reference* must land on what it points at: the shortcut id used to go to the folder's
      // own onSelect, so the panel stood inside an empty node and the list went blank.
      onOpenShortcut,
      pins,
      // Quick access is the host's bookmark list, not a derived view of `pins`: pinning orders a row inside the
      // tree, this keeps a container one click away from anywhere.
      quickAccess,
      // A drop on the quick-access *label* parks the dragged container there — the only part of the strip that
      // is about the strip; its rows are the folders themselves, so a drop on one goes inside it.
      onDropOnQuick,
      sessionsById,
    }) {
      const counts = tree?.counts ?? {};
      const nodes = tree?.nodes ?? {};
      const children = tree?.children ?? {};
      // A session shortcut points outside the tree, so resolving its label and glyph needs the session table:
      // without it the row could only say "broken shortcut" — the bug that made new shortcuts look dead.
      const sessionOf = (id) => sessionsById?.get?.(id) ?? null;
      // The rail is navigation only: favorites / todos / ungrouped are pages, not directories, and a shortcut
      // inside one is listed in that page's pane rather than in a tree branch.
      const railOwned = new Set([FIXED.favorites, FIXED.todos, FIXED.ungrouped]);

      /** What a drop on a container row means — one definition, every row: a tree row and a quick-access row are
       * the same target, whatever you drag ends up *inside* it. Reading a strip row as a strip gesture made a
       * bookmarked folder refuse a file it happily took one level down in the tree. */
      const containerDrop = (targetId) => {
        const target = nodes[targetId];
        const acceptsDrop = Boolean(target?.accepts?.folder || target?.accepts?.shortcut);
        // The verdict half is wired for every row, the acting half only where the host says it can take
        // something; a row that stayed silent left the gesture (a session onto "all sessions") with no cue.
        const answers = {
          canDropNode: (id, draggedKind) => {
            if (draggedKind === "session") {
              // A workspace or ungrouped can take a session through membership transfer or placement; any other
              // reference container takes it as a shortcut. Without this the row never highlights and the drop is refused before `onDrop`.
              const node = nodes[id];
              if (!node) return false;
              if (node.accepts?.session) return true;
              return Boolean(node.accepts?.shortcut && typeof onDropShortcut === "function");
            }
            // The row lights up when *something* in the set may land in it; the drop moves the legal half.
            const sources = draggedNodeIds();
            return sources.some((source) => source !== id && canDropInTree(source, id, nodes, children));
          },
          dropRefusal: (id, draggedKind) => dropRefusalFor(id, draggedKind, { nodes, children }),
          onRefuse: onHint ? (message) => onHint(message) : undefined,
        };
        if (!acceptsDrop) return answers;
        return {
          ...answers,
          // A whole check-set can arrive: every ticked container moves and the ones the rules refuse drop out
          // of the batch with one hint rather than cancelling the gesture.
          onDropNode: (id) => {
            const sources = draggedNodeIds().filter((source) => source !== id);
            if (sources.length === 0) return;
            const legal = sources.filter((source) => canDropInTree(source, id, nodes, children));
            if (legal.length === 0) {
              onHint?.(T("common.fitWorkspaceCannotGoInsideWorkspaceFolder"));
              return;
            }
            if (legal.length < sources.length) {
              onHint?.(T("common.fitWorkspaceCannotGoInsideWorkspaceFolder"));
            }
            onMove?.(legal, id);
          },
          // Dropping *sessions* changes where they are filed: a workspace can transfer membership or fork a copy,
          // ungrouped uses placement only, and a user folder takes a placement or a shortcut. No payload is relocated.
          onDrop:
            onDropSessions || onPlaceSessions || onDropShortcut
              ? (id, event) => {
                  const ids = draggedSessionIds(event);
                  if (ids.length === 0) return;
                  const node = nodes[id];
                  if (!node) return;
                  const copy = event.ctrlKey || event.metaKey;
                  if (node.accepts?.session && node.workspaceId) {
                    onDropSessions?.(ids, node.workspaceId, copy);
                  } else if (node.accepts?.session) {
                    onPlaceSessions?.(ids, id);
                  } else if (node.accepts?.shortcut && onDropShortcut) {
                    onDropShortcut(id, ids);
                    onHint?.(T("tree.shortcutCreatedStays"));
                  }
                }
              : undefined,
        };
      };

      // The fixed band is a rail of always-reachable entries (root, all sessions, ungrouped, bin, todos,
      // favorites) and the tree is where things really live — not duplicates: the rail stays in view while the
      // tree is expanded three levels deep. Every entry shows its count, the bin included: numbers that only
      // sometimes appear read as broken.
      const rows = [];
      // Highlight for the quick-access drop zone: one flag for the band — caption and placeholder share the target.
      const [quickOver, setQuickOver] = useState(false);
      // A caller that predates pins still gets a working tree: pinning is decoration, not a precondition.
      const pinnedMap = pins ?? {};
      const trashCount = counts[FIXED.trash] ?? 0;
      const fixedEntries = [
        { id: FIXED.root, icon: "folder", get label() { return T("common.root"); }, count: counts[FIXED.root] ?? 0 },
        { id: FIXED.all, icon: "details", get label() { return T("common.allSessions"); }, count: counts[FIXED.all] ?? 0 },
        { id: FIXED.ungrouped, icon: "chat", get label() { return T("common.ungrouped"); }, count: counts[FIXED.ungrouped] ?? 0 },
        { id: FIXED.trash, icon: "trash", get label() { return T("common.trash"); }, count: trashCount },
        { id: FIXED.todos, icon: "todo", get label() { return T("common.toDo"); }, count: counts[FIXED.todos] ?? 0 },
        { id: FIXED.favorites, icon: "star", get label() { return T("common.favorites"); }, count: counts[FIXED.favorites] ?? 0 },
      ];

      // Root, ungrouped, todos and favorites accept drops (a shortcut, a folder, a session into ungrouped); the
      // bin and the flat list only take a navigate. `accepts` ships with every node, so a wrong target greys out.
      for (const entry of fixedEntries) {
        const node = nodes[entry.id] ?? null;
        const accepts =
          Boolean(node?.accepts && (node.accepts.folder || node.accepts.session || node.accepts.shortcut)) &&
          typeof onDropOnFixed === "function";
        // The rail is a row of buttons: every entry opens its page and none grows a subtree — expanding put a
        // truncated copy of favorites under a heading read as a page name, and chevrons made them look like folders.
        rows.push(
          h(Trow, {
            key: "fixed-" + entry.id,
            scope: entry.id,
            icon: entry.icon,
            label: entry.label,
            count: entry.count,
            active: scope === entry.id,
            depth: 0,
            onSelect,
            onContextMenu: onNodeContextMenu
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelect(entry.id);
                  onNodeContextMenu(event, { kind: "fixed", id: entry.id, nodeId: entry.id, node: node ?? { id: entry.id, fixed: true } });
                }
              : undefined,
            // A fixed entry is a drop target for a *drag*, never a move target, and it must be wired on BOTH
            // channels (`onDrop` for sessions, `onDropNode` for containers) — only the latter made a session
            // drop on favorites do nothing.
            onDrop: accepts ? (targetId, event) => onDropOnFixed(targetId, event) : undefined,
            onDropNode: accepts ? (targetId, event) => onDropOnFixed(targetId, event) : undefined,
            // Both halves are wired even when the entry takes nothing: the row greys out and `dropRefusal` names
            // the rule — an unwired "all sessions" / bin swallowed the gesture in silence.
            canDropNode: (targetId) =>
              accepts && typeof canDropOnFixed === "function" ? canDropOnFixed(targetId) : false,
            dropRefusal: (targetId, kind) => dropRefusalFor(targetId, kind, { nodes, children }),
            onRefuse: onHint ? (message) => onHint(message) : undefined,
          }),
        );
      }

      // Quick access — containers parked here on purpose. A strip of buttons like the rail: a row opens its scope
      // and nothing unfolds, so the band keeps a fixed height. It is drawn even when empty, because its *label*
      // is the target of the drag that fills it — a label that only appears after the first bookmark cannot be
      // found by the very drag that would create it. Its rows are the folders themselves, so a drop there goes
      // *inside* that folder, not into the strip.
      const quickRows = Array.isArray(quickAccess) ? quickAccess : [];
      // Multi-select drag: every dragged container is parked, not just the one under the pointer.
      const quickSources = () => draggedNodeIds();
      // One sentence per gesture: the band is a single surface and dragover fires per frame.
      const quickSay = (message) => {
        if (!message || quickHinted === message) return;
        quickHinted = message;
        onHint?.(message);
      };
      const quickDropProps =
        typeof onDropOnQuick === "function"
          ? {
              onDragOver: (event) => {
                // A row inside the band owns its own drop (see containerDrop), so the band's verdict only
                // covers its own surface: the caption, the empty line, the blank strips beside them.
                if (event.target?.closest?.(".trow")) return;
                const types = Array.from(event.dataTransfer?.types ?? []);
                // A session cannot become a bookmark, so the band says where the file *can* go.
                if (types.includes(SESSION_DRAG_TYPE)) {
                  quickSay(T("tree.sessionCannotBookmarkedDropOneFolderRows"));
                  return;
                }
                const sources = quickSources();
                if (sources.length === 0) {
                  // A drag from another window leaves no module state: text/plain is the only half that
                  // survives the hop, so the strip takes it and reads the id at drop time.
                  if (!types.includes("text/plain")) return;
                  quickHinted = "";
                  event.preventDefault();
                  event.dataTransfer.dropEffect = dropEffectFor(event.dataTransfer, "copy");
                  if (!quickOver) setQuickOver(true);
                  return;
                }
                // The strip holds folders and workspaces only; asking here refuses the drag *before* the write,
                // instead of promising it was parked for an id the host would only skip.
                const bookmarkable = sources.filter((id) => isBookmarkableNode(nodes[id]));
                if (bookmarkable.length === 0) {
                  quickSay(T("common.quickAccessHoldsFoldersWorkspaces"));
                  event.dataTransfer.dropEffect = "none";
                  return;
                }
                quickHinted = "";
                event.preventDefault();
                // A drop here *adds* an entry point; nothing moves on disk, so the cursor says copy.
                event.dataTransfer.dropEffect = dropEffectFor(event.dataTransfer, "copy");
                if (!quickOver) setQuickOver(true);
              },
              onDragLeave: (event) => {
                // Moving between the band's own children fires leave/enter pairs; only a real exit ends it.
                if (event.currentTarget?.contains?.(event.relatedTarget)) return;
                quickHinted = "";
                setQuickOver(false);
              },
              onDrop: (event) => {
                event.preventDefault();
                event.stopPropagation();
                quickHinted = "";
                let sources = quickSources();
                if (sources.length === 0) {
                  // The shared payload is gone (another window): the DataTransfer is the only source left.
                  const raw = String(event.dataTransfer?.getData?.("text/plain") ?? "").trim();
                  if (raw) sources = [raw];
                }
                dragPayload = null;
                setQuickOver(false);
                if (sources.length > 0) onDropOnQuick(sources);
              },
            }
          : {};
      rows.push(h("div", { key: "sep-quick", className: "tsep" }));
      // Quick access is *one* drop surface: a folder dropped anywhere that is not a row parks it here; its rows
      // mean the opposite — a file dropped on a row goes inside that folder and never re-bookmarks the strip.
      const quickBand = [];
      quickBand.push(
        h(
          "div",
          {
            key: "cap-quick",
            className: "tcap",
            title: T("tree.dragFolderWorkspaceAddBookmarkDropRow"),
          },
          T("tree.quickAccess"),
        ),
      );
      if (quickRows.length === 0) {
        // An empty band still says what it is for: this line is the reminder, the band around it the target.
        quickBand.push(h("div", { key: "quick-empty", className: "tghost" }, T("tree.dragFolderWorkspace")));
      }
      for (const id of quickRows) {
          const node = nodes[id];
          if (!node) continue;
          quickBand.push(
            h(Trow, {
              key: "quick-" + id,
              scope: id,
              icon: iconOfNode(node, tree),
              label: nodeLabel(node, tree, sessionOf),
              count: counts[id] ?? 0,
              active: scope === id,
              tone: node.kind === "shortcut" ? "shortcut" : node.type === "workspace" ? "ws" : "default",
              // A bookmark drags as the container it points at.
              draggable: true,
              onDragStart: (event) => {
                dragPayload = { kind: "node", id, ids: [id], sessions: [], nodes: [id] };
                event.dataTransfer.setData("text/plain", id);
                // Either gesture is real: moved into a folder, or offered as a copy to the caption.
                event.dataTransfer.effectAllowed = "copyMove";
              },
              // This row *is* the folder: a drop lands inside it, exactly as one level down in the tree — not a
              // strip gesture.
              ...containerDrop(id),
              onSelect,
              // The same menu as the row's twin in the tree — "remove from quick access" included.
              onContextMenu: onNodeContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    (onHighlight ?? onSelect)?.(id);
                    onNodeContextMenu(event, {
                      kind: node.type === "workspace" ? "workspace" : "folder",
                      id: node.type === "workspace" ? node.workspaceId ?? id : id,
                      nodeId: id,
                      node,
                      surface: "tree",
                    });
                  }
                : undefined,
            }),
          );
      }
      rows.push(
        h("div", { key: "quick-band", className: "qband" + (quickOver ? " qdrop" : ""), ...quickDropProps }, quickBand),
      );

      rows.push(h("div", { key: "sep-dir", className: "tsep" }));
      rows.push(h("div", { key: "cap-dir", className: "tcap" }, T("common.folders")));

      // A function declaration rather than a const arrow: it recurses into itself and the tree walk below calls
      // it, so a `const` would still be in its temporal dead zone there.
      function walk(id, depth) {
        const node = nodes[id];
        if (!node) return;
        // The three reference containers are rail rows and the rail renders their children too, so walking into
        // them here would list the shortcut twice. The root is a rail row as well — the tree band *is* its
        // contents, which is why it is not in `railOwned`.
        const kids = (children[id] ?? [])
          .map((child) => nodes[child])
          .filter((child) => child && child.id !== FIXED.all && child.id !== FIXED.trash && !railOwned.has(child.id))
          // A session shortcut is a bookmark, not a branch: it has no subtree, and the row it drew looked
          // like a container that opened nothing; the folder's list still shows it.
          .filter((child) => !(child.kind === "shortcut" && child.shortcutKind === "session"))
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          // Pinning is a ranking, not a band: a pinned row sorts first among its siblings; hoisting it into
          // quick access would read as "the folder moved". Array#sort is stable, so manual order survives.
          .sort((a, b) => Number(Boolean(pinnedMap[b.id])) - Number(Boolean(pinnedMap[a.id])));
        const isOpen = expanded.has(id);
        // A workspace row renames the *native* record, a folder row the sidecar node: never mix the id spaces.
        const renameKind = node.type === "workspace" ? "workspace" : "folder";
        const effectiveId = node.type === "workspace" ? node.workspaceId ?? id : id;
        rows.push(
          h(Trow, {
            key: "dir-" + id,
            scope: id,
            icon: iconOfNode(node, tree),
            label: nodeLabel(node, tree, sessionOf),
            count: counts[id] ?? 0,
            active: scope === id,
            tone: node.kind === "shortcut" ? "shortcut" : node.type === "workspace" ? "ws" : "default",
            depth,
            hasKids: kids.length > 0,
            expanded: isOpen,
            pinned: Boolean(pinnedMap[id]),
            onToggle,
            // A shortcut is a reference, not a place: activating it goes to the original instead of standing
            // in an empty scope.
            onSelect:
              node.kind === "shortcut" && onOpenShortcut
                ? (event) => {
                    event?.stopPropagation?.();
                    onHighlight?.(id);
                    onOpenShortcut(node);
                  }
                : onSelect,
            // Either id space: see the same note in the list's container rows.
            rename:
              rename &&
              (rename.id === effectiveId || rename.id === id) &&
              rename.kind === renameKind &&
              rename.surface !== "list"
                ? rename
                : null,
            // Fixed containers are not the user's to rename, so no editor. A workspace is addressed by its native
            // workspaceId — the tree id (w-<uuid>) on the folder route answers bad-request — and the default
            // workspace's label is synthetic, so editing it is a no-op. Fixed rows get no context menu either:
            // every item would be disabled.
            onContextMenu:
              node.kind === "shortcut" && onShortcutContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    // Highlight, never navigate: navigation clears the checked set, and a right-click inside
                    // a selection must act on the whole selection.
                    (onHighlight ?? onSelect)?.(id);
                    onShortcutContextMenu(event, { kind: "shortcut", id, nodeId: id, node });
                  }
                : onNodeContextMenu
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      (onHighlight ?? onSelect)?.(id);
                      onNodeContextMenu(event, { kind: renameKind, id: effectiveId, nodeId: id, node, surface: "tree" });
                    }
                  : undefined,
            onBeginRename:
              onBeginRename && !node.fixed && node.kind !== "shortcut"
                ? () => onBeginRename(renameKind, effectiveId, "tree")
                : undefined,
            // A shortcut drags like any row: moving it moves the *reference*, never the target.
            draggable: node.type === "folder" ? !node.fixed : true,
            onDragStart: (event) => {
              dragPayload = { kind: "node", id };
              event.dataTransfer.setData("text/plain", id);
              // A tree row is both movable (into a folder) and copyable (a shortcut, a bookmark).
              event.dataTransfer.effectAllowed = "copyMove";
            },
            // Whatever lands here goes *inside* this node.
            ...containerDrop(id),
          }),
        );
        if (isOpen) for (const child of kids) walk(child.id, depth + 1);
      }

      // The tree starts at the root only: the bin is the one node outside the root, and the fixed band offers it.
      walk(FIXED.root, 0);
      // The empty tail of the rail: rows fill from the top, so a short tree leaves bare `<aside>` — a filler
      // makes that remainder one honest target for the blank-area menu and for drops.
      rows.push(h("div", { key: "tree-blank", className: "tblank", "aria-hidden": "true" }));

      return h(
        "aside",
        {
          className: "pane-tree",
          id: "se-tree",
          style: { flexBasis: width + "px", width: width + "px" },
          // Rows carry their own menu and stop the event; this is the rail's bare background. The closest() guard
          // covers tree rows, whose handler does not call stopPropagation.
          onContextMenu: onBlankContextMenu
            ? (event) => {
                if (event.target?.closest?.(".trow")) return;
                event.preventDefault();
                onBlankContextMenu(event);
              }
            : undefined,
        },
        rows,
      );
    }
