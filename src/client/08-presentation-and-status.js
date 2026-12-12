    // ── Fixed-node presentation ────────────────────────────────────────────
    // The host names its fixed nodes for the API; the chrome labels them the way the prototype does, because
    // these entries are the app's own navigation, not data.
    const FIXED_META = {
      [FIXED.root]: { get label() { return T("根目录"); }, icon: "folder", tone: "default" },
      [FIXED.all]: { get label() { return T("所有会话"); }, icon: "details", tone: "default" },
      [FIXED.ungrouped]: { get label() { return T("未分组"); }, icon: "chat", tone: "default" },
      [FIXED.trash]: { get label() { return T("回收站"); }, icon: "trash", tone: "default" },
      [FIXED.todos]: { get label() { return T("待办"); }, icon: "todo", tone: "default" },
      [FIXED.favorites]: { get label() { return T("收藏"); }, icon: "star", tone: "default" },
    };

    /** Icon per node `kind`, mirroring the prototype's tree glyphs. `session` is not a node kind, but a
     * session shortcut has no target row to copy a glyph from, so it names its own. */
    const KIND_ICON = {
      root: "folder",
      all: "details",
      "default-workspace": "home",
      workspace: "monitor",
      ungrouped: "chat",
      favorites: "star",
      todos: "todo",
      trash: "trash",
      shortcut: "shortcut",
      session: "chat",
    };

    /** The label of a node, resolved for shortcuts: a shortcut shows its target's current name, and a
     * session target is no tree node — `sessionOf` closes that gap, else `shortcut.broken`.
     * @param {any} node
     * @param {{ nodes?: Record<string, any> } } [tree]
     * @param {(id: string) => any} [sessionOf]
     * @returns {string} */
    function nodeLabel(node, tree, sessionOf) {
      if (!node) return "";
      if (node.id === FIXED.root) return T("根目录");
      if (node.id === FIXED.all) return T("所有会话");
      if (node.kind === "shortcut") {
        if (node.name) return node.name;
        const target = shortcutTarget(node, tree);
        if (target) return nodeLabel(target, tree, sessionOf);
        const session =
          node.shortcutKind === "session" && typeof sessionOf === "function" ? sessionOf(node.targetId) : null;
        return session ? session.displayTitle ?? session.id : T("失效的快捷方式");
      }
      // A fixed entry's name arrives from the host in one language (it is an identifier there, not a title
      // anyone typed), so the label comes from the table above rather than from the wire.
      const fixed = FIXED_META[node.id];
      if (node.fixed && fixed) return fixed.label;
      // The default workspace's label is synthetic too: the registry calls it "default-workspace", while the row
      // reads `workspace.default`. A renamed workspace carries the user's own name — hence the flag, not the string.
      if (node.default === true) return T("默认工作区");
      return node.name ?? node.path ?? node.id;
    }

    /** Resolve a shortcut's target node, or null when the target is gone: `ref` is the resolved target node
     * id the host ships with the row — the client never assembles a workspace id itself.
     * @param {any} node a shortcut node
     * @param {{ nodes?: Record<string, any> } } [tree]
     * @returns {any | null} */
    function shortcutTarget(node, tree) {
      if (!node || node.kind !== "shortcut") return null;
      return node.ref ? (tree?.nodes ?? null)?.[node.ref] ?? null : null;
    }

    /** Node id → icon name, so the tree and breadcrumbs agree. A shortcut wears the glyph of its *target*
     * (an arrow made the row read as a third kind of thing; the shortcut tag marks it as a pointer).
     * @param {any} node
     * @param {{ nodes?: Record<string, any> } } [tree] */
    function iconOfNode(node, tree) {
      if (!node) return "folder";
      if (node.kind === "shortcut") {
        const target = shortcutTarget(node, tree);
        if (target) return iconOfNode(target, tree);
        if (node.shortcutKind === "session") return KIND_ICON.session;
        return "shortcut";
      }
      return KIND_ICON[node.kind] ?? (node.type === "workspace" ? "monitor" : "folder");
    }

    /** Which workspace a new session started *here* belongs to, out of three id spaces (tree node id, the
     * window's native one, nothing): only `homeWorkspaceId` (tree-rules.js) answers it, else `scope`.
     * @param {string | null | undefined} asked
     * @param {string | null | undefined} scope
     * @param {{ nodes?: Record<string, any> } } [tree]
     * @returns {string | null} */
    function workspaceForDraft(asked, scope, tree) {
      const nodes = tree?.nodes ?? {};
      const value = typeof asked === "string" && asked ? asked : null;
      if (value) {
        const node = nodes[value] ?? null;
        if (node) return node.homeWorkspaceId ?? null;
        // A native id from the window: `w-<uuid>` names the node that carries it, and a node's id is its
        // own home workspace.
        if (nodes[`w-${value}`]?.workspaceId === value) return value;
      }
      const standing = typeof scope === "string" && scope ? nodes[scope] ?? null : null;
      return standing?.homeWorkspaceId ?? null;
    }

    /** Whether a new session can be honoured from `nodeId`: DSH files every session under a workspace, so only
     * a node with a `homeWorkspaceId` qualifies; `newSession` refuses it too, keyboard and window having no menu.
     * @param {string | null | undefined} nodeId
     * @param {{ nodes?: Record<string, any> } | null | undefined} [tree]
     * @returns {boolean} */
    function canStartDraft(nodeId, tree) {
      const value = typeof nodeId === "string" && nodeId ? nodeId : null;
      if (!value) return false;
      const node = tree?.nodes?.[value] ?? null;
      return Boolean(node && node.homeWorkspaceId);
    }

    /** The folder a draft belongs in, or null when DSH's own answer is right: only a folder needs the extra
     * step, and a native workspace id names no folder — hence the reader's own `scope` as fallback.
     * @param {string | null | undefined} asked
     * @param {string | null | undefined} scope
     * @param {{ nodes?: Record<string, any> } | null | undefined} [tree]
     * @param {string | null} workspaceId
     * @returns {string | null} */
    function draftFolderOf(asked, scope, tree, workspaceId) {
      const nodes = tree?.nodes ?? {};
      const direct = typeof asked === "string" && asked ? nodes[asked] ?? null : null;
      const standing = typeof scope === "string" && scope ? nodes[scope] ?? null : null;
      const node = direct ?? standing;
      if (!node || node.kind !== "folder" || node.fixed === true) return null;
      // A folder outside every workspace cannot receive the draft: the host refuses the placement.
      if (!workspaceId || node.homeWorkspaceId !== workspaceId) return null;
      return node.id;
    }

    /** Tell the host to file the draft into `parent`: `startSession` only takes a workspace and decides the
     * session id, so the intent is armed first and the host waits — the panel closes when the draft opens.
     * Best effort: a failed request must never stop the draft.
     * @param {string} parent folder node id
     * @returns {Promise<unknown>} */
    function armDraftPlacement(parent) {
      return fetch(`${API}/sessions/placement/pending`, {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ parent }),
      }).catch(() => null);
    }

    const COLUMNS = {
      name: { get label() { return T("名称"); }, cls: "col-name" },
      tags: { get label() { return T("标签"); }, cls: "col-tags" },
      note: { get label() { return T("备注"); }, cls: "col-note" },
      updated: { get label() { return T("上次对话"); }, cls: "col-date" },
      size: { get label() { return T("大小"); }, cls: "col-size" },
      status: { get label() { return T("状态"); }, cls: "col-status" },
    };
    const COL_ORDER = ["name", "tags", "note", "updated", "size", "status"];

    /** CSS size for the panel, mirroring `modalSizeOf` in src/domain/settings.js: the client cannot import a
     * host module, so the test suite keeps them in step; numbers here let the native Modal frame be exact.
     * @param {{ sizing?: string, size?: string, percent?: string } | null} modal
     * @returns {{ width: string, height: string }} */
    function frameSizeOf(modal) {
      if (modal?.sizing === "percent") {
        const share = MODAL_SHARE[modal?.percent] ?? MODAL_SHARE.p70;
        return { width: `${share}vw`, height: `${share}vh` };
      }
      const [width, height] = MODAL_FIXED[modal?.size] ?? MODAL_FIXED.md;
      return { width: `min(${width}px, 94vw)`, height: `min(${height}px, 90vh)` };
    }

    // ── Session status ─────────────────────────────────────────────────────
    // The ladder is DSH's own (`sessionStatuses()`, ui-workspace rows/Rows.tsx:344): a pending interaction
    // outranks live activity, which outranks a completion reminder; idle is what is left. No state DSH does
    // not report is invented — "interrupted" would be a guess (a crashed turn looks clean from outside) and
    // "error" (`formatVersion !== 4`) is DSH's migration. The bin is this plugin's own, so it stays.

    /** DSH's pending-interaction kinds and the copy it draws for each. Getters, not plain strings, for the
     * reason `FIXED_META` uses them: a string would freeze at the language the module loaded in. */
    const PENDING_LABEL = {
      get approval() { return T("等待审批"); },
      get "plan-review"() { return T("计划待审"); },
      get question() { return T("等待回答"); },
    };

    /** The kind of one pending interaction, as DSH's tree names it.
     * @param {unknown} interaction
     * @returns {"approval" | "plan-review" | "question" | null} */
    function pendingKindOf(interaction) {
      const kind = typeof interaction === "string" ? interaction : interaction?.kind;
      return typeof kind === "string" && Object.prototype.hasOwnProperty.call(PENDING_LABEL, kind) ? kind : null;
    }

    /** Fold DSH's client status snapshot into the rows the list draws: `sessionStatus` (ui-session/src/client/index.ts:299-305)
     * makes the panel agree with DSH's sidebar; subagents come from the rows, and no service means an empty
     * map, so every row falls back to the plugin's own `running`.
     * @param {object[]} sessions
     * @param {Map<string, { running?: boolean, pendingInteraction?: unknown, completionUnread?: boolean }> | null} statuses
     * @returns {object[]} */
    function withDshStatus(sessions, statuses) {
      if (!sessions.length) return sessions;
      const isRunning = (session) => statuses?.get(session.id)?.running ?? session.running === true;
      /** @type {Map<string, number>} */
      const runningChildren = new Map();
      for (const session of sessions) {
        if (!session.isSubagent || !session.parentSession) continue;
        if (!isRunning(session)) continue;
        runningChildren.set(session.parentSession, (runningChildren.get(session.parentSession) ?? 0) + 1);
      }
      let changed = false;
      const out = sessions.map((session) => {
        const entry = statuses?.get(session.id) ?? null;
        const pending = pendingKindOf(entry?.pendingInteraction);
        const dsh = {
          pending,
          running: entry ? entry.running === true : undefined,
          completed: entry?.completionUnread === true,
          subagents: runningChildren.get(session.id) ?? 0,
        };
        if (!dsh.pending && dsh.running === undefined && !dsh.completed && dsh.subagents === 0) return session;
        changed = true;
        return { ...session, dsh };
      });
      return changed ? out : sessions;
    }

    /** DSH's live session status, as a React subscription. The service is optional: a build without
     * `uiSession` (or a panel opened before it activates) reports `null` — "no opinion" to `withDshStatus`.
     * @returns {Map<string, object> | null} */
    function useDshSessionStatus() {
      const source = () => {
        try {
          return serviceProperty("uiSession", "sessionStatus");
        } catch {
          return null;
        }
      };
      // Nothing re-renders when the service appears, so a panel mounted before it activates would never
      // learn about it: `ctx.inject` runs now if it is already there, and again when it shows up.
      const [, bump] = useState(0);
      useEffect(() => {
        if (source() || !hostCtx || typeof hostCtx.inject !== "function") return undefined;
        let off = null;
        try {
          off = hostCtx.inject(["uiSession"], () => bump((tick) => tick + 1));
        } catch {
          off = null;
        }
        return typeof off === "function" ? off : undefined;
      }, []);
      const subscribe = useCallback((onChange) => {
        const observable = source();
        if (!observable || typeof observable.subscribe !== "function") return () => {};
        try {
          const off = observable.subscribe(onChange);
          return typeof off === "function" ? off : () => {};
        } catch {
          return () => {};
        }
      }, []);
      const read = useCallback(() => {
        const observable = source();
        if (!observable || typeof observable.getSnapshot !== "function") return null;
        try {
          return observable.getSnapshot() ?? null;
        } catch {
          return null;
        }
      }, []);
      const local = useSyncExternalStore(subscribe, read, read);
      // A document without the service (the detached window runs against a shim) has no status of its own,
      // so the peer's rows are all it has; the version is what re-renders when they arrive.
      const version = useSyncExternalStore(subscribePeerStatus, readPeerStatus, readPeerStatus);
      // The result is rebuilt, never handed back as the live map: everything downstream memoises on its
      // identity, so returning `peerStatus` itself made every announcement die in a `useMemo` that saw the
      // same reference — the rows kept last reload's badges and the screen was a beat behind its data.
      const merged = useMemo(() => {
        if (peerStatus.size === 0) return local;
        if (!local) return new Map(peerStatus);
        // Local wins per id: this document sees the live service, the peer's rows are its last publication.
        const out = new Map(peerStatus);
        local.forEach((entry, id) => out.set(id, entry));
        return out;
      }, [local, version]);
      // Hand this document's rows to the peer so both draw the same badges. Only a document with the service
      // publishes: the other has nothing to add and republishing what it received would echo forever
      // (`publishStatusSnapshot` also drops a repaint that changed nothing, and crosses processes).
      useEffect(() => {
        if (!local) return;
        publishStatusSnapshot(statusRowsOf(local));
      }, [local]);
      // A held question expires on the clock, not on a message: a turn that stops quietly would otherwise
      // keep "waiting for answer" on screen. Wait as long as the longest one still running, then drop it.
      const [, expireLinger] = useState(0);
      useEffect(() => {
        const now = Date.now();
        let soonest = Infinity;
        for (const held of pendingLinger.values()) {
          if (held.until > now && held.until < soonest) soonest = held.until;
        }
        if (!Number.isFinite(soonest)) return undefined;
        const timer = setTimeout(
          () => expireLinger((tick) => tick + 1),
          Math.max(8, soonest - now) + 8,
        );
        return () => clearTimeout(timer);
      }, [version, expireLinger]);
      return merged;
    }

    /** The status badge for one row.
     * @param {any} session
     * @returns {{ cls: string, text: string }} */
    function statusOf(session) {
      const id = session.id;
      // A trashed session cannot be running — its process stopped before the payload moved, and idle would
      // imply it is ready to open.
      if (session.trashed) return { cls: "", text: T("已删除") };
      const dsh = session.dsh ?? null;
      const pending = dsh?.pending ? PENDING_LABEL[dsh.pending] : null;
      if (pending) return { cls: "warn", text: pending };
      // A question answered a moment ago keeps its badge while the turn catches up on reporting that it
      // stopped (see PENDING_LINGER_MS) — but only while the row has gone quiet: a row the page still calls
      // live is not owed an old badge, and holding it over that draws "waiting for answer" on a working session.
      const held = pendingLinger.get(id);
      const peerRow = peerStatus.get(id);
      if (held && held.until > Date.now()) {
        const label = PENDING_LABEL[held.kind];
        if (peerRow?.running !== true && label) return { cls: "warn", text: label };
      }
      // Live next: DSH's in-memory answer wins; the plugin's own `running` (the host's
      // `agents.get(id)?.status === 'running'`) is the fallback without the UI service.
      const pageRunning = dsh?.running;
      if (pageRunning ?? session.running === true) return { cls: "run", text: T("进行中") };
      const subagents = dsh?.subagents ?? 0;
      if (subagents > 0) return { cls: "run", text: T("{n} 个子智能体运行中", { n: subagents }) };
      if (dsh?.completed) return { cls: "done", text: T("已完成") };
      return { cls: "", text: T("空闲") };
    }

    /** The three sortable fields, in the order the menu lists them. Tags and notes are free text with no
     * natural order, and the status badge reads as a filter, not a sort key — offering it gave dead headers. */
    const SORT_FIELDS = Object.freeze([
      { key: "name", get label() { return T("名称"); } },
      { key: "updated", get label() { return T("会话日期"); } },
      { key: "size", get label() { return T("大小"); } },
    ]);

    /** Default direction per field: names read A→Z, dates and sizes newest/biggest first. */
    const SORT_DEFAULT_DIR = Object.freeze({ name: "asc", updated: "desc", size: "desc" });

    function sortValue(session, key) {
      if (key === "name") return session.displayTitle ?? "";
      if (key === "updated") return session.activityAt ?? 0;
      if (key === "size") return session.sizeBytes ?? 0;
      return 0;
    }

    function compareBy(key, dir) {
      return (a, b) => {
        const left = sortValue(a, key);
        const right = sortValue(b, key);
        let result;
        if (typeof left === "string" || typeof right === "string") {
          result = String(left).localeCompare(String(right), "zh-CN");
        } else {
          result = left - right;
        }
        // A stable tiebreak keeps equal rows from swapping on every re-render.
        if (result === 0) result = String(a.id).localeCompare(String(b.id));
        return result * dir;
      };
    }
