    // ── Panel dictionary ───────────────────────────────────────────────────
    // Every label T() draws — the panel and the detached window — in each language under assets/i18n/*.json. The
    // key is a shared semantic English id (area.name), so every table lists the same keys and its values are that
    // language's words; {0}, {1} … stand in for what the call site interpolates. A function, not a const, so it
    // can sit below its callers and still be built on first use.
    let panelEnCache = null;

    /** English — what a language without a table of its own falls back to. */
    function panelDict() {
      if (!panelEnCache) panelEnCache = panelTable("en") ?? {};
      return panelEnCache;
    }

    /** One language's panel table, or null when it ships none. The tables are data (assets/i18n/<code>.json,
     * inlined by the build) and Chinese has one too, so its copy lives in zh.json; no table → null, and the caller
     * falls back to English.
     * @param {string} lang one of LANGS
     * @returns {Record<string, string> | null} */
    function panelTable(lang) {
      const entry = DICTS[lang];
      return entry && entry.panel ? entry.panel : null;
    }

    // ── DSH's own session surfaces ─────────────────────────────────────────
    // Archive / favorite / todo / reveal in explorer / delete, offered where the user already looks at a session:
    // the conversation header (all five) and the sidebar row's own "…" menu (the last two). None of this duplicates
    // the panel: each button calls the host route that owns the write, so DSH's sidebar, the panel and the detached
    // window cannot drift apart over one session's flags; the panel is only *handed* the session the user asked to
    // see. These surfaces mount outside the panel, so they have no /bootstrap snapshot: one row's state is one
    // GET /session-state/:id, re-read after every write — a refused toggle shows as the state it really is.

    /** The session the panel should land on, queued because opening the panel mounts it a tick later: the store
     * flips first, the panel's callback exists only after its first render. */
    let pendingReveal = null;

    /** An "open" or "new session" the window asked for while this page had no panel: detached mode leaves the panel
     * unmounted and the panel is where the only readable refusal lives, so it is queued for the panel it brings up.
     * @type {{ kind: "open-session", sessionId: string } | { kind: "new-session", workspaceId?: string } | null} */
    let pendingBridgeRequest = null;

    /** Ask whichever surface is listening to reveal one session. The reveal kind is on the bus already (it is how
     * the detached window's rows ask for one), so this is only a publish; no listener simply means nobody was
     * listening, and the caller opens a window or the panel next. */
    async function publishReveal(sessionId) {
      try {
        await apiSend("POST", "/bridge/commands", { kind: "reveal", payload: { sessionId } }, { ifMatch: false });
      } catch {
        /* no bus (older host): the panel below is still a place to land */
      }
    }

    /** Show one session in the explorer — from DSH's header strip or row menu. The default open mode decides which
     * surface comes up, the same way it does for the sidebar entry: a panel already on screen is revealed in
     * place, otherwise detached gets the window and the panel only opens when the window cannot. */
    async function revealInExplorer(sessionId) {
      if (typeof sessionId !== "string" || !sessionId) return;
      if (panelStore.getSnapshot() && typeof bridgeActions.reveal === "function") {
        bridgeActions.reveal(sessionId);
        return;
      }
      if ((await refreshOpenMode()) === "detached" && !windowHost()) {
        // The window is its own document, so it has to be *told* which session once it exists: publish first (a
        // window already on screen acts at once) and the ring buffer carries the command to one still starting.
        await publishReveal(sessionId);
        try {
          await apiSend("POST", "/detached/open", { lang: uiLang() }, { ifMatch: false });
          panelStore.set(false);
          return;
        } catch {
          /* no Electron component: the panel is the other place to land */
        }
      }
      pendingReveal = sessionId;
      panelStore.set(true);
    }

    /** An "open" asked for by the detached window, on a page with no panel: detached mode never mounts the panel
     * here, so instead of `bridgeActions` the handler calls `uiWorkspace.openSession` directly, and raises the panel
     * only where the panel is what can explain a refusal. */
    function openSessionFromBridge(sessionId) {
      const uiWorkspace = serviceOf("uiWorkspace");
      if (!uiWorkspace || typeof uiWorkspace.openSession !== "function") {
        pendingBridgeRequest = { kind: "open-session", sessionId };
        panelStore.set(true);
        return;
      }
      try {
        uiWorkspace.openSession(sessionId);
      } catch (error) {
        pendingBridgeRequest = { kind: "open-session", sessionId };
        panelStore.set(true);
        console.warn?.("session-navigator: open-session failed", error);
      }
    }

    /** New session asked for by the detached window, on a page that has no panel. */
    function newSessionFromBridge(workspaceId) {
      const uiWorkspace = serviceOf("uiWorkspace");
      if (!uiWorkspace || typeof uiWorkspace.startSession !== "function") {
        pendingBridgeRequest = { kind: "new-session", workspaceId };
        panelStore.set(true);
        return;
      }
      try {
        uiWorkspace.startSession(workspaceId);
      } catch (error) {
        pendingBridgeRequest = { kind: "new-session", workspaceId };
        panelStore.set(true);
        console.warn?.("session-navigator: new-session failed", error);
      }
    }

    /** One session's explorer state — favorite, todo, archived, trashed — plus its reload.
     * @returns {[any, () => Promise<void>]} the state and a reload */
    function useSessionState(sessionId) {
      const [state, setState] = useState(null);
      // The buttons read this state to decide what they will *do*, so a value carried over from the previous session
      // is not "stale" — it is the wrong answer. Switching from a favorited session to another one otherwise leaves
      // "unfavorite" on screen, and clicking it unfavorites the new session.
      useEffect(() => {
        setState(null);
      }, [sessionId]);
      const reload = useCallback(async () => {
        if (typeof sessionId !== "string" || !sessionId) {
          setState(null);
          return;
        }
        try {
          setState(await apiGet(`/session-state/${encodeURIComponent(sessionId)}`));
        } catch {
          setState(null);
        }
      }, [sessionId]);
      useEffect(() => {
        void reload();
      }, [reload]);
      return [state, reload];
    }

    // Set only while DSH accepted our native session-menu contributions. Older hosts keep the legacy slot rows.
    let nativeSessionMenuReady = false;
    // The hdr* labels belong to the slot/settings dictionary, so native rows retain the host-bound translator.
    let nativeSessionText = null;
    function nativeSessionT() {
      return nativeSessionText ?? slotT(null);
    }

    /** Send one deletion from a session surface without deciding how its failure is presented. The return is the
     * direct-path warning (including records cleanup); soft deletion resolves to null. */
    async function writeSessionDeletion(id, direct) {
      const result = direct
        ? await binWrite("POST", "/purge", { ids: [id], direct: true }, { ifMatch: false })
        : await binWrite("POST", "/trash", { ids: [id] }, { ifMatch: false });
      if (!direct) return null;
      const recordsWarning = String(result?.recordsError ?? "").trim()
        ? T("mutations.recordsCleanupFailed", [result.recordsError])
        : null;
      return purgeFailureText(T("common.deletePermanently"), result, (error) => mutationErrorText(error, T), T) ?? recordsWarning;
    }

    /** Failures from native actions have no mounted header to hold their error, so the same notice is used there. */
    async function runNativeSessionDeletion(sessionId) {
      let running = false;
      try {
        const current = await apiGet(`/session-state/${encodeURIComponent(sessionId)}`);
        running = current?.running === true;
      } catch {
        /* the conservative generic confirmation still explains a running session refusal */
      }
      // hdr* live in the slot/settings dictionary (the legacy rows use the same bound translator). T() reads the
      // panel dictionary instead, where these keys do not exist and would surface as raw identifiers.
      const t = nativeSessionT();
      const answer = await askDeleteConfirm({
        title: t("hdrDeleteTitle"),
        message: t(running ? "hdrDeleteRunningMessage" : "hdrDeleteMessage"),
        confirmLabel: t("hdrDelete"),
        cancelLabel: t("hdrCancel"),
        danger: true,
      });
      if (answer.confirmed !== true) return;
      const direct = answer.direct === true;
      const title = T(direct ? "common.deletePermanently" : "common.delete");
      try {
        const problem = await writeSessionDeletion(sessionId, direct);
        if (problem) await askNotice({ title, message: problem });
      } catch (failure) {
        await askNotice({ title, message: mutationErrorText(failure, T) });
      }
    }

    /** DSH's native official delete uses IconTrashOutlineRegular (product glyph "trash-outline", weight "regular"):
     * five 1px non-scaling strokes with square caps, not the rounded 1.3px panel glyph. Keeping its exact paths
     * and render rules here makes our native danger row read as the same command at the same 14px slot size. */
    const OFFICIAL_TRASH_PATHS = [
      '<path vector-effect="non-scaling-stroke" d="M1.28149 3.88831H14.7187" stroke="currentColor"></path>',
      '<path vector-effect="non-scaling-stroke" d="M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833" stroke="currentColor"></path>',
      '<path vector-effect="non-scaling-stroke" d="M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831" stroke="currentColor"></path>',
      '<path vector-effect="non-scaling-stroke" d="M6.44946 6.98926V11.1238" stroke="currentColor"></path>',
      '<path vector-effect="non-scaling-stroke" d="M9.55054 6.98926V11.1238" stroke="currentColor"></path>',
    ].join("");

    /** One native footer entry: DSH owns its row height, tokens, hover and danger colour. The marker on our icon
     * lets the official-row hider leave this danger row alone; the host never adds action ids to menu DOM. */
    function NativeSessionMenuIcon(props) {
      const reveal = props?.icon?.key === "session-navigator.reveal";
      // DSH already puts this return value in its own inline-flex .itemIcon box. Return the SVG itself: an extra
      // marker <span> would become a line box, baseline-align the glyph and push both our icons off the label's
      // centre. The ownership marker therefore lives directly on the sole flex item the host centres.
      if (reveal) return h(Icon, { name: "locate", size: 14, marker: "reveal" });
      return h("svg", {
        "data-se-native-menu-own": "delete", viewBox: "0 0 16 16", width: 14, height: 14,
        fill: "none", strokeWidth: 1, "aria-hidden": "true", dangerouslySetInnerHTML: { __html: OFFICIAL_TRASH_PATHS },
      });
    }

    /** DSH 0.4.1-alpha.2+ renders both rows itself. Order 650 places them after archive (600) and before the native
     * delete (700); both live in the native footer, so no CSS lookalike or visual-only reordering is involved. */
    function nativeSessionMenuContribution() {
      return {
        id: "session-actions",
        target: "session",
        order: 650,
        resolve(target) {
          const id = typeof target?.sessionId === "string" ? target.sessionId : "";
          if (!id) return [];
          const hidden = menuPrefs.hidden;
          const t = nativeSessionT();
          const actions = [];
          if (hidden.indexOf("reveal") < 0) {
            actions.push({ id: "reveal", label: t("hdrReveal"), icon: { key: "session-navigator.reveal" }, afterContent: true,
              run: () => { void revealInExplorer(id); } });
          }
          if (hidden.indexOf("delete") < 0) {
            actions.push({ id: "delete", label: t("hdrDelete"), icon: { key: "session-navigator.delete" }, danger: true, afterContent: true,
              run: () => runNativeSessionDeletion(id) });
          }
          return actions;
        },
      };
    }

    /** Register native rows and their icons together. If either is refused, the legacy slot stays in charge. */
    function installNativeSessionMenu(ctx) {
      if (typeof ctx?.effect !== "function") return;
      ctx.effect(() => {
        let disposeMenu = null;
        let disposeIcons = null;
        try {
          const contextMenus = typeof ctx.get === "function" ? ctx.get("contextMenus") : serviceOf("contextMenus");
          if (!contextMenus || typeof contextMenus.register !== "function" || typeof ctx.slots?.inject !== "function") return () => {};
          const bound = ctx.locale?.bind?.(NS);
          if (typeof bound === "function") nativeSessionText = bound;
          disposeIcons = ctx.slots.inject("contextMenu.icon", function* () {
            yield ctx.slots.register({ name: "contextMenu.icon", key: "session-navigator.reveal" }, NativeSessionMenuIcon);
            yield ctx.slots.register({ name: "contextMenu.icon", key: "session-navigator.delete" }, NativeSessionMenuIcon);
          });
          disposeMenu = contextMenus.register(nativeSessionMenuContribution());
          if (typeof disposeMenu !== "function") throw new Error("native menu registration was not disposable");
          nativeSessionMenuReady = true;
          return () => {
            nativeSessionMenuReady = false;
            nativeSessionText = null;
            try { disposeMenu(); } catch { /* the host may already be disposed */ }
            try { disposeIcons?.(); } catch { /* likewise */ }
          };
        } catch {
          nativeSessionMenuReady = false;
          nativeSessionText = null;
          try { disposeMenu?.(); } catch { /* ignore */ }
          try { disposeIcons?.(); } catch { /* ignore */ }
          return () => {};
        }
      }, "session-navigator: native session menu");
    }

    /** The write half of the same five actions. `busy` is a single key, not a per-button flag: the buttons toggle
     * against the state this hook re-reads, so a second click landing before the first re-read would toggle from a
     * stale value. One write at a time is what makes "favorite → unfavorite" mean what it says. */
    function useSessionActions(sessionId) {
      const [state, reload] = useSessionState(sessionId);
      const [busy, setBusy] = useState("");
      const [error, setError] = useState("");
      const id = typeof sessionId === "string" ? sessionId : "";
      const path = `/sessions/${encodeURIComponent(id)}`;
      const run = useCallback(
        async (key, work) => {
          if (!id) return;
          setBusy(key);
          setError("");
          try {
            await work();
            await reload();
          } catch (failure) {
            setError(String(failure?.message ?? failure));
          } finally {
            setBusy("");
          }
        },
        [id, reload],
      );
      const actions = useMemo(
        () => ({
          archive: () => run("archive", () => apiSend("POST", `${path}/archive`, {}, { ifMatch: false })),
          unarchive: () => run("archive", () => apiSend("POST", `${path}/unarchive`, {}, { ifMatch: false })),
          // Favorites / todos are shortcut containers, so these two write a shortcut node: adding one puts the
          // session on the page, deleting the one the state reported takes it off. The session file is untouched
          // either way — that is what "unfavorite" promises. No revision is sent: this surface never received a
          // bootstrap snapshot, so any cached revision would be a guess, and the re-read keeps the strip honest.
          favorite: (on) =>
            run("favorite", async () => {
              if (on) {
                await apiSend(
                  "POST",
                  "/shortcuts",
                  { parent: FIXED.favorites, kind: "session", targetId: id },
                  { ifMatch: false },
                );
                return;
              }
              const shortcutId = state?.favoriteShortcut;
              if (!shortcutId) return;
              await apiSend("DELETE", `/shortcuts/${encodeURIComponent(shortcutId)}`, undefined, { ifMatch: false });
            }),
          todo: (on) =>
            run("todo", async () => {
              if (on) {
                await apiSend("POST", "/shortcuts", { parent: FIXED.todos, kind: "session", targetId: id }, { ifMatch: false });
                return;
              }
              const shortcutId = state?.todoShortcut;
              if (!shortcutId) return;
              await apiSend("DELETE", `/shortcuts/${encodeURIComponent(shortcutId)}`, undefined, { ifMatch: false });
            }),
          // Soft delete moves the log to the plugin's bin and can be restored. A direct delete still goes through
          // the host's staging safety and DSH's official API; only the recycle-bin stop is skipped. Its failures
          // survive the closing row menu as a notice, and the header keeps the same message for assistive reading.
          remove: (direct = false) =>
            run("delete", async () => {
              const problem = await writeSessionDeletion(id, direct);
              if (!problem) return;
              await askNotice({ title: T("common.deletePermanently"), message: problem });
              throw new Error(problem);
            }),
          reveal: () => void revealInExplorer(id),
        }),
        [id, path, run, state],
      );
      return { state, busy, error, actions };
    }

    /** The strip's buttons as data — label, "already on", and whether this session's state lets it fire — split out
     * so the toggle wording and the disabled rule can be asserted without a renderer. A trashed session has no
     * payload to annotate, so every write but reveal is off; `busy` is passed in because two writes would race. */
    /** The strip's icons, drawn inline. A client slot must not require a Harness package, so the host's own icon
     * set is out of reach; each glyph is one or two paths on a 16x16 grid, stroked with `currentColor` so the
     * button's colour (brand when on, red for delete) paints them too. */
    const HDR_ICONS = {
      archive: ["M2.2 3.1h11.6v2.5H2.2z", "M3.5 5.6h8.1v7.3H3.5z", "M6.3 8.3h3.4"],
      favorite: ["M8 2.1l1.86 3.83 4.24.59-3.09 2.98.75 4.2L8 11.75l-3.76 1.95.75-4.2L1.9 6.52l4.24-.59z"],
      todo: ["M3 3h10v10H3z", "M5.4 8.2l1.85 1.85L10.8 6.5"],
      // "Reveal in explorer" opens a folder-shaped place, so it wears the explorer's own folder glyph instead of an
      // eye: the eye read as "preview / show", not "open the manager".
      reveal: ["M2 4.4h4l1.2 1.6H14V13H2z"],
      delete: [
        "M2.6 4.2h10.8",
        "M6.1 4.2V2.8h3.8v1.4",
        "M4.1 4.2l.7 9.4h6.4l.7-9.4",
        "M6.7 6.7v4.4",
        "M9.3 6.7v4.4",
      ],
    };

    /** One header icon, keyed by the action it belongs to. */
    function hdrIcon(name) {
      return h(
        "svg",
        {
          className: "se-hdrIco se-hdrIco-" + name,
          viewBox: "0 0 16 16",
          width: 14,
          height: 14,
          "aria-hidden": "true",
          focusable: "false",
        },
        (HDR_ICONS[name] ?? []).map((d, index) => h("path", { key: index, d })),
      );
    }

    function headerActionsFor(state, t, busy = "") {
      const archived = state?.archived === true;
      const trashed = state?.trashed === true;
      const favorite = state?.favorite === true;
      const todo = state?.todo === true;
      // "Not known yet" is not "off": until this session's own state arrives (or if reading it failed) the strip
      // must not invite a write that was decided from nothing.
      const unknown = !state;
      const dead = trashed || busy !== "" || unknown;
      return [
        { key: "archive", label: t(archived ? "hdrUnarchive" : "hdrArchive"), on: archived, pressed: archived, disabled: dead },
        { key: "favorite", label: t(favorite ? "hdrUnfavorite" : "hdrFavorite"), on: favorite, pressed: favorite, disabled: dead },
        { key: "todo", label: t(todo ? "hdrUntodo" : "hdrTodo"), on: todo, pressed: todo, disabled: dead },
        { key: "reveal", label: t("hdrReveal"), on: false, pressed: false, disabled: busy !== "" || unknown },
        { key: "delete", label: t("hdrDelete"), on: false, pressed: false, disabled: dead },
      ];
    }

    /** The translator a slot component should use. DSH binds `t` into the props of a component registered with
     * `locale`, but these surfaces also mount in hosts that do not, so a missing prop falls back to this plugin's
     * own binding and then to the key itself. */
    function slotT(props) {
      if (typeof props?.t === "function") return props.t;
      try {
        const bound = hostCtx?.locale?.bind?.(NS);
        if (typeof bound === "function") return bound;
      } catch {
        /* a host without a locale service */
      }
      return (key) => key;
    }

    /** The conversation header strip: the five buttons. */
    function SessionHeaderActions(props) {
      const t = slotT(props);
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const { state, busy, error, actions } = useSessionActions(sessionId);
      // Button style for the session surface (the settings window's own page): `auto` keeps the words while they
      // fit and drops them when the bar is narrow; `icon` drops them always. The store is module-level because the
      // strip remounts per conversation, and a choice saved in the settings window must reach the strip that is
      // already on screen — hence the subscription, not a one-shot read.
      const header = useSyncExternalStore(headerStyle.subscribe, headerStyle.snapshot, headerStyle.snapshot);
      const style = header?.style === "icon" ? "icon" : header?.style === "off" ? "off" : "auto";
      const hidden = Array.isArray(header?.hidden) ? header.hidden : [];
      useEffect(() => {
        void refreshHeaderStyle();
      }, []);
      if (!sessionId) return null;
      // A subagent is part of its parent's run: archive / favorite / todo are the parent's to press and the host
      // refuses them on a child (`subagent-unsupported`), so the strip keeps only reveal and delete. Delete stays
      // because binning a child moves only its own payload — restore puts it back and the parent's run is unchanged.
      // Turning the strip off (settings, on the surface-entry page) takes it away whole; each button's own checkbox
      // only trims it. Both read the same document, so turning archive off leaves the other four where they were.
      if (style === "off") return null;
      const isSubagent = state?.subagent === true;
      const stripActions = headerActionsFor(state, t, busy)
        .filter((action) => hidden.indexOf(action.key) < 0)
        .filter((action) => !isSubagent || action.key === "reveal" || action.key === "delete");
      const handlers = {
        archive: () => (state?.archived === true ? actions.unarchive() : actions.archive()),
        favorite: () => actions.favorite(state?.favorite !== true),
        todo: () => actions.todo(state?.todo !== true),
        reveal: () => actions.reveal(),
        // Delete asks before it acts: the one destructive button in the strip opens the plugin's confirm dialog
        // (solid red confirm) and only the answered "yes" reaches the host.
        delete: async () => {
          const answer = await askDeleteConfirm({
            title: t("hdrDeleteTitle"),
            // Deleting does not stop a session that is still open in DSH: the host refuses it before touching
            // the payload. The question tells the user to close it in DSH first.
            message: t(state?.running === true ? "hdrDeleteRunningMessage" : "hdrDeleteMessage"),
            confirmLabel: t("hdrDelete"),
            cancelLabel: t("hdrCancel"),
            danger: true,
          });
          if (answer.confirmed === true) await actions.remove(answer.direct === true);
        },
      };
      return h(
        "div",
        {
          className: "se-hdrActions" + (style === "icon" ? " se-hdrActions-icons" : ""),
          "data-busy": busy || undefined,
          title: error || undefined,
        },
        state?.trashed === true ? h("span", { className: "se-hdrNote" }, t("hdrTrashed")) : null,
        isSubagent ? h("span", { className: "se-hdrNote" }, t("hdrSubagent")) : null,
        stripActions.map((action) =>
          h(
            "button",
            {
              type: "button",
              key: action.key,
              "data-action": action.key,
              className: "se-hdrBtn" + (action.on ? " is-on" : ""),
              title: action.label,
              "aria-pressed": action.pressed === true ? true : undefined,
              "aria-label": action.label,
              disabled: action.disabled,
              onClick: () => void handlers[action.key](),
            },
            hdrIcon(action.key),
            h("span", { className: "se-hdrLabel" }, action.label),
          ),
        ),
      );
    }

    /** Close the row menu a click came from, whichever host shape it has. */
    function useMenuClose(props) {
      const hook = typeof props?.useMenuOpenState === "function" ? props.useMenuOpenState : null;
      let pair = null;
      if (hook) {
        try {
          pair = hook();
        } catch {
          pair = null;
        }
      }
      const setOpen = Array.isArray(pair) && typeof pair[1] === "function" ? pair[1] : null;
      return () => {
        try {
          if (setOpen) setOpen(false);
        } catch {
          /* the menu is already gone */
        }
      };
    }

    /** One row of DSH's session menu, drawn by the plugin itself: the host's own rows need a Harness package that a
     * client slot must not require, so this is a plain `role="menuitem"` button with the host's type scale and
     * hover surface. `separatorBefore` draws the group hairline, `icon` names a glyph from the panel's own table. */
    function menuEntry(label, onSelect, options = {}) {
      return h(
        "button",
        {
          type: "button",
          role: "menuitem",
          className:
            "se-menuItem" +
            (options.separatorBefore ? " se-menuItem-sep" : "") +
            (options.danger ? " se-menuItem-danger" : ""),
          onClick: onSelect,
        },
        options.icon ? h("span", { className: "se-menuItemIcon" }, h(Icon, { name: options.icon, size: 14 })) : null,
        label,
      );
    }

    /** The sidebar row menu's two entries — reveal in the explorer, delete — in one component, because the slot
     * takes one component per injection and two injections of the same slot name would depend on inject ordering.
     * Delete is the panel's soft delete: the row leaves DSH's list for this plugin's bin, it is not unlinked. */
    /** Older DSH hosts have no public session-action registry; only those use the plugin-drawn rows. */
    function LegacySessionMenuItems(props) {
      const t = slotT(props);
      const close = useMenuClose(props);
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const [busy, setBusy] = useState(false);
      // The hook has to run before the early return below (rules of hooks); it is a no-op without an id. Its
      // `state` does not gate delete for a subagent — the bin takes a cold child's own payload — so the row stays
      // available on every session; only the destructive verbs above stay the parent's.
      const { state, actions } = useSessionActions(sessionId);
      // The surface-entry page's row-menu section names the rows to leave out. The list is an opt-out read from the
      // same /settings document the header strip reads, so a checkbox lands on the next right-click, and a host that
      // answers without the key still shows both rows.
      const menuState = useSyncExternalStore(menuPrefs.subscribe, menuPrefs.snapshot, menuPrefs.snapshot);
      const hidden = menuState.hidden;
      const hideOfficialDelete = menuState.hideOfficialDelete !== false;
      useEffect(() => {
        void refreshHeaderStyle();
      }, []);
      // DSH mounts the row menu only for a session; without an id there is nothing to reveal or delete.
      if (!sessionId) return null;
      const showReveal = hidden.indexOf("reveal") < 0;
      const showDelete = hidden.indexOf("delete") < 0;
      if (!showReveal && !showDelete && !hideOfficialDelete) return null;
      const remove = async () => {
        if (!sessionId || busy) return;
        // The menu closes first: the question is drawn by the channel's own host, which outlives this row.
        close();
        const answer = await askDeleteConfirm({
          title: t("hdrDeleteTitle"),
          message: t(state?.running === true ? "hdrDeleteRunningMessage" : "hdrDeleteMessage"),
          confirmLabel: t("hdrDelete"),
          cancelLabel: t("hdrCancel"),
          danger: true,
        });
        if (answer.confirmed !== true) return;
        setBusy(true);
        try {
          await actions.remove(answer.direct === true);
        } finally {
          setBusy(false);
        }
      };
      return h(
        React.Fragment,
        null,
        // Presence, not text: an empty hidden marker tells the presentation helper that this is a session menu.
        // It stays mounted even when both plugin rows are switched off, because DSH's native row is independent.
        hideOfficialDelete ? h("span", { "data-se-session-menu": "", hidden: true, "aria-hidden": "true" }) : null,
        showReveal
          ? menuEntry(
              t("hdrReveal"),
              () => {
                close();
                void revealInExplorer(sessionId);
              },
              // The hairline starts the block, so whichever row comes first carries it — hiding reveal must not
              // leave delete floating.
              { separatorBefore: true, icon: "locate" },
            )
          : null,
        showDelete
          ? menuEntry(t(busy ? "hdrDeleting" : "hdrDelete"), () => void remove(), {
              separatorBefore: !showReveal,
              danger: true,
              icon: "trash",
            })
          : null,
      );
    }

    /** Native rows are only partly ours: when the setting hides the official delete we still mount this invisible
     * presence marker inside the slot so the DOM helper can recognise a session context menu. */
    function NativeSessionMenuMarker() {
      const menuState = useSyncExternalStore(menuPrefs.subscribe, menuPrefs.snapshot, menuPrefs.snapshot);
      useEffect(() => {
        void refreshHeaderStyle();
      }, []);
      return menuState.hideOfficialDelete !== false
        ? h("span", { "data-se-session-menu": "", hidden: true, "aria-hidden": "true" })
        : null;
    }

    function SessionMenuItems(props) {
      return nativeSessionMenuReady ? NativeSessionMenuMarker() : LegacySessionMenuItems(props);
    }
