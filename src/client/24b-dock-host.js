    // ── right sidebar (the docked host) ────────────────────────────────────
    /** The third mount: a tab in DSH's own right sidebar (`sidebarRightTabs` + `sidebarRight`, public API). The column belongs to a Session, so with none on screen the launch falls back to the floating window; an older DSH lacking both services makes the dock unavailable instead of throwing. */
    const DOCK_TYPE_ID = "dsh-session-navigator";
    const DOCK_KIND = "session-navigator";
    /** The attribute a companion plugin can look for (and the mount container uses). */
    const DOCK_ATTR = "data-dock";

    /** @type {{ right: any, tabs: any, offType: (() => void) | null, offBody: (() => void) | null } | null} */
    let dockSeat = null;
    /** The live tab's own close, published by DockBody while it is mounted. */
    let dockCloseRequest = null;

    /** Whether a docked panel is on screen; a store, not a flag, because the overlay that must stand down lives in another component's render. */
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

    function dockMounted() {
      return dockOnScreenStore.getSnapshot();
    }

    /** The container a companion plugin handed us (`mountPanel`): the portal has to be drawn from a React tree that outlives the call, so the request lives outside React. */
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

    /** Ask the host for a dock seat; services are read through `serviceOf`/`serviceProperty`, which answer null rather than throw when one is not activated — on DSH 0.3.0 a plain property read throws "without inject". @returns {typeof dockSeat} */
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
          // keepMounted: hiding and Session switches must not remount — the panel owns its scroll, selection and navigation.
          keepMounted: true,
          title: () => T("dock.sessionBrowser"),
        });
        const offBody = ctx.slots.register({
          name: "sidebar.right.pane.tab",
          key: DOCK_TYPE_ID,
        }, DockBody);
        dockSeat = { right, tabs, openTab, offType, offBody };
        return dockSeat;
      } catch {
        // A refused registration is treated like a host without the API.
        return null;
      }
    }

    /** Build the seat, waiting through `ctx.inject` when the service has not arrived — `apply` runs before non-injected services are certain to exist. @returns {typeof dockSeat} */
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

    /** Register the tab type at apply time: a layout that already holds a docked tab draws that body before any press. @param {any} ctx the plugin context */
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
        /* an older host: the right sidebar stays unavailable, and the launch says so */
      }
    }

    /** Release the tab registration (plugin unload, or a host that withdrew it). */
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

    /** Asked by the settings page before offering the chip: a build without the right sidebar must not list it as a choice it would silently downgrade. @returns {boolean} */
    function dockAvailable() {
      return Boolean(
        serviceOf("sidebarRightTabs") && serviceOf("sidebarRight"),
      );
    }

    /** Open (or reveal) the docked tab; false means the caller falls back to the floating window, with `launchHint` already saying why. @returns {boolean} whether the tab was opened */
    function openDockSurface() {
      if (windowHost()) return false;
      const seat = ensureDockSeat();
      if (!seat) {
        launchHint = T("dock.dshBuildHasRightSidebarFloatingWindow");
        return false;
      }
      try {
        // One tab per kind in each pane: a second press reveals the same one.
        seat.openTab.call(seat.right, DOCK_KIND);
      } catch (error) {
        // No Session on screen is the ordinary refusal: the column belongs to a conversation.
        launchHint = T("dock.couldntOpenRightSidebarShowingFloatingWindow") + String(error?.message ?? error ?? T("common.unknownReason"));
        return false;
      }
      panelStore.set(true, "dock");
      return true;
    }

    /** Close the docked tab, if one is on screen. @returns {boolean} whether a tab was closed */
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

    /** Every close gesture ends here; the dock has to close its tab — merely stopping the draw would leave an empty column where the user just dismissed something. @param {string} reason why the panel closed (see panelStore) */
    function requestPanelClose(reason) {
      if (openMode.mode === "docked") closeDockSurface();
      panelStore.set(false, reason);
    }

    /** A tab body: the whole explorer inside a pane DSH owns; it mounts once (see `keepMounted`), so the two effects are about the tab's lifetime, not rendering. @param {any} props slot props, carrying `useTabInfo` */
    function DockBody(props) {
      // Hooks cannot be conditional: without `useTabInfo` a stand-in answers null instead of changing the call order.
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
        // The panel is open, just parked elsewhere: every surface that asks panelStore (bridge, keymap, footer) must agree.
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
        // Same boundary as the overlay: a host shape we did not anticipate must not take DSH's own right sidebar down.
        h(PanelBoundary, null, h(Panel, { t: props?.t, host: "dock" })),
      );
    }

        /**
     * Third-party contract: `mountPanel(el)` fills the element and returns a handle; the panel inside behaves like the docked one (no scrim, no fixed frame, 100% of the container).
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

    /** Stop filling a container (the handle's own `unmount` is the usual way). @param {Element} [container] the element passed to `mountPanel` */
    function unmountPanel(container) {
      if (!container || dockTargetStore.getSnapshot() === container) dockTargetStore.set(null);
    }

    /** Draw the `mountPanel` target from the footer's tree. @param {any} props `t`, from the footer entry */
    function DockPortal(props) {
      const target = useSyncExternalStore(dockTargetStore.subscribe, dockTargetStore.getSnapshot, dockTargetStore.getSnapshot);
      if (!target) return null;
      const portal = getPortalFn();
      if (typeof portal !== "function") return null;
      return portal(h("div", { className: "se-dock", [DOCK_ATTR]: DOCK_TYPE_ID }, h(PanelBoundary, null, h(Panel, { t: props?.t, host: "dock" }))), target);
    }
