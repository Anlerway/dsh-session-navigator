    // ── Keys that answer with nothing mounted ──────────────────────────────
    /** Commands about the app, not about a piece of it: one listener at the plugin root, installed once per page, so they answer even with the panel closed (a listener inside a component died with it). */
    const GLOBAL_KEYS = ["panel.open", "session.detach"];

    function installGlobalKeymap() {
      if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
      const onKey = (event) => {
        if (!event || event.defaultPrevented) return;
        const target = event.target;
        // A field owns its keyboard; a modal owns the whole page.
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
        if (dialogStore.getSnapshot()) return;
        // In the detached window the panel *is* the window and runs this command from its own listener; a second dispatcher would fire it twice.
        if (windowHost()) return;
        const mac = keymapIsMac();
        const hit = keymapHit(event, keymapBindings(keyBindings.snapshot(), mac).map, GLOBAL_KEYS, mac);
        if (!hit) return;
        event.preventDefault();
        if (hit === "panel.open") {
          // The right sidebar closes by closing its tab, the overlay by closing itself; one word decides which, so the shortcut means "the explorer" in every mode.
          if (panelStore.getSnapshot()) requestPanelClose("user");
          else void launchExplorer();
          return;
        }
        void detachExplorer();
      };
      window.addEventListener("keydown", onKey);
      return () => {
        try {
          window.removeEventListener("keydown", onKey);
        } catch {
          /* ignore */
        }
      };
    }

    // ── Entry point ────────────────────────────────────────────────────────
    function apply(ctx) {
      hostCtx = ctx;
      installStyle();
      ctx.effect?.(() => installNativeMenuVisibility(), "session-navigator: native menu visibility");
      installNativeSessionMenu(ctx);
      ctx.effect?.(() => installGlobalKeymap(), "session-navigator: global shortcuts");
      // The right sidebar is a tab type, not a slot: register it at apply time, so a restored docked tab has a body before anyone presses anything.
      installDockHost(ctx);
      // The sidebar swap registration comes and goes with the setting; its own store keeps it in step.
      installSidebarSwap(ctx);
      // The recent-session strip lives in the conversation header and reads its switch from a store, so it is
      // registered once and draws nothing while the switch is off.
      installRecentStrip(ctx);

      /** Only the panel sees DSH's computed palette; the window is a `file://` page that cannot, so this publishes it on mount and on every theme flip (a `class`/attribute change on the document element is how DSH theme plugins signal light/dark). */
      reportTheme();
      const observer = (() => {
        try {
          if (typeof MutationObserver !== "function" || typeof document === "undefined") return null;
          const target = document.documentElement;
          if (!target) return null;
          const mo = new MutationObserver(() => reportTheme());
          mo.observe(target, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
          return mo;
        } catch {
          return null;
        }
      })();
      ctx.effect?.(() => () => observer?.disconnect(), "session-navigator: theme observer");

      // `sessionStatus` is live on the DSH page and a stub in the window; publish from here too, because a page in detached mode mounts no panel. Both paths dedupe on the snapshot.
      ctx.effect?.(
        () => {
          /** @type {{ subscribe?: Function, getSnapshot?: Function } | null} */
          let observable = null;
          let off = null;
          const announce = () => {
            if (!observable || typeof observable.getSnapshot !== "function") return;
            try {
              publishStatusSnapshot(statusRowsOf(observable.getSnapshot()));
            } catch {
              /* a broken snapshot must not break the subscription */
            }
          };
          const adopt = () => {
            if (observable) return true;
            const source = serviceProperty("uiSession", "sessionStatus");
            if (!source || typeof source.subscribe !== "function") return false;
            observable = source;
            try {
              const stop = source.subscribe(announce);
              off = typeof stop === "function" ? stop : null;
            } catch {
              off = null;
            }
            announce();
            return true;
          };
          /** @type {(() => void) | null} */
          let stopInject = null;
          if (!adopt()) {
            // The service can arrive after this plugin: ask through inject rather than poll, and stop asking once it is there.
            try {
              stopInject = hostCtx.inject(["uiSession"], () => {
                if (!adopt()) return;
                try {
                  stopInject?.();
                } catch {
                  /* ignore */
                }
                stopInject = null;
              });
            } catch {
              stopInject = null;
            }
          }
          if (observable) {
            try {
              stopInject?.();
            } catch {
              /* ignore */
            }
            stopInject = null;
          }
          // Safety net for a state change nobody announced, on the window's own beat: this page holds the only live `uiSession`, so a throttled tick freezes the window's badges. An unchanged `announce` costs one projection.
          let stopTick = null;
          try {
            stopTick = startBeat(STATUS_TICK_MS, announce);
          } catch {
            stopTick = null;
          }
          return () => {
            try {
              stopTick?.();
            } catch {
              /* ignore */
            }
            try {
              stopInject?.();
            } catch {
              /* ignore */
            }
            try {
              off?.();
            } catch {
              /* ignore */
            }
          };
        },
        "session-navigator: session states",
      );

      // The window has no `uiSession`, so it asks the page for rows it may have missed — on arrival and on every return to the front. That ask can be late when the page is throttled, so the Host's cached snapshot (src/host/status-board.js) is also read on a beat this window owns.
      if (windowHost()) {
        const pull = async () => {
          // No visibility gate: this branch is the detached window, which exists to be looked at later. One cached snapshot over loopback per second is also what notices a stream that went quiet.
          try {
            const result = await apiGet("/bridge/status");
            const at = Number(result?.at ?? 0);
            if (!Number.isFinite(at) || at <= peerStatusAt) return;
            applyPeerStatus(Array.isArray(result?.rows) ? result.rows : [], at);
          } catch {
            /* the next tick asks again */
          }
        };
        // Both paths, because they fail differently: the beat runs even when the page has nothing new, the ask covers first paint and every return to the front without waiting a beat.
        const ask = () => {
          void sendBridgeCommand("status-request", {});
          void pull();
        };
        void ask();
        const onVisible = () => {
          try {
            if (document.visibilityState === "visible") ask();
          } catch {
            /* no document state to read */
          }
        };
        ctx.effect?.(
          () => {
            let stopPull = null;
            try {
              stopPull = startBeat(STATUS_PULL_MS, () => void pull());
            } catch {
              /* no timer is not a reason to fail a mount */
            }
            try {
              document?.addEventListener?.("visibilitychange", onVisible);
            } catch {
              /* ignore */
            }
            try {
              window.addEventListener("focus", ask);
            } catch {
              /* ignore */
            }
            return () => {
              try {
                stopPull?.();
              } catch {
                /* ignore */
              }
              try {
                document?.removeEventListener?.("visibilitychange", onVisible);
              } catch {
                /* ignore */
              }
              try {
                window.removeEventListener("focus", ask);
              } catch {
                /* ignore */
              }
            };
          },
          "session-navigator: status request",
        );
      }
      // Bound at apply time, not inside Panel: the window may ask while the panel is closed, and the panel is what has to open.
      ctx.effect?.(
        () =>
          subscribeBridge((command) => {
            if (!command || typeof command.kind !== "string") return;
            // Not a command and not addressed to one document: DSH changed, and both surfaces have to redraw.
            if (command.kind === "sessions-changed") {
              publishLiveUpdate(command.payload ?? null);
              return;
            }
            // The window's `uiSession` is the shim's stub, so this stream is the only way waiting-for-answer/waiting-for-approval reach it.
            if (command.kind === "session-status") {
              if (!windowHost()) return; // the sender hearing its own voice
              const rows = Array.isArray(command.payload?.rows) ? command.payload.rows : [];
              applyPeerStatus(rows, command.payload?.at);
              return;
            }
            // A window that just opened has never seen these rows, and the broadcast may have aged out of the bus, so this answer is forced past the "nothing changed" guard.
            if (command.kind === "status-request") {
              // Only the document that owns `uiSession` can answer.
              if (windowHost()) return;
              publishStatusSnapshot(undefined, true);
              return;
            }

            if (command.kind === "refresh") {
              // "my write landed, re-read": the sender cannot pull DSH's baseline itself (the window's BroadcastChannel never gets here) and the Host has already dropped its header cache.
              const removed = Array.isArray(command.payload?.removed) ? command.payload.removed : [];
              if (!windowHost()) {
                if (removed.length > 0) applyDshRemovals(removed);
                else void refreshDshViews();
              }
              publishLiveUpdate({ reason: "bridge", refresh: true, structural: false });
              return;
            }
            if (command.kind === "open-session") {
              const id = command.payload?.sessionId;
              if (typeof id !== "string" || !id) return;
              // Only the DSH page acts: the window is where it comes from, and the shim's echo guard is a timing heuristic, not a contract.
              if (windowHost()) return;
              // The panel can both open the session and explain a refusal, so it is asked first.
              if (panelStore.getSnapshot() && typeof bridgeActions.openSession === "function") {
                bridgeActions.openSession(id);
                return;
              }
              // Detached mode mounts no panel here, and reaching for `bridgeActions` found null, so the request vanished.
              openSessionFromBridge(id);
              return;
            }
            if (command.kind === "new-session") {
              const workspaceId = command.payload?.workspaceId;
              const target = typeof workspaceId === "string" && workspaceId ? workspaceId : undefined;
              if (windowHost()) return;
              if (panelStore.getSnapshot() && typeof bridgeActions.newSession === "function") {
                bridgeActions.newSession(target);
                return;
              }
              newSessionFromBridge(target);
              return;
            }
            if (command.kind === "open-settings") {
              // The window has no shell, so the press travels here; `openSettingsFromBridge` answers false when the panel is the window.
              void openSettingsFromBridge();
              return;
            }
            if (command.kind === "reveal") {
              // Only the window follows this; a page acting on its own request would raise the panel over the window it just opened.
              if (!windowHost()) return;
              const id = command.payload?.sessionId;
              if (typeof id !== "string" || !id) return;
              if (typeof bridgeActions.reveal === "function") bridgeActions.reveal(id);
              else pendingReveal = id;
              return;
            }
            if (command.kind === "window-open") {
              // The Host saw the window's first `hello`; the panel's detach button now reads as focus.
              if (!windowHost()) bridgeActions.windowOpened?.();
              return;
            }
            if (command.kind === "changed") {
              // A write landed somewhere: list, tags and bins all come from the bootstrap payload, so both surfaces re-read; the sender's own debounced reload folds the second one in.
              publishLiveUpdate({ reason: "write", refresh: true, structural: false });
              return;
            }
            if (command.kind === "theme-changed") {
              // The window loaded the palette once and the stylesheet cannot reach it, so the shim repaints from /theme.
              if (windowHost()) shimHooks()?.applyTheme?.();
              return;
            }
            if (command.kind === "lang-changed") {
              // The window's dictionary is fixed at load: switching needs a reload with the other ?lang=.
              const lang = normalizeLang(command.payload?.lang);
              if (windowHost() && lang) shimHooks()?.setLang?.(lang);
              return;
            }
            if (command.kind === "window-closed") bridgeActions.windowClosed?.();
          }),
        "session-navigator: bridge",
      );
      ctx.effect?.(() => ctx.locale.register(NS, LOCALE_TABLES), "session-navigator: dictionaries");

      ctx.slots.inject("sidebar.footer.action", () =>
        ctx.slots.register({
          name: "sidebar.footer.action",
          id: "session-navigator-footer",
          order: 40,
          locale: NS,
        }, FooterAction),
      );

      // The sidebar swap button sits in the workspace header; a slot is the only thing that gets rendered, so this registration draws nothing and portals the button in (HeaderMount).
      ctx.slots.inject("sidebar.footer.action", () =>
        ctx.slots.register({
          name: "sidebar.footer.action",
          id: "session-navigator-header-seat",
          order: 41,
          locale: NS,
        }, HeaderMount),
      );

      // `label` is a thunk so the entry follows a language switch without re-registering the slot, as DSH's own sections do; `order: 510` puts it after the built-ins.
      ctx.slots.inject("settings.section", () =>
        ctx.slots.register({
          name: "settings.section",
          id: "session-navigator",
          order: 510,
          label: () => ctx.locale.bind(NS)("navLabel"),
          locale: NS,
        }, SettingsSection),
      );

      /** Capture the shell's `openSection` without showing anything: the onboarding roster waits for each step to render or complete, and this step does both in one render. */
      ctx.slots.inject("settings.onboarding", () =>
        ctx.slots.register({
          name: "settings.onboarding",
          id: "session-navigator-opener",
          // Late: any real onboarding step should paint first.
          order: 900,
          locale: NS,
        }, (props) => {
          if (typeof props?.openSection === "function") openSettingsSection = props.openSection;
          // The roster hands a fresh props object every render, so an effect keyed on `props` re-completed the step; complete once on mount, since completing during render warns.
          const completeRef = React.useRef(props?.complete);
          completeRef.current = props?.complete;
          React.useEffect(() => { completeRef.current?.(); }, []);
          return null;
        }),
      );

      // DSH's own session surfaces reuse the panel's writes (five header buttons, two "…" menu entries) and must work while the panel is closed, so they register in the shell.
      ctx.slots.inject("conversation.session.header.actions", () =>
        ctx.slots.register({
          name: "conversation.session.header.actions",
          id: "session-navigator-header",
          // After DSH's own title-bar actions; the preset chip sits at -10.
          order: 60,
          locale: NS,
        }, SessionHeaderActions),
      );

      // One component carries both rows: a slot takes one component per injection, and ordering cannot split two rows out of one element.
      ctx.slots.inject("sidebar.workspaces.session.menu.item", () =>
        ctx.slots.register({
          name: "sidebar.workspaces.session.menu.item",
          id: "session-navigator-rows",
          // DSH's own entries run 100–450; these two follow them.
          order: 500,
          locale: NS,
        }, SessionMenuItems),
      );
    }
