    // ── Live session updates (Host → this document) ──────────────────────
    /** DSH's own changes, pushed by the Host. `sessions-changed` arrives on the same bus as the window's
     * commands with `{ reason, reasons, refresh, structural, running }` (src/host/session-sync.js), and since
     * both documents mount the same Panel the channel lives at module scope: one subscription, many panels. */
    const liveSubscribers = new Set();

    /** @param {any} payload */
    function publishLiveUpdate(payload) {
      for (const listener of [...liveSubscribers]) {
        try {
          listener(payload);
        } catch {
          /* one broken panel must not stop the others */
        }
      }
    }

        /**
     * @param {(payload: any) => void} listener
     * @returns {() => void} unsubscribe
     */
    function subscribeLiveUpdates(listener) {
      liveSubscribers.add(listener);
      return () => {
        liveSubscribers.delete(listener);
      };
    }

    /** Re-stamp `running` on a bootstrap payload, keeping every other field: a badge flip must not cost a
     * filesystem walk, so rows are replaced rather than mutated (the list renders from identity) across
     * `sessions`, `trashed` and all three lists in `view`.
     * @param {any} data
     * @param {Set<string>} running
     * @returns {any} */
    function withRunning(data, running) {
      if (!data || !(running instanceof Set)) return data;
      const patch = (session) =>
        session && session.running !== running.has(session.id) ? { ...session, running: running.has(session.id) } : session;
      // Identity is preserved when nothing flipped, so an unrelated status event costs no render.
      const patchList = (list) => {
        if (!Array.isArray(list)) return list;
        let changed = false;
        const mapped = list.map((session) => {
          const patched = patch(session);
          if (patched !== session) changed = true;
          return patched;
        });
        return changed ? mapped : list;
      };
      const sessions = patchList(data.sessions);
      const trashed = patchList(data.trashed);
      let view = data.view;
      if (view) {
        const patched = { ...view };
        for (const key of ["sessions", "live", "trashed"]) patched[key] = patchList(view[key]);
        const changed = patched.sessions !== view.sessions || patched.live !== view.live || patched.trashed !== view.trashed;
        if (changed) view = patched;
      }
      if (sessions === data.sessions && trashed === data.trashed && view === data.view) return data;
      return { ...data, sessions, trashed, view };
    }

    /** Make DSH's own sidebar converge after a write DSH did not perform: the plugin edits payloads behind
     * DSH's back, so it emits nothing and a trashed, restored or moved row lingers until a restart.
     * @param {{ removed?: string[] }} [options] ids a trash write took out (see {@link applyDshRemovals}) */
    async function refreshDshViews(options = {}) {
      const removed = Array.isArray(options.removed) ? options.removed : [];
      // `sessions.refresh()` (`ClientSessions.refresh` → `refreshList`) is the only official pull a client
      // plugin has, and it repeats (projection checkpoint); grouping is pushed. Module scope, not the panel's,
      // because the row and header menus delete too — and a delete gets an exact answer, never a re-pull.
      if (removed.length > 0 && applyDshRemovals(removed)) return;
      const pull = async () => {
        const sessions = serviceOf("sessions");
        const refresh = serviceProperty("sessions", "refresh");
        // A rejected pull is DSH's own business (offline transport, superseded generation); the write landed.
        await Promise.resolve(typeof refresh === "function" ? refresh.call(sessions) : undefined).catch(() => {});
      };
      await pull();
      setTimeout(() => {
        void pull();
      }, 250);
      setTimeout(() => {
        void pull();
      }, 900);
    }

    /** Apply DSH's own per-session removal frames instead of pulling its list: a delete must not become a
     * baseline pull — `refresh()` merges a **new baseline** and drops every identity it does not name, such as
     * the placeholder of a session being created.
     * @param {string[]} ids
     * @returns {boolean} */
    function applyDshRemovals(ids) {
      if (windowHost()) return false;
      const sessions = serviceOf("sessions");
      // `sessions` is optional, so on 0.3.0 it arrives as a guard: reading a method throws, and
      // `typeof sessions?.x` does not protect us — `serviceProperty` is the read that answers null.
      const handleSessionRemoved = serviceProperty("sessions", "handleSessionRemoved");
      if (typeof handleSessionRemoved !== "function") return false;
      const removed = new Set();
      let applied = false;
      for (const id of Array.isArray(ids) ? ids : []) {
        if (typeof id !== "string" || !id) continue;
        try {
          handleSessionRemoved.call(sessions, id);
          removed.add(id);
          applied = true;
        } catch {
          /* a refusing frame leaves the row to the next baseline pull */
        }
      }
      // The row is half the job: a main view holding the dead id turns the next click into "session invalid".
      if (applied) dropRemovedMainView(removed);
      return applied;
    }

    /** Let go of the main view when the session it showed has just left: `uiWorkspace.archiveSession` calls
     * `clearMain` for the same reason (`uiworkspace/lib/client.js:1544-1547`) — navigation must never start
     * from an id DSH cannot retain.
     * @param {Set<string>} removed
     * @returns {boolean} */
    function dropRemovedMainView(removed) {
      const uiWorkspace = serviceOf("uiWorkspace");
      if (typeof uiWorkspace?.clearMain !== "function") return false;
      let current;
      try {
        current = uiWorkspace.mainReference?.sessionId ?? uiWorkspace.selection?.getSnapshot?.()?.sessionId;
      } catch {
        current = undefined;
      }
      if (typeof current !== "string" || !removed.has(current)) return false;
      try {
        uiWorkspace.clearMain();
        return true;
      } catch {
        /* a refusing view belongs to DSH's own archive path, not here */
        return false;
      }
    }

    /** The sessions a trash write actually took out of DSH's tree: `/trash` answers the ids it moved
     * (`trashed`) and the refused ones (`skipped`), and only the first list left DSH's store — a write that
     * threw never reaches here. A purge (including empty) reports what it really removed as `purged`; official
     * cases especially need that answer because DSH itself performed the deletion.
     * @param {string} path
     * @param {any} body
     * @param {any} result
     * @returns {string[]} */
    function removedIdsOf(path, body, result) {
      if (path === "/purge" || path === "/trash/empty") {
        return (Array.isArray(result?.purged) ? result.purged : []).filter((id) => typeof id === "string" && id);
      }
      if (path !== "/trash") return [];
      if (Array.isArray(result?.trashed)) return result.trashed.filter((id) => typeof id === "string" && id);
      const skipped = new Set(Array.isArray(result?.skipped) ? result.skipped : []);
      return (Array.isArray(body?.ids) ? body.ids : []).filter((id) => typeof id === "string" && id && !skipped.has(id));
    }

    /** Whether this document is able to ask DSH for a fresh session list: only the document DSH rendered owns
     * a `sessions` service worth calling — the window's shim answers `refresh` with an empty function, so
     * "is there a refresh?" would say yes and do nothing, leaving DSH's sidebar stale. @returns {boolean} */
    function canRefreshDsh() {
      if (windowHost()) return false;
      return typeof serviceProperty("sessions", "refresh") === "function";
    }

    /** Ask the Host to hand a command to the DSH page. Fire-and-forget, like every bridge command: the write
     * that prompted it already landed, and a lost command costs a stale sidebar until the next one.
     * @param {string} kind
     * @param {any} [payload] */
    function sendBridgeCommand(kind, payload) {
      try {
        return fetch(API + "/bridge/commands", {
          method: "POST",
          credentials: "same-origin",
          headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ kind, payload: payload ?? {} }),
        }).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    }

    /** Make DSH's own session list catch up after a write this document made: the panel can pull the baseline,
     * a detached window cannot (shim stub) and a BroadcastChannel does not leave the process, so the ask
     * travels through the Host bridge.
     * @param {{ removed?: string[] }} [options]
     * @returns {Promise<void>} */
    function requestDshRefresh(options = {}) {
      const removed = Array.isArray(options.removed) ? options.removed.filter((id) => typeof id === "string" && id) : [];
      if (canRefreshDsh()) return refreshDshViews({ removed });
      void sendBridgeCommand("refresh", removed.length > 0 ? { removed } : {});
      return Promise.resolve();
    }

    /** A trash / restore write, followed by DSH's own pull: the bin moves payloads between this plugin and the
     * store and DSH never hears of it (no `session/disposed`), so its sidebar would keep the old row.
     * @param {"POST" | "DELETE"} method
     * @param {string} path
     * @param {any} [body]
     * @param {{ ifMatch?: boolean }} [options] */
    async function binWrite(method, path, body, options) {
      const result = await apiSend(method, path, body, options);
      await requestDshRefresh({ removed: removedIdsOf(path, body, result) });
      return result;
    }

    // ── Overlay host ──────────────────────────────────────────────────────
    // The sidebar has `overflow: hidden`, so the panel renders into a fixed layer on <body>. 900 sits *below*
    // DSH's 1000 dialog tier on purpose: a panel above it would paint its mask over the question it just asked.
    // Everything the panel draws lives inside this one stacking context, so the order holds either way.
    let overlayRootElement = null;
    function getOverlayRoot() {
      if (typeof document === "undefined" || !document.body) return null;
      const alive = overlayRootElement && document.body.contains?.(overlayRootElement);
      let element = alive ? overlayRootElement : document.getElementById("dsh-session-navigator-overlay-root");
      if (!element) {
        element = document.createElement("div");
        element.id = "dsh-session-navigator-overlay-root";
        Object.assign(element.style, {
          position: "fixed",
          inset: "0",
          zIndex: "900",
          pointerEvents: "none",
          overflow: "visible",
        });
        document.body.appendChild(element);
      }
      overlayRootElement = element;
      return overlayRootElement;
    }

    /** Resolve `createPortal` defensively: the shared `react` is a thin re-export that carries the hooks but
     * not always the DOM renderer, and `react-dom` is not guaranteed resolvable for a plugin. Every known
     * source is tried; if none resolves, rendering in place still works but is clipped by `overflow: hidden`. */
    let cachedCreatePortal;
    function getPortalFn() {
      if (cachedCreatePortal !== undefined) return cachedCreatePortal;
      const candidates = [];
      if (typeof React.createPortal === "function") candidates.push(React.createPortal);
      if (typeof window !== "undefined") {
        if (typeof window.__smReactDOM?.createPortal === "function") candidates.push(window.__smReactDOM.createPortal);
        if (typeof window.ReactDOM?.createPortal === "function") candidates.push(window.ReactDOM.createPortal);
        if (typeof window.React?.createPortal === "function") candidates.push(window.React.createPortal);
      }
      if (typeof require === "function") {
        for (const id of ["react-dom", "react-dom/client"]) {
          try {
            const dom = require(id);
            if (typeof dom?.createPortal === "function") {
              candidates.push(dom.createPortal);
              break;
            }
          } catch {
            /* not resolvable for this plugin — try the next source */
          }
        }
      }
      cachedCreatePortal = candidates[0] ?? null;
      return cachedCreatePortal;
    }

    let ballRootElement = null;
    // The ball cannot live in the panel's overlay root: that layer is click-through (`pointer-events: none`)
    // at 900 so the panel never steals presses, and it cannot beat DSH's dialogs from inside a 900 context.
    // So the ball gets its own fixed layer at the tier dsh-pet uses (2147483000); the layer stays
    // click-through and the ball is the one element that sets pointer-events: auto.
    function getBallRoot() {
      if (typeof document === "undefined" || !document.body) return null;
      const alive = ballRootElement && document.body.contains?.(ballRootElement);
      let element = alive ? ballRootElement : document.getElementById("dsh-session-navigator-ball-root");
      if (!element) {
        element = document.createElement("div");
        element.id = "dsh-session-navigator-ball-root";
        Object.assign(element.style, {
          position: "fixed",
          inset: "0",
          zIndex: "2147483000",
          pointerEvents: "none",
          overflow: "visible",
        });
        document.body.appendChild(element);
      }
      ballRootElement = element;
      return ballRootElement;
    }

    function portalBall(node) {
      const root = getBallRoot();
      const createPortal = getPortalFn();
      if (!root || typeof createPortal !== "function") return node;
      return createPortal(node, root);
    }

    function portal(node) {
      const root = getOverlayRoot();
      const createPortal = getPortalFn();
      if (!root || typeof createPortal !== "function") return node;
      return createPortal(node, root);
    }

    /** Portal a fragment into the overlay root: the panel is two siblings — scrim and shell — and the scrim
     * paints *behind* the shell without being inside it, which one fragment keeps while using a single portal.
     * @param {any[]} children
     * @returns {any} */
    function portalFragment(children) {
      const root = getOverlayRoot();
      const createPortal = getPortalFn();
      if (!root || typeof createPortal !== "function") {
        return h(React.Fragment, null, ...children);
      }
      return createPortal(h(React.Fragment, null, ...children), root);
    }

    // ── DSH's own dialog primitives ───────────────────────────────────────
    /** The app's dialog kit, when this host ships it: a question drawn by DSH brings what a lookalike cannot —
     * mask, focus trap, Escape handling, stacking over this panel. `require` resolves the shim table's
     * `@deepseek-ai/dsh-client-ui-primitives`; cached either way. @returns {any | null} the kit, or null */
    let cachedPrimitives;
    function dshPrimitives() {
      if (cachedPrimitives !== undefined) return cachedPrimitives;
      cachedPrimitives = null;
      if (typeof require === "function") {
        try {
          const kit = require("@deepseek-ai/dsh-client-ui-primitives");
          if (kit && typeof kit.Modal === "function") cachedPrimitives = kit;
        } catch {
          /* no primitives for this plugin: the local layer draws the dialog */
        }
      }
      return cachedPrimitives;
    }
