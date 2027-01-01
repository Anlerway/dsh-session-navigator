    // ── Breadcrumbs ────────────────────────────────────────────────────────
    function crumbsFor(tree, scope) {
      const nodes = tree?.nodes ?? {};
      const trail = [];
      let current = nodes[scope];
      const guard = new Set();
      while (current && !guard.has(current.id)) {
        guard.add(current.id);
        const meta = FIXED_META[current.id];
        trail.unshift({
          id: current.id,
          label: current.id === FIXED.root ? T("common.root") : meta?.label ?? current.name ?? current.path ?? current.id,
          icon: meta?.icon ?? iconOfNode(current, tree),
        });
        current = current.parent ? nodes[current.parent] : null;
      }
      if (trail.length === 0) trail.push({ id: FIXED.root, get label() { return T("common.root"); }, icon: "folder" });
      return trail;
    }

    // ── Row renderers ──────────────────────────────────────────────────────

    // The drag channel for session rows: a private type with a JSON payload, never the bare
    // node id "text/plain" carries. A folder dropped on a workspace is a *virtual* move,
    // sessions are a real file move, and the difference is not recoverable from a bare id.
    const SESSION_DRAG_TYPE = "application/x-dsh-session-ids";

    // The drag source's own record of what it carries, cleared on dragend.
    // `dataTransfer.getData` returns nothing during `dragover` for custom types (browsers
    // only expose the type list until the drop), so a target cannot learn what it would
    // receive in time to grey itself out.
    let dragPayload = null;

    // The one sentence quick access already said this gesture: dragover fires on every pointer
    // frame, so the refusal is written once instead of repainting the status bar sixty times.
    let quickHinted = "";
    // May a dragged node land on one row? `accepts.*` and `hasWorkspace` ship with /bootstrap,
    // derived by src/domain/tree-rules.js, so this reads the host's rules rather than copying
    // them — the one thing it decides alone: a node never lands in its own subtree.
        /**
     * @param {string} nodeId the node being dragged
     * @param {string} parentId the row it would land on
     * @param {Record<string, any>} nodes
     * @param {Record<string, string[]>} children
     * @returns {boolean}
     */
    function canDropInTree(nodeId, parentId, nodes, children) {
      const node = nodes[nodeId];
      const parent = nodes[parentId];
      if (!node || !parent) return false;
      if (node.fixed) return false;
      // R1 from the target's side: a workspace drag, or a folder carrying one, may only land
      // where the host says a workspace may go.
      const bringsWorkspace = node.kind === "workspace" || node.hasWorkspace === true;
      const accepts = bringsWorkspace ? parent.accepts?.workspace : parent.accepts?.folder;
      if (!accepts) return false;
      // Structurally only: a reference row is not a parent edge, so a shortcut to the target
      // is no cycle and a folder holding one does not carry the target with it.
      return !subtreeIds(nodeId, nodes, children, { followReferences: false }).has(parentId);
    }

    // May a container be parked in quick access? The strip holds places only — a user folder or a
    // workspace, never a fixed view, a reference or root. Asking the host's own question here
    // lets the band refuse a bad drag instead of promising "added to quick access" for a skipped request.
        /**
     * @param {any} node
     * @returns {boolean}
     */
    function isBookmarkableNode(node) {
      return Boolean(node) && !node.fixed && (node.type === "folder" || node.type === "workspace");
    }

    // `effectAllowed` and `dropEffect` must intersect: a source offering only "move" makes the
    // browser cancel a "copy" drop after the target has already lit up — the band highlights
    // and nothing happens. Row dragstarts offer "copyMove"; this keeps the request inside it.
        /**
     * @param {any} dataTransfer
     * @param {"copy" | "move"} preferred
     * @returns {"copy" | "move"}
     */
    function dropEffectFor(dataTransfer, preferred = "copy") {
      const allowed = String(dataTransfer?.effectAllowed ?? "");
      // "" / "uninitialized" / "all" never narrow the request.
      if (!allowed || allowed === "all" || allowed === "uninitialized") return preferred;
      if (allowed === "copy" || allowed === "copyLink" || allowed === "copyMove") return "copy";
      if (allowed === "link" || allowed === "linkMove") return preferred === "copy" ? "copy" : "move";
      return "move";
    }

    // Why a payload may not land on a row, as a sentence — or null when it may. Every row
    // answers a hover, even one that takes nothing, so a greyed target always has a reason
    // beside it; the reasons come from the host's `accepts` and the drag, never the row's type.
        /**
     * @param {string} targetId
     * @param {"node" | "session"} kind
     * @param {{ nodes?: Record<string, any>, children?: Record<string, string[]>, sources?: string[] }} [context]
     * @returns {string | null}
     */
    function dropRefusalFor(targetId, kind, context = {}) {
      const nodes = context.nodes ?? {};
      const children = context.children ?? {};
      const target = nodes[targetId];
      if (!target) return null;
      if (kind === "session") {
        if (target.accepts?.session || target.accepts?.shortcut) return null;
        return target.fixed
          ? T("rows.viewCannotHoldSessionDropWorkspaceUse")
          : T("rows.sessionGoesWorkspaceFolderInsideOne");
      }
      // The payload keeps the row it hangs over: a folder dropped on itself is the cycle case.
      const sources = (context.sources ?? draggedNodeIds()).map(String).filter(Boolean);
      if (sources.length === 0) return null;
      // root is fixed yet *is* a destination: the accepts table, not the fixed flag, decides.
      // pinned/todo take a folder as a shortcut, so a fixed row only dead-ends when it takes nothing.
      if (target.fixed && !target.accepts?.folder && !target.accepts?.workspace) {
        // pinned/todo answer on the reference channel: the folder becomes a shortcut, nothing moves.
        if (target.accepts?.shortcut) return null;
        return targetId === FIXED.trash
          ? T("rows.binHoldsDeletedThingsFolder")
          : T("rows.summaryViewNothingDropped");
      }
      const dragged = sources.map((id) => nodes[id]).filter(Boolean);
      if (dragged.length === 0) return null;
      // A fixed entry is a target, never a payload — but a synthetic drag can still carry one.
      if (dragged.every((node) => node.fixed)) return T("rows.fixedEntryCannotMovedDropThings");
      if (dragged.some((node) => subtreeIds(node.id, nodes, children, { followReferences: false }).has(targetId))) {
        return T("rows.folderCannotDroppedInsideItself");
      }
      const bringsWorkspace = dragged.some((node) => node.kind === "workspace" || node.hasWorkspace === true);
      if (bringsWorkspace && !target.accepts?.workspace) {
        return T("rows.workspaceGoesRootFolderOutsideEveryWorkspace");
      }
      if (!bringsWorkspace && !target.accepts?.folder) return T("rows.rowCannotHoldFolder");
      return null;
    }

    // Ids at or below one node, itself included. This traversal (children, plus what a reference
    // row points at) is the one tree shape the client still walks for itself.
        /**
     * @param {string} start
     * @param {Record<string, any>} nodes
     * @param {Record<string, string[]>} children
     * @param {{ followReferences?: boolean }} [options] a reference row contributes its target
     *   (the list question) or only what moves with the node (the drag question) @returns {Set<string>}
     */
    function subtreeIds(start, nodes, children, options = {}) {
      const followReferences = options.followReferences !== false;
      const ids = new Set();
      const stack = [start];
      while (stack.length > 0) {
        const current = stack.pop();
        if (!current || ids.has(current)) continue;
        ids.add(current);
        // A shortcut row shows what it points at, without the target moving here.
        const ref = nodes[current]?.ref;
        if (followReferences && ref && ref !== current) stack.push(ref);
        if (nodes[current]?.kind === "shortcut") continue;
        for (const child of children[current] ?? []) stack.push(child);
      }
      return ids;
    }

        /**
     * @param {string} raw
     * @returns {string[]}
     */
    function parseDragIds(raw) {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
      } catch {
        return [];
      }
    }

    // Split a drag's ids into the two things the panel can act on: a check-set can hold sessions
    // *and* containers, and each drop target takes the part it accepts. An id prefix cannot tell
    // them apart (`w-…` / `f-…` vs an opaque session id), so the tree and the index answer.
        /**
     * @param {(string | null | undefined)[]} ids
     * @param {{ nodes?: Record<string, any>, sessionsById?: Map<string, any> }} source
     * @returns {{ ids: string[], sessions: string[], nodes: string[] }}
     */
    function splitDragIds(ids, source = {}) {
      const nodes = source.nodes ?? null;
      const sessionsById = source.sessionsById ?? null;
      const sessions = [];
      const containers = [];
      const seen = new Set();
      for (const raw of ids ?? []) {
        const id = String(raw ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (nodes?.[id]) containers.push(id);
        // Without an index the id keeps the meaning its row gave it; with one, an unknown id is
        // dropped rather than sent to a host route that would only refuse it.
        else if (!sessionsById || sessionsById.has?.(id)) sessions.push(id);
      }
      return { ids: [...containers, ...sessions], sessions, nodes: containers };
    }

    // The session ids a drag carries — the whole check-set, not just the pressed row. The
    // DataTransfer is primary; the module payload covers a synthetic event whose data is gone.
        /**
     * @param {any} [event]
     * @returns {string[]}
     */
    function draggedSessionIds(event) {
      const fromData = parseDragIds(event?.dataTransfer?.getData?.(SESSION_DRAG_TYPE) ?? "");
      if (fromData.length > 0) return fromData;
      const carried = dragPayload?.sessions;
      if (Array.isArray(carried) && carried.length > 0) return carried.map(String);
      return dragPayload?.kind === "session" && Array.isArray(dragPayload.ids) ? dragPayload.ids.map(String) : [];
    }

    // The container ids a drag carries, independent of `kind`: a session drag may carry folders.
    /** @returns {string[]} */
    function draggedNodeIds() {
      const payload = dragPayload;
      if (!payload) return [];
      const carried = Array.isArray(payload.nodes) ? payload.nodes.map(String).filter(Boolean) : [];
      if (carried.length > 0) return carried;
      if (payload.kind === "node" && payload.id) return [String(payload.id)];
      return [];
    }

    // Flatten the session list into parent/child rows: a subagent follows its parent, indented,
    // so one delegation does not read as two conversations. Orphans (a parent filtered out or
    // missing) stay at depth 0 so nothing disappears; `collapsed` was already merged by the caller.
    function nestSessions(sessions, collapsed) {
      const byId = new Map(sessions.map((session) => [session.id, session]));
      /** @type {Map<string, object[]>} */
      const kids = new Map();
      const roots = [];
      for (const session of sessions) {
        // Only real subagents nest: a fork is independent and must stay a sibling of its source.
        const parentId = session.isSubagent ? session.parentSession : null;
        if (parentId && parentId !== session.id && byId.has(parentId)) {
          const bucket = kids.get(parentId);
          if (bucket) bucket.push(session);
          else kids.set(parentId, [session]);
        } else {
          roots.push(session);
        }
      }

      const rows = [];
      const walk = (session, depth) => {
        const children = kids.get(session.id) ?? [];
        const folded = children.length > 0 && collapsed.has(session.id);
        rows.push({ session, depth, childCount: children.length, collapsed: folded });
        if (children.length === 0 || folded) return;
        for (const child of children) walk(child, depth + 1);
      };
      for (const session of roots) walk(session, 0);
      return rows;
    }

    // drag needs the pick: a row starts a native drag only while it is part of the pick (clicked or
    // ticked); any other press draws a marquee box. Rows and `marqueeDrag` must ask this same
    // question — a row kept draggable hands the press to the browser and the box never sees it.
    function rowDraggable({ selected, checked }) {
      return Boolean(selected || checked);
    }

    // double-click needs a deadline: the browser takes its verdict from the OS speed, and a slow
    // setting opens a session in DSH by accident. So the count is ours — same `key`
    // ("session:<id>" / "node:<id>"), both presses inside DOUBLE_CLICK_MS — and a hit spends the pair.
    const DOUBLE_CLICK_MS = 400;
    let lastPress = { key: "", at: 0 };
    function countsAsDoublePress(key, now = Date.now()) {
      const hit = Boolean(key) && key === lastPress.key && now - lastPress.at <= DOUBLE_CLICK_MS;
      lastPress = hit ? { key: "", at: 0 } : { key, at: now };
      return hit;
    }

    function SessionRowView({ session, selected, now, onSelect, checked, onCheck, depth = 0, childCount = 0, collapsed = false, onToggleChildren, rename, onBeginRename, onRowContextMenu, onOpenSession, clipboard, dragSet, contentHit }) {
      const status = statusOf(session);
      const isChild = Boolean(session.isSubagent);
      return h(
        "div",
        {
          onContextMenu: onRowContextMenu
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                // Right-clicking an unselected row selects it first, so the menu acts on what
                // the pointer is over; `preserve` keeps a multi-selection standing.
                if (!selected) onSelect(session.id, { preserve: true });
                onRowContextMenu(event, session);
              }
            : undefined,
          className:
            "row" +
            (selected ? " sel" : "") +
            (session.archived ? " arch" : "") +
            (session.pinned ? " pinned-row" : "") +
            // A cut row stays visible but reads as "about to leave" — the only feedback a cut
            // has until the paste happens.
            (clipboard?.mode === "cut" && clipboard.ids?.includes(session.id) ? " cut" : "") +
            (isChild ? " bound-row" : "") +
            (depth > 0 ? " sub-row" : ""),
          "data-id": session.id,
          // --indent moves the name cell; --rail is where the guide line meets the parent's
          // chevron centre (43px at depth 1, 19px + indent below). Only the row knows its depth.
          style: depth > 0
            ? {
                "--indent": `${depth * 16}px`,
                "--rail": `${depth === 1 ? 43 : 19 + depth * 16}px`,
              }
            : undefined,
          // double-click needs a deadline: a second press here inside DOUBLE_CLICK_MS opens the session, like a
          // double click on a file. A trashed row has nothing to open.
          onClick: (event) => {
            if (!session.trashed && countsAsDoublePress("session:" + session.id)) {
              onOpenSession?.(session.id);
              return;
            }
            onSelect(session.id, event);
          },
          // The second press already opened; swallowing it keeps the browser from selecting text.
          onDoubleClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
          },
          // Drags onto a workspace row; the payload is the whole checked set when the dragged
          // row is part of it. A subagent is its own row and drags like any other — the verbs
          // that would edit the parent's run are refused where they are invoked.
          draggable: rowDraggable({ selected, checked }) && session.trashed !== true && !rename,
          onDragStart: (event) => {
            // multi-select drag: the DataTransfer carries only the sessions (what a session target can
            // act on); `dragPayload` keeps both halves for the targets that read it.
            const set = dragSet ?? { ids: [session.id], sessions: [session.id], nodes: [] };
            const ids = set.sessions.length > 0 ? set.sessions : set.ids;
            dragPayload = { kind: "session", id: session.id, ids: set.ids, sessions: set.sessions, nodes: set.nodes };
            event.dataTransfer.setData(SESSION_DRAG_TYPE, JSON.stringify(ids));
            event.dataTransfer.effectAllowed = "copyMove";
          },
        },
        h(
          "div",
          { className: "cell col-check col-check-cell" },
          // One checkbox for every row: a subagent is a session, it can be picked, moved and
          // deleted (a branch glyph here promised the opposite).
          h(
            "span",
            {
              className: "chk" + (checked ? " on" : ""),
              onClick: (event) => {
                event.stopPropagation();
                onCheck(session.id);
              },
            },
            checked ? h(Icon, { name: "check", size: 10 }) : null,
          ),
        ),
        h(
          "div",
          { className: "cell col-name" },
          h(
            "div",
            { className: "namecell" },
            childCount > 0
              ? h("span", {
                  className: "twist",
                  title: collapsed ? T("rows.expandSubagentSessions") : T("rows.collapseSubagentSessions"),
                  onClick: (event) => {
                    event.stopPropagation();
                    onToggleChildren(session.id);
                  },
                }, h(Icon, { name: collapsed ? "chevright" : "chevdown", size: 12 }))
              : null,
            // A session keeps the session glyph: all-sessions lists the same rows the workspaces do.
            h(Icon, { name: isChild ? "external" : "chat", className: "ic" }),
            rename
              ? h(RenameInput, {
                  className: "nm-edit",
                  value: rename.value,
                  onChange: rename.onChange,
                  onCommit: rename.onCommit,
                  onCancel: rename.onCancel,
                })
              // Renaming is a command, never a double click: a double click means "open", and
              // overloading it made the first click select and the second start editing.
              : h("span", { className: "nm", title: session.id }, session.displayTitle ?? session.id),
            // The pencil exists only while the row is selected or hovered, so the list does not
            // sprout a control on every line; a subagent has none — its title is the parent's.
            !rename && onBeginRename && !isChild
              ? h(
                  "span",
                  {
                    className: "nm-editbtn",
                    title: T("common.rename"),
                    onClick: (event) => {
                      event.stopPropagation();
                      onBeginRename(session.id);
                    },
                  },
                  h(Icon, { name: "pencil", size: 11 }),
                )
              : null,
            isChild ? h("span", { className: "subtag", title: T("rows.subagentDepth", [session.delegationDepth ?? 1]) }, T("rows.sub")) : null,
            childCount > 0 && !isChild ? h("span", { className: "subtag", title: T("rows.includesSubagentSessions") }, T("rows.subCount", [childCount])) : null,
            session.isSeeded && !isChild ? h("span", { className: "subtag fork", title: T("rows.forkedAnotherSessionSession") }, T("common.fork")) : null,
            session.pinned ? h("span", { style: { color: "var(--sm-accent)", opacity: 0.85 } }, h(Icon, { name: "pin", size: 12 })) : null,
            session.archived ? h("span", { className: "arcbadge", title: T("common.archived") }, h(Icon, { name: "archive", size: 9 })) : null,
          ),
        ),
        h(
          "div",
          { className: "cell col-tags" },
          (session.tags ?? []).slice(0, 2).map((tag) =>
            h("span", { className: "tag", key: tag, title: tag }, tag),
          ),
          // DSH's content search reports at most one hit per session and no count, so the badge
          // marks a match and its title carries the official excerpt.
          contentHit
            ? h(
                "span",
                { className: "tag hit", title: contentHit.snippet || T("rows.matchedSessionContent") },
                T("rows.matchedSessionContent"),
              )
            : null,
        ),
        h(
          "div",
          { className: "cell col-note" + (session.note ? "" : " dim"), title: session.note || undefined },
          session.note || "",
        ),
        h("div", { className: "cell col-date dim" }, formatWhen(session.activityAt, now)),
        h("div", { className: "cell col-size num dim" }, formatSize(session.sizeBytes)),
        h(
          "div",
          { className: "cell col-status" },
          h(
            "span",
            { className: "st" },
            h("span", { className: "dot " + status.cls }),
            status.text,
          ),
        ),
        h("div", { className: "cell col-fill" }),
      );
    }

    /** Two id lists of the same length, holding the same ids in the same order. */
    function sameIds(a, b) {
      if (a === b) return true;
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) return false;
      return true;
    }

    /** The rename state the row draws: the editor's text, and which name space it belongs to. */
    function sameRename(a, b) {
      if (!a || !b) return !a && !b;
      return a.kind === b.kind && a.id === b.id && a.surface === b.surface && a.value === b.value;
    }

    /** Whether the clipboard marks this row as cut — the only clipboard bit it draws. */
    function rowIsCut(props) {
      return props.clipboard?.mode === "cut" && props.clipboard.ids?.includes(props.session.id) === true;
    }

    // Would this row draw the same thing again? One row is ~29 elements and the panel rerenders
    // on every keystroke, checkbox and menu, so at a few thousand sessions this is the difference
    // between a repaint and a hitch. React's shallow compare fails (each render hands fresh
    // objects), so this compares only what the row reads; callbacks, by presence.
    function sameRowProps(a, b) {
      if (a.session !== b.session) return false;
      if (a.selected !== b.selected || a.checked !== b.checked || a.now !== b.now) return false;
      if (a.depth !== b.depth || a.childCount !== b.childCount || a.collapsed !== b.collapsed) return false;
      if (Boolean(a.onBeginRename) !== Boolean(b.onBeginRename)) return false;
      if (Boolean(a.onRowContextMenu) !== Boolean(b.onRowContextMenu)) return false;
      if (!sameRename(a.rename, b.rename)) return false;
      if (rowIsCut(a) !== rowIsCut(b)) return false;
      if (!sameIds(a.dragSet?.ids, b.dragSet?.ids)) return false;
      if (!sameIds(a.dragSet?.sessions, b.dragSet?.sessions)) return false;
      if (!sameIds(a.dragSet?.nodes, b.dragSet?.nodes)) return false;
      if (Boolean(a.contentHit) !== Boolean(b.contentHit)) return false;
      if (
        a.contentHit &&
        (a.contentHit.id !== b.contentHit.id ||
          a.contentHit.field !== b.contentHit.field ||
          a.contentHit.snippet !== b.contentHit.snippet)
      )
        return false;
      return true;
    }

    /** One session row, skipped when none of its inputs moved. */
    const SessionRow = memo(SessionRowView, sameRowProps);

    // A container row: a workspace, a user folder or a fixed special folder. All three are
    // navigated into, so they share one shape; they differ in what may be done — a workspace is
    // DSH's record, a folder the plugin's node, a special view can be renamed or deleted by nobody.
    function ContainerRow({ node, count, time, selected, checked, onCheck, onOpen, onOpenShortcut, onSelect, rename, onBeginRename, onRename, onNodeContextMenu, dropTarget, onDropShortcut, canAcceptNode, onDropNode, onRefuse, tree, pinned, onTogglePin, sessionOf, dragSet }) {
      // Two payloads may arrive: a session id list (SESSION_DRAG_TYPE) and a container node id
      // (text/plain). `over` is tri-state — null, "ok", "bad" — because a target that silently
      // accepts and then fails at the host is exactly the bug this validation prevents.
      const [over, setOver] = useState(null);
      // dragover fires on every pointer frame, so the sentence is stored once per hover.
      const [refused, setRefused] = useState(null);
      // The row owns its editor as a fallback: a pencil that only asks the panel looks broken
      // whenever the answer does not arrive (stale payload, disagreeing gate). The commit still
      // goes through the panel's renameEntity — one writer, two ways in.
      const [draft, setDraft] = useState(null);
      const editingHere = draft !== null;
      const nameOfNode = node.name ?? node.path ?? node.id;
      // A *mapping* is a pinned/todo member pointing at a folder or workspace, drawn as that
      // container (same glyph, name, tag) because the row stands for it; only the membership is
      // the row's own — double-click goes to the original, the menu can only take the member out.
      const mapped = node.mapped ?? null;
      // A row answers a hover when it can decide about it, even taking nothing: a special folder
      // still greys out and says why instead of staying silent for the whole gesture.
      const accepts =
        !mapped &&
        (typeof dropTarget === "function" ||
          typeof onDropNode === "function" ||
          typeof onDropShortcut === "function" ||
          typeof canAcceptNode === "function");
      // `canAcceptNode` asks whether the container being dragged may land here; list rows are the
      // same targets as tree rows, so they share one validator instead of re-deriving the rules.
      const isWorkspace = node.type === "workspace" && !mapped;
      const isShortcut = node.kind === "shortcut";
      const isFolder = node.type === "folder" && node.kind === "folder" && !mapped;
      // A mapping keeps the target's kind for glyph and tag, but wears the shortcut id for the
      // menu: that is what "remove from pinned" deletes.
      const kind = mapped ? "mapping" : isWorkspace ? "workspace" : isShortcut ? "shortcut" : "folder";
      // A shortcut shows its target's name; a real row shows its own.
      const label = nodeLabel(node, tree, sessionOf);
      // A folder is addressed by its node id, a workspace by DSH's workspaceId: `w-<uuid>` is
      // only this panel's alias for that record.
      const actionId = isWorkspace ? node.workspaceId ?? node.id : node.id;
      // Fixed containers are not the user's to rename or delete, the default workspace included:
      // the host always renders that label as the default workspace, so an edit would be a silent no-op.
      const editable = mapped ? false : isWorkspace ? true : isFolder;
      // The glyph follows what the row *is*; the shortcut tag below marks the reference. Editing
      // opens here and the commit is handed to the panel, so a rename has exactly one writer.
      const beginHere = () => {
        setDraft(nameOfNode);
        if (typeof onBeginRename === "function") onBeginRename(actionId);
      };
      // Closing the local editor must close the panel's too, or a late `rename` reopens the input.
      const closePanelEditor = () => {
        if (rename && typeof rename.onCancel === "function") rename.onCancel();
      };
      const cancelHere = () => {
        setDraft(null);
        closePanelEditor();
      };
      const commitHere = () => {
        const next = String(draft ?? "").trim();
        setDraft(null);
        closePanelEditor();
        if (!next || next === nameOfNode) return;
        if (typeof onRename === "function") onRename(kind, actionId, next);
      };
      const icon = iconOfNode(node, tree);
      // The tag names what the row stands for: a mapping reads workspace/folder, never shortcut —
      // that word is for rows the user placed themselves.
      const tag = node.type === "workspace"
        ? T("common.workspace")
        : node.kind === "folder"
          ? T("common.folder")
          : node.kind === "shortcut"
            ? T("common.shortcut")
            : T("common.specialFolder");
      // A workspace, a user folder and a shortcut drag (what moves is the reference); a
      // a special folder is a view and cannot. Same gate as a session row: only a picked row drags.
      const draggable = (editable || isShortcut) && rowDraggable({ selected, checked });
      return h(
        "div",
        {
          className:
            "row frow " +
            (node.type === "workspace"
              ? "wsrow"
              : node.kind === "folder"
                ? "folderrow"
                : node.kind === "shortcut"
                  ? "scrow"
                  : "specialrow") +
            (mapped ? " mapped-row" : "") +
            (time ? " has-date" : "") +
            (selected ? " sel" : "") +
            (pinned ? " pinned-row" : ""),
          "data-id": node.id,
          "data-drop": accepts && over ? (over === "bad" ? "bad" : "1") : undefined,
          // double-click needs a deadline: only a second press inside DOUBLE_CLICK_MS enters the container, and a
          // pinned/todo member enters the *original*, not a page about a pointer.
          onClick: (event) => {
            if (!countsAsDoublePress("node:" + node.id)) {
              onSelect(node.id, event);
              return;
            }
            // A shortcut opens what it points at; navigating to its own id goes nowhere.
            if (!mapped && node.kind === "shortcut") {
              if (typeof onOpenShortcut === "function") onOpenShortcut(node);
              else onOpen(node.id);
              return;
            }
            onOpen(mapped ? mapped.openId : node.id);
          },
          onDoubleClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
          },
          // Dropping sessions on a workspace moves them into it; Ctrl/Cmd asks for a copy. Only a
          // workspace accepts sessions, so a folder greys out here rather than at the host.
          draggable,
          onDragStart: draggable
            ? (event) => {
                // multi-select drag: dragging one ticked container takes every ticked container with it;
                // both halves stay in the payload so a mixed check-set still moves the folders.
                const set = dragSet ?? { ids: [node.id], sessions: [], nodes: [node.id] };
                dragPayload = { kind: "node", id: node.id, ids: set.ids, sessions: set.sessions, nodes: set.nodes };
                event.dataTransfer.setData("text/plain", node.id);
                // The same payload also feeds the quick-access caption, which copies.
                event.dataTransfer.effectAllowed = "copyMove";
              }
            : undefined,
          onDragEnd: () => {
            dragPayload = null;
            setOver(null);
            setRefused(null);
          },
          onDragOver: accepts
            ? (event) => {
                const types = Array.from(event.dataTransfer?.types ?? []);
                const sessionDrag = types.includes(SESSION_DRAG_TYPE);
                const nodeDrag = !sessionDrag && types.includes("text/plain");
                if (!sessionDrag && !nodeDrag) return;
                // Sessions: a workspace (membership transfer or fork copy), a folder inside one (a placement) or
                // pinned/todo (a shortcut). Containers: the tree's rules, so an illegal one greys
                // out here too. `dropTarget` is the row's own "this accepts sessions".
                const legal = sessionDrag
                  ? typeof dropTarget === "function" || typeof onDropShortcut === "function"
                  : canAcceptNode?.() === true || typeof onDropShortcut === "function";
                if (!legal) {
                  event.dataTransfer.dropEffect = "none";
                  if (over !== "bad") setOver("bad");
                  // Grey is a verdict, not an explanation: name the refusing rule, once per hover.
                  const reason = dropRefusalFor(node.id, sessionDrag ? "session" : "node", {
                    nodes: tree?.nodes ?? {},
                    children: tree?.children ?? {},
                  });
                  if (reason && reason !== refused) {
                    setRefused(reason);
                    onRefuse?.(reason);
                  }
                  return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = sessionDrag && (event.ctrlKey || event.metaKey) ? "copy" : "move";
                if (over !== "ok") setOver("ok");
              }
            : undefined,
          onDragLeave: accepts
            ? () => {
                setOver(null);
                setRefused(null);
              }
            : undefined,
          onDrop: accepts
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                setOver(null);
                const types = Array.from(event.dataTransfer?.types ?? []);
                const sessionDrag = types.includes(SESSION_DRAG_TYPE);
                const sources = draggedNodeIds().filter((id) => id !== node.id);
                if (sessionDrag) {
                  const ids = draggedSessionIds(event);
                  if (ids.length === 0) return;
                  // A workspace can transfer the sessions' membership through the public registry; a folder inside one
                  // receives them as a placement; pinned/todo receive
                  // references. One gesture, three meanings — chosen by the target's answers.
                  if (isWorkspace && typeof dropTarget === "function") dropTarget(ids, event.ctrlKey || event.metaKey);
                  else if (typeof onDropShortcut === "function") onDropShortcut(ids);
                  else if (typeof dropTarget === "function") dropTarget(ids, false);
                  return;
                }
                if (sources.length > 0 && onDropNode) onDropNode(node.id, sources);
              }
            : undefined,
          // A shortcut gets a menu too — jump to the original — but no checkbox: a reference is not a
          // batch-deletable thing, it is a second sighting of one.
          onContextMenu:
            onNodeContextMenu && (editable || isShortcut || Boolean(mapped))
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!selected) onSelect(node.id, { preserve: true });
                  onNodeContextMenu(event, { kind, id: actionId, nodeId: node.id, node, surface: "list" });
                }
              : undefined,
        },
        // A checkbox like every other row: a container is deleted or moved as a group, a
        // reference is taken out in bulk. A special folder gets none — no command could act on it.
        editable || isShortcut || Boolean(mapped)
          ? h(
              "div",
              { className: "cell col-check col-check-cell" },
              h(
                "span",
                {
                  className: "chk" + (checked ? " on" : ""),
                  title: T("rows.select"),
                  onClick: (event) => {
                    event.stopPropagation();
                    onCheck(node.id);
                  },
                },
                checked ? h(Icon, { name: "check", size: 10 }) : null,
              ),
            )
          : h("div", { className: "cell col-check col-check-cell" }),
        h(
          "div",
          { className: "cell col-name" },
          h(
            "div",
            { className: "namecell" },
            h("span", { className: "fl-ic" }, h(Icon, { name: icon, className: "ic " + (node.type === "workspace" ? "wsic" : node.kind === "folder" ? "folderic" : "specialic") })),
            // The editor shows when either owner says so — the panel through `rename`, or this
            // row through its own draft, which wins because the click just created it.
            editingHere || rename
              ? h(RenameInput, {
                  className: "nm-edit",
                  value: editingHere ? draft : rename.value,
                  onChange: editingHere ? setDraft : rename.onChange,
                  onCommit: editingHere ? commitHere : rename.onCommit,
                  onCancel: editingHere ? cancelHere : rename.onCancel,
                })
              : h("span", { className: "nm", title: node.path || node.id }, label),
            !rename && !editingHere && editable && (onBeginRename || onRename)
              ? h(
                  "span",
                  {
                    className: "nm-editbtn",
                    title: T("common.rename"),
                    onClick: (event) => {
                      event.stopPropagation();
                      beginHere();
                    },
                  },
                  h(Icon, { name: "pencil", size: 11 }),
                )
              : null,
            h(
              "span",
              {
                className: "wstag" + (isWorkspace ? "" : isFolder ? " ftag" : " stag"),
                // The tag doubles as the lifecycle rule for a reference.
                title: isShortcut ? T("rows.shortcutDeletingRemovesMarkNodeStays") : undefined,
              },
              tag,
            ),
          ),
        ),
        h("div", { className: "cell col-tags dim" }),
        h("div", { className: "cell col-note dim" }),
        h("div", { className: "cell col-date dim" }, time || (count ? T("rows.sessions", [formatCount(count)]) : "")),
        h("div", { className: "cell col-size num dim" }),
        h("div", { className: "cell col-status" }),
        h("div", { className: "cell col-fill" }),
      );
    }
