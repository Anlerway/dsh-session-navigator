    // ── Detail pane ────────────────────────────────────────────────────────
    // Column vs card: docked, the pane's width rides on --detail-width (the .rsz-detail handle writes it);
    // floating, it is a card the user can move and resize, so the geometry is inline and the column basis does not
    // apply.
    const paneStyle = { flexBasis: "var(--detail-width)", width: "var(--detail-width)" };

    /** The note box. The text is edited locally and committed on blur, but it follows the host's value whenever
     * that changes: with `defaultValue` the box kept what had been typed even after the host reported a different
     * note (an undo, another window), so it showed text that was no longer the note and blurring wrote it back. */
    function NoteField({ sessionId, note, onSetNote }) {
      const [draft, setDraft] = useState(note ?? "");
      useEffect(() => {
        setDraft(note ?? "");
      }, [note]);
      return h("textarea", {
        className: "note",
        value: draft,
        placeholder: T("detail.noteSessionSees"),
        onChange: (event) => setDraft(event.target.value),
        onBlur: () => {
          const value = draft.trim();
          if (value !== (note ?? "")) onSetNote(sessionId, value);
        },
      });
    }

    /** Detail pane. Everything that names something is renamed from here: the title row's inline editor, which also
     * renames a selected workspace or folder; tags are picked from the shared library so the vocabulary stays
     * small; and a fork and a subagent (both carry parentSession, only one is a child) get separate relation rows. */
    function DetailPane({
      session,
      node,
      tree,
      sessionOf,
      now,
      onClose,
      onHint,
      parent,
      children = EMPTY_LIST,
      forks = EMPTY_LIST,
      forkSource,
      onOpen,
      onEnterNode,
      onOpenSession,
      tagLibrary,
      onAddTag,
      onRemoveTag,
      onNewTag,
      onDropTag,
      onSetNote,
      onToggleFlag,
      onArchive,
      onFork,
      onRename,
      onRestore,
      onDelete,
      onExport,
      onReveal,
      onCopyPath,
      onCopyNodePath,
      onRevealDir,
      onApplied,
      floating = false,
      cardStyle = null,
      onToggleMode,
      onDragStart,
      onResizeStart,
    }) {
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState("");
      const [tagOpen, setTagOpen] = useState(false);
      const [newTag, setNewTag] = useState("");
      // Which generated tags the user ticked for "merge selected". `null` means "all of them" — the default, and
      // what a fresh record should offer; an explicit list survives re-renders so a poll from the queue does not
      // reset a half-made selection.
      const [pickedTags, setPickedTags] = useState(/** @type {string[]|null} */ (null));
      // Escape closes the editor and the blur that follows must not commit the
      // abandoned text; a ref survives the re-render that the keydown causes.
      const cancelled = useRef(false);

      // Switching rows must not carry a half-typed name or an open picker over.
      const targetId = session?.id ?? node?.id ?? null;
      useEffect(() => {
        setEditing(false);
        setDraft("");
        setTagOpen(false);
        setNewTag("");
        setPickedTags(null);
      }, [targetId]);

      // AI fields: the record lives on the summaries store, shared with the footer and the settings page, so a run
      // started from the context menu shows up here while it is still generating. Read above the empty-state return
      // below: a hook that only ran once something was selected made the hook count differ between renders.
      const aiSummary = useSummaries();

      // A container is a workspace or a folder, told apart by `node.type` alone. Reading anything else (an icon, a
      // fixed flag) made a workspace show up as a folder.
      const nodeKind = !node ? null : node.type === "workspace" ? "workspace" : "folder";
      const kind = session ? "session" : nodeKind;
      const label = session ? session.displayTitle ?? session.id : nodeLabel(node, tree, sessionOf) || "";
      // Fixed views (root, bin, the built-in containers) are not ours to rename, so they get no editor at all rather
      // than a failing round trip. A workspace renames like any other node; a shortcut shows its target's name.
      const canRename = session
        ? true
        : Boolean(node && !node.fixed && node.kind !== "shortcut");
      const library = Array.isArray(tagLibrary) ? tagLibrary : [];
      const tags = session?.tags ?? [];

      const beginRename = () => {
        setDraft(label);
        cancelled.current = false;
        setEditing(true);
      };

      const commitRename = () => {
        if (cancelled.current) {
          cancelled.current = false;
          setEditing(false);
          return;
        }
        const value = draft.trim();
        setEditing(false);
        setDraft("");
        if (!value || value === label) return;
        // A workspace node is addressed by its native id, not by the tree id.
        const id = kind === "workspace" ? node?.workspaceId : session?.id ?? node?.id;
        if (!id) return;
        onRename(kind, id, value);
      };

      const submitNewTag = () => {
        const value = newTag.trim();
        if (!value || !session) return;
        onNewTag(session.id, value);
        setNewTag("");
      };

      // Column or card: one set of classes and one style for both shapes, so the empty state and the filled pane
      // never disagree about which one they are.
      const rootClass = "pane-detail" + (floating ? " det-float" : "");
      const rootStyle = floating ? cardStyle ?? {} : paneStyle;
      const grip = floating
        ? h("div", { className: "det-grip", title: T("detail.dragResizeCard"), onMouseDown: (event) => onResizeStart?.(event) })
        : null;

      if (!session && !node) {
        return h(
          "aside",
          {
            className: rootClass,
            style: rootStyle,
            onMouseDown: floating ? (event) => onDragStart?.(event) : undefined,
          },
          h(Empty, { icon: "details", title: T("detail.selectItemSeeDetails"), hint: T("detail.selectSeveralActBulk") }),
          grip,
        );
      }

      const status = session ? statusOf(session) : null;
      const stats = session?.stats ?? {};
      const tokens = session?.tokenUsage ?? {};
      const pressure = session?.contextPressure ?? {};

      // Whether this very session is the one being written right now.
      const summaryEntry = session ? aiSummary.sessions?.[session.id] ?? null : null;
      const summaryWriting = Boolean(session) && aiSummary.state?.current?.id === session.id;
      const summaryModel = summaryEntry?.model?.model || "";
      const summaryTokens =
        (summaryEntry?.tokens?.inputTokens ?? 0) + (summaryEntry?.tokens?.outputTokens ?? 0);
      // "Merge selected" defaults to every generated tag: a click on merge does the obvious thing, and unticking is
      // how the user says "not that one".
      const aiTags = summaryEntry?.tags ?? EMPTY_LIST;
      const aiPicked = pickedTags === null ? aiTags : aiTags.filter((tag) => pickedTags.includes(tag));
      const toggleTag = (tag) => {
        setPickedTags((current) => {
          const base = current === null ? aiTags : current;
          return base.includes(tag) ? base.filter((item) => item !== tag) : [...base, tag];
        });
      };

      const kv = (key, value) =>
        h("div", { className: "kv", key }, h("span", { className: "k" }, key), h("span", { className: "v" }, value));

      const head = h(
        "div",
        {
          className: "det-head",
          // In card mode the header is the handle: the card has no titlebar of
          // its own, and a free-floating card the user cannot move is just a
          // column with a shadow. Buttons and fields keep their own clicks.
          onMouseDown: floating
            ? (event) => {
                if (event.target.closest("button,input,textarea,a")) return;
                onDragStart?.(event);
              }
            : undefined,
        },
        h(
          "div",
          { className: "det-ic" },
          // A session is not a tree node, so asking the node table answered
          // "folder" for every session selected in the pane — the one glyph the
          // row above never shows for a conversation. Sessions wear the same
          // glyph here that they wear in the list.
          h(Icon, { name: session ? (session.isSubagent ? "external" : "chat") : iconOfNode(node, tree), size: 18 }),
        ),
        h(
          "div",
          { style: { minWidth: 0, flex: 1 } },
          editing && canRename
            ? h("input", {
                className: "det-rename",
                value: draft,
                autoFocus: true,
                spellCheck: false,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Enter") commitRename();
                  else if (event.key === "Escape") {
                    cancelled.current = true;
                    setEditing(false);
                    setDraft("");
                  }
                },
                onBlur: commitRename,
              })
            : h(
                "div",
                { className: "det-title-row" },
                h("div", { className: "det-title", title: label }, label),
                canRename
                  ? h(
                      "button",
                      { type: "button", className: "det-title-edit", title: T("common.rename"), onClick: beginRename },
                      h(Icon, { name: "pencil", size: 11 }),
                    )
                  : null,
              ),
          h(
            "div",
            { className: "det-sub" },
            session
              ? (session.trashed ? T("detail.trashDeleted") : (session.workspaceTitle ?? T("common.ungrouped")) + " · " + (session.agentPreset ?? T("detail.defaultPreset")))
              : kind === "workspace"
                ? node?.path ?? ""
                : node?.id === FIXED.root
                  ? T("detail.allSessions")
                  : T("detail.folder"),
          ),
          forkSource
            ? h(
                "div",
                { className: "det-fork" },
                h(Icon, { name: "copy", size: 10 }),
                h("span", null, T("detail.forkedFrom")),
                h(
                  "span",
                  { className: "det-link", onClick: () => onOpen(forkSource.id) },
                  forkSource.displayTitle ?? forkSource.id,
                ),
              )
            : null,
        ),
        h("button", {
          type: "button",
          className: "dclose dmode",
          title: floating ? T("detail.dockBackSide") : T("detail.floatCard"),
          onClick: onToggleMode,
        }, h(Icon, { name: floating ? "dock" : "float", size: 13 })),
        h("button", { className: "dclose", title: T("common.close"), onClick: onClose }, h(Icon, { name: "x", size: 13 })),
      );

      // A node can be in scope with no session selected (the root, a workspace),
      // so every session-only branch is built conditionally. Building it first
      // and hiding it later would dereference a null session during render and
      // take the whole slot down with it.
      const sessionBody = !session ? null : h(
        "div",
        { className: "det-body" },
        kv(T("common.size"), formatSize(session.sizeBytes) || "—"),
        kv(T("common.lastActivity"), formatWhen(session.activityAt, now) || "—"),
        kv(T("common.created"), formatWhen(session.createdAt, now) || "—"),
        kv(T("common.status"), status.text),
        kv(T("detail.turns"), formatCount(stats.turns ?? 0)),
        // The path is the session's working directory and the row itself is the shortest way there: the same reveal
        // the row menu offers, on the text the user is already reading.
        kv(
          T("detail.path"),
          session.cwd
            ? h(
                "span",
                {
                  className: "det-link",
                  title: T("detail.openWorkingDirectoryFileManager"),
                  onClick: () => onRevealDir?.(session.id),
                },
                session.cwd,
              )
            : "—",
        ),
        // Only a real subagent has a parent conversation; a fork is a sibling.
        session.isSubagent && session.parentSession
          ? h(
              "div",
              { className: "kv" },
              h("span", { className: "k" }, T("detail.subagent")),
              h(
                "span",
                { className: "v" },
                h(
                  "span",
                  { className: "detail-parent", onClick: () => onOpen(parent?.id ?? session.parentSession) },
                  h(Icon, { name: "external", size: 11 }),
                  h("span", { className: "nm" }, parent?.displayTitle ?? session.parentSession),
                ),
                h("span", { className: "subtag" }, T("detail.depth") + (session.delegationDepth ?? 1)),
              ),
            )
          : null,
        children.length > 0
          ? h(
              "div",
              { className: "kv" },
              h("span", { className: "k" }, T("detail.childSessions")),
              h("span", { className: "v" }, formatCount(children.length) + T("detail.sessions")),
            )
          : null,
        forks.length > 0
          ? h(
              "div",
              { className: "kv" },
              h("span", { className: "k" }, T("detail.forkedOut")),
              h(
                "span",
                { className: "v" },
                forks.map((fork, index) =>
                  h(
                    React.Fragment,
                    { key: fork.id },
                    index > 0 ? h("span", { className: "det-sep" }, T("common.item")) : null,
                    h(
                      "span",
                      { className: "det-link", onClick: () => onOpen(fork.id) },
                      fork.displayTitle ?? fork.id,
                    ),
                  ),
                ),
              ),
            )
          : null,
        kv(T("detail.sessionId"), session.id),
      );

      const nodeBody = h(
        "div",
        { className: "det-body" },
        kv(
          T("detail.type"),
          kind === "workspace"
            ? node?.kind === "default-workspace"
              ? T("detail.workspaceDefault")
              : T("common.workspace")
            : node?.kind === "root"
              ? T("common.root")
              : node?.kind === "ungrouped"
                ? T("detail.view")
                : node?.kind === "todos" || node?.kind === "favorites"
                  ? T("detail.view")
                  : node?.kind === "trash"
                    ? T("common.trash")
                    : T("common.folder"),
        ),
        kind === "workspace" ? kv(T("detail.path"), node?.path ?? "—") : null,
        kv(T("detail.number"), node?.id ?? "—"),
      );

      const tagSection = session
        ? h(
            "div",
            { className: "det-sec" },
            h("h4", null, T("common.tags")),
            h(
              "div",
              { className: "det-body", style: { padding: 0 } },
              h(
                "div",
                { className: "taglist" },
                tags.map((tag) =>
                  h(
                    "span",
                    { className: "tagchip", key: tag },
                    tag,
                    h(
                      "span",
                      { className: "x", title: T("detail.removeTag"), onClick: () => onRemoveTag(session.id, tag) },
                      h(Icon, { name: "x", size: 9 }),
                    ),
                  ),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "tagadd" + (tagOpen ? " on" : ""),
                    onClick: () => setTagOpen((previous) => !previous),
                  },
                  h(Icon, { name: tagOpen ? "x" : "plus", size: 11 }),
                  tagOpen ? T("detail.collapse") : T("detail.addTag"),
                ),
              ),
              tagOpen
                ? h(
                    "div",
                    { className: "tagpanel" },
                    library.length === 0
                      ? h("div", { className: "tagempty" }, T("detail.tagLibraryEmptyTypeOneBelowKept"))
                      : null,
                    library.map((entry) =>
                      h(
                        "button",
                        {
                          type: "button",
                          key: entry.tag,
                          className: "tagopt" + (tags.includes(entry.tag) ? " on" : ""),
                          title: entry.preset ? T("detail.alreadyLibrary") : T("detail.usedSessionClickingAddLibrary"),
                          onClick: () =>
                            tags.includes(entry.tag)
                              ? onRemoveTag(session.id, entry.tag)
                              : onAddTag(session.id, entry.tag),
                        },
                        tags.includes(entry.tag) ? h(Icon, { name: "check", size: 10 }) : null,
                        entry.tag,
                        h("span", { className: "tagcount" }, formatCount(entry.count ?? 0)),
                        entry.preset
                          ? h(
                              "span",
                              {
                                className: "taglib-del",
                                title: T("detail.removeLibraryTaggedSessionsKeep"),
                                onClick: (event) => {
                                  event.stopPropagation();
                                  onDropTag(entry.tag);
                                },
                              },
                              h(Icon, { name: "x", size: 8 }),
                            )
                          : null,
                      ),
                    ),
                    h(
                      "div",
                      { className: "tagnewrow" },
                      h("input", {
                        className: "tagnew",
                        value: newTag,
                        placeholder: T("detail.createTagAddLibrary"),
                        spellCheck: false,
                        onChange: (event) => setNewTag(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === "Enter") submitNewTag();
                        },
                      }),
                      h(
                        "button",
                        {
                          type: "button",
                          className: "tagnew-go",
                          title: T("detail.addLibraryTagSession"),
                          onClick: submitNewTag,
                        },
                        h(Icon, { name: "plus", size: 10 }),
                      ),
                    ),
                  )
                : null,
            ),
          )
        : null;

      const sessionActions = !session ? null : h(
        "div",
        { className: "det-actions" },
        // Open hands the session to DSH's own navigation: the plugin is a browser over the real store, never a second
        // chat surface.
        h(Btn, { className: "act primary", icon: "external", disabled: session.trashed, onClick: () => onOpenSession?.(session.id) }, T("common.open")),
        // Copy file path puts the session's own log path on the clipboard, replacing reveal-in-file-manager: an OS
        // window can only open where the host is, while a path pastes into an editor, a terminal or a dialog on
        // another machine. The host resolves it — a trashed session's log lives under a name only the index knows.
        h(Btn, {
          className: "act",
          icon: "copy",
          title: T("detail.copySessionLogFilePath"),
          onClick: () => onCopyPath?.(session.id),
        }, T("common.copyFilePath")),
        h(Btn, {
          className: "act",
          icon: "copy",
          onClick: () => {
            if (typeof navigator !== "undefined" && navigator.clipboard) navigator.clipboard.writeText(session.id).catch(() => {});
            onHint(T("common.sessionIdCopied"));
          },
        }, T("detail.copyId")),
        h(Btn, { className: "act" + (session.favorite ? " on" : ""), icon: "star", onClick: () => onToggleFlag("favorite") }, session.favorite ? T("common.removeFavorites") : T("common.favorites")),
        h(Btn, { className: "act" + (session.todo ? " on" : ""), icon: "todo", onClick: () => onToggleFlag("todo") }, session.todo ? T("common.removeToDo") : T("common.toDo")),
        // Export reads the session's own log on the host and streams back a file: the panel never reconstructs the
        // conversation itself.
        session.trashed
          ? null
          : h(Btn, { className: "act", icon: "download", onClick: () => onExport?.(session.id, "md") }, T("detail.exportMarkdown")),
        session.trashed
          ? null
          : h(Btn, { className: "act", icon: "download", onClick: () => onExport?.(session.id, "jsonl") }, T("detail.exportJsonl")),
        // A trashed session has left DSH's own store, so the native operations no longer apply; only restore and
        // delete-forever make sense.
        session.trashed ? null : h(Btn, { className: "act", icon: "branch", onClick: onFork }, T("common.fork")),
        session.trashed
          ? h(Btn, { className: "act", icon: "restore", onClick: () => onRestore?.(session.id) }, T("common.restore"))
          : h(Btn, { className: "act" + (session.archived ? " on" : ""), icon: "archive", onClick: onArchive }, session.archived ? T("common.unarchive") : T("common.archive")),
        // The row is named here rather than left to the handler: the button knows
        // which session it is describing, and a verb that re-derives its target
        // from the selection can hit a different row than the one on screen.
        h(Btn, { className: "act danger", icon: "trash", onClick: () => onDelete?.(session.id) }, session.trashed ? T("common.deletePermanently") : T("common.delete")),
      );

      const nodeActions = h(
        "div",
        { className: "det-actions" },
        // A node has nothing for DSH to open; "open" means go into it, the only meaningful reading for a folder or
        // a workspace.
        h(Btn, { className: "act primary", icon: "external", onClick: () => onEnterNode?.(node?.id) }, T("common.open")),
        h(Btn, {
          className: "act",
          icon: "copy",
          onClick: () => {
            if (typeof navigator !== "undefined" && navigator.clipboard) navigator.clipboard.writeText(node?.id ?? "").catch(() => {});
            onHint(T("detail.numberCopied"));
          },
        }, T("detail.copyNumber")),
        // Copy directory address: the workspace's directory on the clipboard so it pastes anywhere, the same reason
        // the session panel copies instead of opening. The label says directory, not folder — a workspace is a
        // registered directory and the pane must never call it a folder (render-smoke asserts it).
        node?.type === "workspace"
          ? h(Btn, {
              className: "act",
              icon: "copy",
              title: T("detail.copyWorkspaceFolderPath"),
              onClick: () => onCopyNodePath?.(node.workspaceId ?? node.id),
            }, T("detail.copyFolderPath"))
          : null,
        // Reveal in file manager: DSH verifies the path and opens the OS file manager.
        node?.type === "workspace"
          ? h(Btn, {
              className: "act",
              icon: "locate",
              onClick: () => onReveal?.({ kind: "workspace", id: node.workspaceId ?? node.id }),
            }, T("detail.goFile"))
          : null,
      );

      // The card scrolls its body, not itself: a grip anchored to a scrolling
      // box rides the content off the bottom-right corner. So the children
      // become one list and the card gets a scroller between head and grip —
      // in column mode the same list is spread back out, unchanged.
      const body = [
        session ? sessionBody : nodeBody,
        tagSection,
        session
          ? h(
              React.Fragment,
              null,
              h(
                "div",
                { className: "det-sec" },
                h("h4", null, T("common.note")),
                h(
                  "div",
                  { className: "det-body", style: { padding: 0 } },
                  h(NoteField, {
                    key: session.id,
                    sessionId: session.id,
                    note: session.note,
                    onSetNote,
                  }),
                ),
              ),
              // Fields sit right under the note because both answer "what happened in this session" in words: the
              // note is what I wrote, this is what a model read back off the log. Nothing here applies on its own —
              // "use this title" is DSH's own rename event, so it stays a click.
              h(
                "div",
                { className: "det-sec" },
                h("h4", null, T("detail.aiFields")),
                h(
                  "div",
                  { className: "det-body", style: { padding: 0 } },
                  summaryEntry
                    ? h(
                        React.Fragment,
                        null,
                        h(
                          "div",
                          { className: "ai-field" },
                          h("div", { className: "ai-field-h" }, T("detail.title")),
                          summaryEntry.title
                            ? h("div", { className: "ai-field-v" }, summaryEntry.title)
                            : h("div", { className: "ai-sum-empty" }, T("detail.generatedYet")),
                          summaryEntry.title
                            ? summaryEntry.applied?.title
                              ? h("span", { className: "ai-field-tag" }, T("detail.usedTitle"))
                              : h(
                                  Btn,
                                  {
                                    className: "act",
                                    icon: "check",
                                    onClick: () => applySummary(session.id, "title", T("detail.nameApplied"), onHint, { onApplied }),
                                  },
                                  T("detail.useTitle"),
                                )
                            : null,
                        ),
                        h(
                          "div",
                          { className: "ai-field" },
                          h("div", { className: "ai-field-h" }, T("detail.description")),
                          summaryEntry.description
                            ? h("div", { className: "ai-sum" }, summaryEntry.description)
                            : h("div", { className: "ai-sum-empty" }, T("detail.generatedYet")),
                          summaryEntry.description
                            ? summaryEntry.applied?.description
                              ? h("span", { className: "ai-field-tag" }, T("detail.mergedIntoNote"))
                              : h(
                                  Btn,
                                  {
                                    className: "act",
                                    icon: "pencil",
                                    onClick: () => applySummary(session.id, "description", T("detail.appendedNote"), onHint, { onApplied }),
                                  },
                                  T("detail.addNote"),
                                )
                            : null,
                        ),
                        h(
                          "div",
                          { className: "ai-field" },
                          h("div", { className: "ai-field-h" }, T("common.tags")),
                          aiTags.length > 0
                            ? h(
                                "div",
                                { className: "ai-tags" },
                                aiTags.map((tag) => h(
                                  "span",
                                  {
                                    key: tag,
                                    className: aiPicked.includes(tag) ? "ai-tag on" : "ai-tag",
                                    role: "button",
                                    tabIndex: 0,
                                    title: aiPicked.includes(tag) ? T("detail.doNotMergeTag") : T("detail.mergeTag"),
                                    onClick: () => toggleTag(tag),
                                    onKeyDown: (event) => {
                                      if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        toggleTag(tag);
                                      }
                                    },
                                  },
                                  tag,
                                )),
                              )
                            : h("div", { className: "ai-sum-empty" }, T("detail.generatedYet")),
                          aiTags.length > 0
                            ? h(
                                Btn,
                                {
                                  className: "act",
                                  icon: "tag",
                                  disabled: aiPicked.length === 0,
                                  onClick: () => applySummary(session.id, "tags", T("detail.tagsAdded"), onHint, { tags: aiPicked, onApplied }),
                                },
                                T("detail.addSelected", [aiPicked.length]),
                              )
                            : null,
                          summaryEntry.applied?.tags ? h("span", { className: "ai-field-tag" }, T("detail.addedTags")) : null,
                        ),
                        h(
                          "div",
                          { className: "ai-sum-meta" },
                          T("detail.written", [summaryModel || T("detail.model"), formatWhen(summaryEntry.at, now)]),
                        ),
                        // What this one cost, in the same compact form as the token usage above: the running total
                        // lives in settings, but a number next to the text is what makes the total believable.
                        summaryTokens > 0
                          ? h("div", { className: "ai-sum-meta" }, T("detail.oneCostTokens", [
                              formatCompact(summaryTokens),
                              formatCompact(summaryEntry.tokens?.inputTokens ?? 0),
                              formatCompact(summaryEntry.tokens?.outputTokens ?? 0),
                            ]))
                          : null,
                        // Generated before the last turn: worth saying, because a
                        // title that no longer describes the work is the one way
                        // these fields can be wrong without looking wrong.
                        summaryEntry.sourceAt && session.activityAt && summaryEntry.sourceAt < session.activityAt
                          ? h("div", { className: "ai-sum-meta" }, T("detail.sessionChangedAfterGenerated"))
                          : null,
                      )
                    : h(
                        "div",
                        { className: "ai-sum-empty" },
                        summaryWriting ? T("detail.generating") : T("detail.generatedYet"),
                      ),
                  h(
                    "div",
                    { className: "ai-sum-act" },
                    h(
                      Btn,
                      {
                        className: "act",
                        icon: "spark",
                        disabled: summaryWriting,
                        onClick: () =>
                          startSummary(
                            [{ id: session.id, title: session.displayTitle ?? session.id }],
                            onHint,
                          ),
                      },
                      summaryWriting ? T("detail.generating") : summaryEntry ? T("common.regenerate") : T("detail.writeTitleTagsAi"),
                    ),
                    summaryEntry && !summaryWriting
                      ? h(
                          Btn,
                          {
                            className: "act",
                            icon: "trash",
                            onClick: () => {
                              summaryStore.forget(session.id).catch((failure) => {
                                onHint?.(T("common.work", [String(failure?.message ?? failure)]));
                              });
                            },
                          },
                          T("common.delete"),
                        )
                      : null,
                  ),
                ),
              ),
              h(
                "div",
                { className: "det-sec" },
                h("h4", null, T("detail.runStats")),
                h(
                  "div",
                  { className: "det-body", style: { padding: 0 } },
                  kv(T("detail.steps"), formatCount(stats.steps ?? 0)),
                  kv(T("detail.modelTime"), formatDuration(stats.llmMs)),
                  kv(T("detail.firstToken"), formatDuration(stats.ttftMs)),
                  kv(T("detail.toolTime"), formatDuration(stats.toolMs)),
                ),
              ),
              h(
                "div",
                { className: "det-sec" },
                h("h4", null, T("detail.tokenUsage")),
                h(
                  "div",
                  { className: "det-body", style: { padding: 0 } },
                  kv(T("common.input"), formatCompact(tokens.uncachedInputTokens)),
                  kv(T("detail.output"), formatCompact(tokens.outputTokens)),
                  kv(T("detail.cacheRead"), formatCompact(tokens.cacheReadTokens)),
                  kv(T("detail.cacheWrite"), formatCompact(tokens.cacheWriteTokens)),
                ),
              ),
              h(
                "div",
                { className: "det-sec" },
                h("h4", null, T("detail.context")),
                h(
                  "div",
                  { className: "det-body", style: { padding: 0 } },
                  kv(T("detail.pressure"), formatCompact(pressure.pressureTokens)),
                  kv(T("detail.surface"), formatCompact(pressure.surfaceTokens)),
                  kv(T("detail.window"), formatCompact(pressure.contextWindow)),
                ),
              ),
              sessionActions,
            )
          : nodeActions,
      ];
      return h(
        "aside",
        { className: rootClass, style: rootStyle },
        head,
        floating ? h("div", { className: "det-scroll" }, ...body) : body,
        grip,
      );
    }

    /** The filter that filters nothing. Three places need it — reset, clear, and the status bar's "click to clear" —
     * and every one must hand React a *new* object, so this is a shape to copy, never a value to share. */
    /** Search scope: what the box reads and where. Metadata fields are always searched; session content is a fourth,
     * off by default, since answering it reads the logs, and a box that starts an index build on a stray keystroke is
     * a box people stop typing into. `place` narrows instead: every location by default, or the current folder. */
    const DEFAULT_SEARCH_SCOPES = { place: "all", name: true, tags: true, note: true, content: false };

    /** A persisted search scope, every field defaulted and coerced to boolean. */
    function normalizeSearchScopes(raw) {
      const source = raw && typeof raw === "object" ? raw : {};
      return {
        place: source.place === "here" ? "here" : "all",
        name: source.name !== false,
        tags: source.tags !== false,
        note: source.note !== false,
        content: source.content === true,
      };
    }

    /** Stable empty hit map, so clearing content hits does not allocate a new one. */
    const EMPTY_HITS = Object.freeze({});

    /** Project one official content hit onto the panel's id-keyed map without discarding its evidence. */
    function panelContentHitOf(hit) {
      const id = hit?.sessionId;
      if (typeof id !== "string" || id === "") return null;
      const raw = hit.match && typeof hit.match === "object" ? hit.match : {};
      const match = {
        field: typeof raw.field === "string" ? raw.field : "",
        snippet: typeof raw.snippet === "string" ? raw.snippet : "",
        highlights: Array.isArray(raw.highlights)
          ? raw.highlights.map((range) => ({ start: range?.start, end: range?.end }))
          : [],
        ...(Number.isSafeInteger(raw.seq) ? { seq: raw.seq } : {}),
        ...(typeof raw.time === "number" ? { time: raw.time } : {}),
      };
      return { id, sessionId: id, snippet: match.snippet, field: match.field, match };
    }

    /** Does `session` match `needle` under the chosen scope? The name field carries both titles, the workspace, the
     * cwd and the id; content is untestable here — the panel holds no session text, so the host index answers it.
     * @param {object} session
     * @param {string} needle lowercased, non-empty
     * @param {{ name: boolean, tags: boolean, note: boolean, content: boolean }} scopes
     * @param {Record<string, { id: string, snippet: string }> | null | undefined} contentHits
     * @returns {boolean} */
    function sessionMatchesQuery(session, needle, scopes, contentHits) {
      if (!needle) return true;
      // No scopes means the defaults: the box searched name / tags / note before a scope existed, and it still does.
      const scope = scopes ?? DEFAULT_SEARCH_SCOPES;
      const hit = (value) => typeof value === "string" && value.toLowerCase().includes(needle);
      if (scope.name) {
        if (
          hit(session.displayTitle) ||
          hit(session.title) ||
          hit(session.cwd) ||
          hit(session.id) ||
          hit(session.workspaceTitle)
        ) {
          return true;
        }
      }
      if (scope.tags && (session.tags ?? []).some(hit)) return true;
      if (scope.note && hit(session.note)) return true;
      if (scope.content && contentHits && contentHits[session.id]) return true;
      return false;
    }

    const EMPTY_FILTER = { scope: "scope", favorite: "all", archived: "all", todo: "all", tags: [] };

    /** Filter dialog. A filter is a *view*: it narrows what the current scope lists and never moves, hides or
     * rewrites a session, which is why one click clears it and the bin ignores it — a bin you cannot see into is a
     * bin you cannot empty. Reset empties the form and still needs apply; clear drops what is in effect and closes. */
    function FilterDialog({ open, value, library, active, onApply, onClear, onClose }) {
      const [draft, setDraft] = useState(value);
      useEffect(() => {
        if (open) setDraft(value);
      }, [open, value]);
      // Escape closes the dialog, like every other modal in DSH. Registered only
      // while it is open, so it cannot swallow the panel's own Escape handling.
      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
      }, [open, onClose]);

      if (!open) return null;
      const tags = (library ?? []).map((entry) => entry.tag).filter(Boolean);
      const toggleTag = (tag) =>
        setDraft((previous) => ({
          ...previous,
          tags: previous.tags.includes(tag)
            ? previous.tags.filter((entry) => entry !== tag)
            : [...previous.tags, tag],
        }));

      return h(
        SeModal,
        {
          title: T("common.filter"),
          icon: "tag",
          onClose,
          footer: [
            h(
              "button",
              {
                key: "reset",
                type: "button",
                className: "act",
                title: T("detail.resetChoicesBelowDefaultsStillNeedsApply"),
                onClick: () => setDraft({ ...EMPTY_FILTER }),
              },
              T("detail.reset"),
            ),
            h("span", { key: "sp", className: "spacer" }),
            active
              ? h(
                  "button",
                  { key: "clear", type: "button", className: "act", title: T("detail.clearFilterRestoreFullList"), onClick: onClear },
                  T("detail.clearFilter"),
                )
              : null,
            h("button", { key: "apply", type: "button", className: "act primary", onClick: () => onApply(draft) }, T("detail.applyFilter")),
          ],
        },
        [
          selectRow(T("detail.scope"), draft.scope, [["scope", T("common.currentFolder")], ["all", T("detail.allSessions")]], (next) => setDraft((previous) => ({ ...previous, scope: next }))),
          selectRow(T("common.favorites"), draft.favorite, [["all", T("detail.all")], ["yes", T("detail.favorited")], ["no", T("detail.notFavorited")]], (next) => setDraft((previous) => ({ ...previous, favorite: next }))),
          selectRow(T("common.archive"), draft.archived, [["all", T("detail.all")], ["yes", T("common.archived")], ["no", T("detail.archived")]], (next) => setDraft((previous) => ({ ...previous, archived: next }))),
          selectRow(T("common.toDo"), draft.todo, [["all", T("detail.all")], ["yes", T("detail.inToDo")], ["no", T("detail.notInToDo")]], (next) => setDraft((previous) => ({ ...previous, todo: next }))),
          h(
            "div",
            { className: "frow", style: { alignItems: "flex-start" } },
            h("label", { className: "flb" }, T("common.tags"), h("span", { className: "fsub" }, T("detail.multiSelect"))),
            tags.length === 0
              ? h("div", { className: "se-set-note" }, T("detail.tagLibraryEmpty"))
              : h(
                  "div",
                  { className: "ftags" },
                  tags.map((tag) =>
                    h(
                      "button",
                      {
                        type: "button",
                        key: tag,
                        className: "tagopt" + (draft.tags.includes(tag) ? " on" : ""),
                        onClick: () => toggleTag(tag),
                      },
                      draft.tags.includes(tag) ? h(Icon, { name: "check", size: 10 }) : null,
                      tag,
                    ),
                  ),
                ),
          ),
        ],
      );
    }

    /** Search scope dialog. The box lives in a 40px navbar beside the address bar, so the four fields it can read
     * sit behind one funnel button rather than four chips competing with the breadcrumbs. Nothing takes effect
     * before apply, as with the filter dialog, and "at least one field" is enforced rather than explained away. */
    function SearchScopeDialog({ open, value, onApply, onClose }) {
      const [draft, setDraft] = useState(value);
      useEffect(() => {
        if (open) setDraft(value);
      }, [open, value]);
      // Escape closes the dialog, like every other modal in DSH. Registered only
      // while it is open, so it cannot swallow the panel's own Escape handling.
      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
      }, [open, onClose]);

      if (!open) return null;
      const rows = [
        ["name", T("common.sessionName"), T("detail.titleWorkspacePath")],
        ["tags", T("common.tags"), T("detail.tagsSession")],
        ["note", T("common.note"), T("detail.ownNote")],
        ["content", T("common.sessionContent"), T("detail.sessionContentOfficialIndexHint")],
      ];
      const toggle = (key) => setDraft((previous) => ({ ...previous, [key]: !previous[key] }));
      const anyOn = rows.some(([key]) => draft[key] === true);

      return h(
        SeModal,
        {
          title: T("common.search"),
          icon: "filter",
          onClose,
          footer: [
            h(
              "button",
              {
                key: "reset",
                type: "button",
                className: "act",
                title: T("detail.restoreDefaultRangeStillNeedsApply"),
                onClick: () => setDraft({ ...DEFAULT_SEARCH_SCOPES }),
              },
              T("detail.reset"),
            ),
            h("span", { key: "sp", className: "spacer" }),
            h("button", { key: "cancel", type: "button", className: "act", onClick: onClose }, T("common.cancel")),
            h(
              "button",
              { key: "apply", type: "button", className: "act primary", disabled: !anyOn, onClick: () => onApply(draft) },
              T("detail.apply"),
            ),
          ],
        },
        [
          selectRow(
            T("detail.search"),
            draft.place ?? "all",
            [
              ["all", T("detail.allLocations")],
              ["here", T("common.currentFolder")],
            ],
            (next) => setDraft((previous) => ({ ...previous, place: next })),
          ),
          h(
            "div",
            { className: "frow", style: { alignItems: "flex-start" } },
            h("label", { className: "flb" }, T("detail.fields"), h("span", { className: "fsub" }, T("detail.multiSelect"))),
            h(
              "div",
              { className: "ftags" },
              rows.map(([key, label, hint]) =>
                h(
                  "button",
                  {
                    type: "button",
                    key,
                    className: "tagopt" + (draft[key] ? " on" : ""),
                    title: hint,
                    role: "checkbox",
                    "aria-checked": draft[key] === true,
                    onClick: () => toggle(key),
                  },
                  draft[key] ? h(Icon, { name: "check", size: 10 }) : null,
                  label,
                ),
              ),
            ),
          ),
          h(
            "div",
            { className: "fsub" },
            anyOn
              ? T("detail.sessionContentOfficialIndexStatus")
              : T("detail.pickLeastOneFieldSearchCannotMatch"),
          ),
        ],
      );
    }

    /** One tri-state filter row, as a segmented button group. It was a `<select>`, and a native dropdown inside a
     * modal floating over the app reads as a second, unrelated window whose options are invisible until opened;
     * three short labels fit inline and a segmented control shows the current choice at a glance. */
    function selectRow(label, value, options, onChange) {
      return h(
        "div",
        { className: "frow" },
        h("label", { className: "flb" }, label),
        h(
          "div",
          { className: "fseg", role: "radiogroup", "aria-label": label },
          options.map(([optionValue, text]) =>
            h(
              "button",
              {
                key: optionValue,
                type: "button",
                role: "radio",
                "aria-checked": value === optionValue,
                className: value === optionValue ? "on" : "",
                onClick: () => onChange(optionValue),
              },
              text,
            ),
          ),
        ),
      );
    }

    /** A small command menu anchored to a button. The prototype has a full context-menu component; the panel needs
     * one menu (the "more" one), so this is the smallest thing that behaves: it opens next to the button, closes on
     * outside click, Escape or after running an item, and never leaves a listener behind. */
    function CommandMenu({ anchor, items, onClose }) {
      const ref = useRef(null);
      useEffect(() => {
        if (!anchor) return undefined;
        const onDown = (event) => {
          // A press on the trigger belongs to the trigger (it toggles the menu);
          // closing here as well would close and immediately re-open it.
          if (anchor.element && anchor.element.contains?.(event.target)) return;
          if (ref.current && !ref.current.contains(event.target)) onClose();
        };
        const onKey = (event) => {
          if (event.key === "Escape") onClose();
        };
        window.addEventListener("mousedown", onDown);
        window.addEventListener("keydown", onKey);
        return () => {
          window.removeEventListener("mousedown", onDown);
          window.removeEventListener("keydown", onKey);
        };
      }, [anchor, onClose]);
      if (!anchor) return null;
      // `top` wins when the caller is anchoring to a pointer (a context menu);
      // otherwise the menu hangs below the button that opened it.
      const top = Number.isFinite(anchor.top) ? anchor.top : (anchor.bottom ?? 0) + 4;
      const left = Math.max(6, Math.min(anchor.left ?? 0, (window.innerWidth || 1280) - 216));
      // The "send to" flyout opens to the right (left:100%), so a menu pinned against the right edge would push it
      // off-screen; the menu flips its flyouts to the left instead (data-flip, matched in the stylesheet).
      const flip = left + 200 + 190 > (window.innerWidth || 1280) - 8;
      const style = {
        left,
        top: Math.max(6, Math.min(top, (window.innerHeight || 800) - 40 - items.length * 31)),
      };
      // Rendered where it is mounted (inside the shell), not portaled: the popover needs the shell's --sm-* token
      // scope to pick up the theme, and `position: fixed` already lifts it out of the shell's own layout. An item may
      // carry `sub`, an array of items of the same shape, rendered as a hover flyout (.mi.has-sub); the parent row is
      // a label, not a command — it has no run() and its click deliberately does nothing, so hover is the only way in.
      const renderMenuItem = (item, key) => {
        if (item.sep) return h("div", { key, className: "misep" });
        const hasSub = Array.isArray(item.sub) && item.sub.length > 0;
        return h(
          "div",
          {
            key,
            className:
              "mi" +
              (item.danger ? " danger" : "") +
              (item.disabled ? " disabled" : "") +
              (hasSub ? " has-sub" : ""),
            "aria-disabled": item.disabled === true,
            "aria-haspopup": hasSub ? "true" : undefined,
            onClick: () => {
              // A parent only opens its flyout by hover: it must not run and
              // must not dismiss the menu it belongs to.
              if (hasSub) return;
              // A disabled item states why it cannot run instead of
              // closing on a no-op the user cannot explain.
              if (item.disabled) {
                if (typeof item.onDisabled === "function") {
                  onClose();
                  item.onDisabled();
                }
                return;
              }
              onClose();
              item.run();
            },
          },
          item.icon ? h("span", { className: "ic" }, h(Icon, { name: item.icon, size: 13 })) : null,
          h("span", null, item.label),
          hasSub
            ? h("span", { className: "k" }, h(Icon, { name: "chevright", size: 11, className: "ic" }))
            : item.key
              ? h("span", { className: "k" }, item.key)
              : null,
          hasSub
            ? h(
                "div",
                { className: "submenu" },
                item.sub.map((child, index) => renderMenuItem(child, key + "-" + index)),
              )
            : null,
        );
      };
      return h(
        "div",
        { className: "ctxmenu open", style, ref, "data-flip": flip ? "1" : undefined },
        items.map((item, index) => renderMenuItem(item, "mi-" + index)),
      );
    }
