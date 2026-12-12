    // ── 右侧栏 (the docked host) ────────────────────────────────────────────
    /**
     * 默认打开方式 的第三个答案: a tab in DSH's own right sidebar.
     *
     * The panel used to have two mounts, and both are viewport-wide — a fixed
     * overlay over the conversation, or a whole OS window. DSH ships a third
     * place: `ctx.sidebarRight`'s column, which stands *beside* the conversation
     * and is where a file tree belongs. Its tab API is public (ui-sidebar-right
     * + ui-dockkit), so this is not a private contract kept alive by selector
     * matching: we register a tab type, the host draws us in a pane, and closing
     * that pane is `tab.actions.close()`.
     *
     * Two properties of the host shape matter here, and both are read from the
     * source rather than guessed:
     *
     *   - a tab body is handed `useTabInfo` as a prop; the hook answers the live
     *     record, and `tab.actions.close()` is how a body closes itself. The body
     *     is not given a tab id, so "close me" has to come from the hook.
     *   - the column is per-Session: a tab belongs to the Session on screen.
     *     Launching with no Session on screen therefore fails, and the launch
     *     path falls back to 浮窗 with a sentence instead of nothing.
     *
     * A host from before this API (0.2.x) has neither service. Nothing here is
     * allowed to throw in that case: the services are looked up through
     * `serviceOf`, and an absent one makes 右侧栏 unavailable, not broken.
     */
    const DOCK_TYPE_ID = "dsh-session-navigator";
    const DOCK_KIND = "session-navigator";
    /** The attribute a companion plugin can look for (and 挂载容器 uses). */
    const DOCK_ATTR = "data-dock";

    /** @type {{ right: any, tabs: any, offType: (() => void) | null, offBody: (() => void) | null } | null} */
    let dockSeat = null;
    /** The live tab's own close, published by DockBody while it is mounted. */
    let dockCloseRequest = null;

    /**
     * Whether a docked panel is on screen right now.
     *
     * A store rather than a flag: the overlay that must stand down lives in
     * another component's render, and a plain variable changed here would never
     * reach it. Writes happen exactly twice per tab (mount and unmount).
     */
    const dockOnScreenStore = (() => {
      let onScreen = false;
      const listeners = new Set();
      return {
        getSnapshot: () => onScreen,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(next) {
          if (onScreen === next) return;
          onScreen = next;
          for (const listener of [...listeners]) listener();
        },
      };
    })();

    /** Whether the overlay should give way to a docked panel. */
    function dockMounted() {
      return dockOnScreenStore.getSnapshot();
    }

    /**
     * A container a companion plugin handed us (`mountPanel`).
     *
     * Same shape as panelStore, and for the same reason: the portal has to be
     * drawn from a React tree that outlives the call, so the request lives
     * outside React and the mounted host subscribes to it.
     */
    const dockTargetStore = (() => {
      /** @type {any} */
      let target = null;
      const listeners = new Set();
      return {
        getSnapshot: () => target,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(next) {
          if (target === next) return;
          target = next;
          for (const listener of [...listeners]) listener();
        },
      };
    })();

    /**
     * Ask the host for a dock seat.
     *
     * Both services come through `serviceOf`, which answers null instead of
     * throwing when a service is declared but not activated (an older DSH, or a
     * build without the right sidebar at all). The two methods are read through
     * `serviceProperty`: on DSH 0.3.0 an undeclared service arrives as a guard
     * whose property read throws 「cannot get property "…" without inject」, and a
     * `typeof tabs.register` here would take `apply()` down with it. Anything
     * else is a host without the tab API, and the answer to that is the same null.
     *
     * @returns {typeof dockSeat}
     */
    function buildDockSeat(ctx) {
      if (dockSeat) return dockSeat;
      if (!ctx) return null;
      const tabs = serviceOf("sidebarRightTabs");
      const right = serviceOf("sidebarRight");
      const registerTab = serviceProperty("sidebarRightTabs", "register");
      const openTab = serviceProperty("sidebarRight", "openTab");
      if (!tabs || typeof registerTab !== "function") return null;
      if (!right || typeof openTab !== "function") return null;
      try {
        const offType = registerTab.call(tabs, {
          id: DOCK_TYPE_ID,
          kind: DOCK_KIND,
          // A visited body stays mounted through hiding and Session changes:
          // the panel holds its own scroll, selection and navigation, and a
          // remount would throw all three away every time the user switches
          // conversation.
          keepMounted: true,
          title: () => T("会话浏览器"),
        });
        const offBody = ctx.slots.register({
          name: "sidebar.right.pane.tab",
          key: DOCK_TYPE_ID,
        }, DockBody);
        dockSeat = { right, tabs, openTab, offType, offBody };
        return dockSeat;
      } catch {
        // A host that answers the shape but refuses the registration is treated
        // exactly like a host without the API.
        return null;
      }
    }

    /**
     * Build the seat, and ask for the service if it has not arrived yet.
     *
     * `apply` runs before every service this plugin does not inject is certain
     * to exist, and the right sidebar is one of those. `ctx.inject` answers the
     * moment it is there; a launch between the two simply retries.
     *
     * @returns {typeof dockSeat}
     */
    function ensureDockSeat() {
      const seat = buildDockSeat(hostCtx);
      if (seat || !hostCtx) return seat;
      try {
        hostCtx.inject?.(["sidebarRightTabs"], () => {
          if (!dockSeat) buildDockSeat(hostCtx);
        });
      } catch {
        /* no inject on this host: the next press asks again */
      }
      return dockSeat;
    }

    /**
     * Register the tab type at apply time.
     *
     * A page whose layout already holds a docked tab draws that body before any
     * press, so the type has to exist at mount, not at launch. When the host's
     * services are not up yet the same `ctx.inject` request runs, once.
     *
     * @param {any} ctx the plugin context
     */
    function installDockHost(ctx) {
      if (buildDockSeat(ctx)) {
        ctx.effect?.(() => () => disposeDockSeat(), "session-navigator: dock tab");
        return;
      }
      try {
        ctx.inject?.(["sidebarRightTabs"], () => {
          if (!dockSeat) buildDockSeat(ctx);
        });
      } catch {
        /* an older host: 右侧栏 stays unavailable, and the launch says so */
      }
    }

    /**
     * Release the tab registration (plugin unload, or a host that withdrew it).
     */
    function disposeDockSeat() {
      const seat = dockSeat;
      dockSeat = null;
      if (!seat) return;
      for (const stop of [seat.offBody, seat.offType]) {
        try {
          stop?.();
        } catch {
          /* the host may have taken the slot down first */
        }
      }
    }

    /**
     * Whether this DSH can host the docked panel at all.
     *
     * The settings page asks before offering the chip: a build without the
     * right sidebar must not present 右侧栏 as a choice it would silently
     * downgrade at launch. Looked up live — a service can arrive after the page
     * was first drawn.
     *
     * @returns {boolean}
     */
    function dockAvailable() {
      return Boolean(
        serviceOf("sidebarRightTabs") && serviceOf("sidebarRight"),
      );
    }

    /**
     * Open (or reveal) the docked tab.
     *
     * @returns {boolean} whether the tab was opened — false means the caller
     *   should fall back to 浮窗, with `launchHint` already saying why.
     */
    function openDockSurface() {
      if (windowHost()) return false;
      const seat = ensureDockSeat();
      if (!seat) {
        launchHint = T("这版 DSH 没有右侧栏，已改用浮窗。");
        return false;
      }
      try {
        // One tab per kind in each pane: a second press reveals the same one.
        seat.openTab.call(seat.right, DOCK_KIND);
      } catch (error) {
        // No Session on screen is the ordinary refusal: the column belongs to a
        // conversation, so there is nothing to dock beside yet.
        launchHint = T("右侧栏打不开，已改用浮窗：") + String(error?.message ?? error ?? T("未知原因"));
        return false;
      }
      panelStore.set(true, "dock");
      return true;
    }

    /**
     * Close the docked tab, if one is on screen.
     *
     * @returns {boolean} whether a tab was closed
     */
    function closeDockSurface() {
      if (typeof dockCloseRequest !== "function") return false;
      const close = dockCloseRequest;
      try {
        close();
        return true;
      } catch {
        return false;
      }
    }

    /**
     * One close, wherever the panel is mounted.
     *
     * Every close gesture — the window chrome's ×, Escape, the scrim — means the
     * same thing; what differs is what "closed" costs. 右侧栏 closes the tab,
     * because a panel that merely stops drawing would leave an empty column
     * where the user just dismissed something.
     *
     * @param {string} reason why the panel closed (see panelStore)
     */
    function requestPanelClose(reason) {
      if (openMode.mode === "docked") closeDockSurface();
      panelStore.set(false, reason);
    }

    /**
     * A tab body: the whole explorer inside a pane DSH owns.
     *
     * The body is mounted once and kept (see `keepMounted`), so the two effects
     * here are about the tab's lifetime, not about rendering: publish this tab's
     * close for the chrome, and tell the overlay to stand down while a panel is
     * on screen somewhere else.
     *
     * @param {any} props slot props, carrying `useTabInfo`
     */
    function DockBody(props) {
      // Hooks cannot be conditional, so a body registered without the hook gets
      // a stand-in that answers null instead of a different call order.
      const readInfo = typeof props?.useTabInfo === "function" ? props.useTabInfo : null;
      const info = readInfo ? readInfo() : null;
      const actions = info?.tab?.actions ?? null;
      useEffect(() => {
        const close = actions && typeof actions.close === "function"
          ? () => {
              try {
                actions.close();
              } catch {
                /* the host closed it first */
              }
            }
          : null;
        dockCloseRequest = close;
        dockOnScreenStore.set(true);
        // The panel is open, it is just parked elsewhere: every surface that
        // asks panelStore (the bridge, the keymap, the footer) must agree.
        panelStore.set(true, "dock");
        return () => {
          if (dockCloseRequest === close) dockCloseRequest = null;
          dockOnScreenStore.set(false);
          panelStore.set(false, "auto");
        };
      }, [actions]);
      return h(
        "div",
        { className: "se-dock", [DOCK_ATTR]: DOCK_TYPE_ID },
        // Same boundary as the overlay: a host shape we did not anticipate must
        // not take DSH's own right sidebar down with it.
        h(PanelBoundary, null, h(Panel, { t: props?.t, host: "dock" })),
      );
    }

    /**
     * Draw the explorer into a container a companion plugin owns.
     *
     * This is the third-party contract: `mountPanel(el)` fills the element and
     * returns a handle; the panel inside behaves like the docked one (no scrim,
     * no fixed frame, 100% of the container). The portal comes from the footer's
     * own tree, so the host never has to find a React root of its own.
     *
     * @param {Element} container an element to fill
     * @returns {{ unmount: () => void }}
     */
    function mountPanel(container) {
      if (!container || typeof container.appendChild !== "function") {
        throw new TypeError("mountPanel(container): container must be a DOM element");
      }
      dockTargetStore.set(container);
      return {
        unmount() {
          if (dockTargetStore.getSnapshot() === container) dockTargetStore.set(null);
        },
      };
    }

    /**
     * Stop filling a container (the handle's own `unmount` is the usual way).
     *
     * @param {Element} [container] the element passed to `mountPanel`
     */
    function unmountPanel(container) {
      if (!container || dockTargetStore.getSnapshot() === container) dockTargetStore.set(null);
    }

    /**
     * The `mountPanel` target, drawn from the footer's tree.
     *
     * @param {any} props `t`, from the footer entry
     */
    function DockPortal(props) {
      const target = useSyncExternalStore(dockTargetStore.subscribe, dockTargetStore.getSnapshot, dockTargetStore.getSnapshot);
      if (!target) return null;
      const portal = getPortalFn();
      if (typeof portal !== "function") return null;
      return portal(h("div", { className: "se-dock", [DOCK_ATTR]: DOCK_TYPE_ID }, h(PanelBoundary, null, h(Panel, { t: props?.t, host: "dock" }))), target);
    }
