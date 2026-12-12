    // ── Style installation ─────────────────────────────────────────────────
    function installStyle() {
      if (typeof document === "undefined") return;
      let element = document.querySelector(`style[data-plugin-css="${CSS_ID}"]`);
      if (!element) {
        element = document.createElement("style");
        element.setAttribute("data-plugin-css", CSS_ID);
        document.head.appendChild(element);
      }
      if (element.textContent !== CSS) element.textContent = CSS;
    }

        /**
     * Which sidecar a write touches, and so which revision it must cite: three stores, three counters, and the wrong number either loses a real conflict or invents a fake one.
     * @param {string} path
     * @returns {"tree" | "annotations" | "settings" | null}
     */
    function storeOf(path) {
      if (typeof path !== "string") return null;
      if (path.startsWith("/settings")) return "settings";
      if (path.startsWith("/tags") || path.startsWith("/annotations")) return "annotations";
      if (path.startsWith("/datadir")) return null;
      // AI fields keep their own sidecar and revision; citing the tree's would draw revision-conflict on a document nobody touched.
      if (path.startsWith("/summar")) return null;
      return "tree";
    }

    /** The revision this window is looking at, per store: the host rejects a stale `If-Match` with `revision-conflict`, so the second of two windows is told to reload instead of overwriting a change it never saw. Refreshed on every bootstrap and after every write, or this panel's own write would look like a concurrent edit. */
    const revisions = { tree: null, annotations: null, settings: null };

    function revisionOf(path) {
      const store = storeOf(path);
      const value = store ? revisions[store] : null;
      return Number.isFinite(value) ? value : null;
    }

    // ── Other documents ────────────────────────────────────────────────────
    /** Both documents read the same library, and neither DSH nor the host announces a panel write, so BroadcastChannel carries what the other side cannot derive: `refresh` (a write landed, re-read) and `status` (session states only the window with `uiSession` can see — the detached window has none and could never say waiting-for-answer). Per-origin, never delivered to the poster: peers hear it, the writer does not reload its own write. */
    const peerChannel = (() => {
      try {
        if (typeof BroadcastChannel !== "function") return null;
        const channel = new BroadcastChannel("dsh-session-navigator");
        // Node hands back a channel with a live handle; a render smoke test importing this file would never exit while it is open.
        channel.unref?.();
        return channel;
      } catch {
        return null;
      }
    })();
    /** @type {Set<(message: any) => void>} */
    const peerListeners = new Set();
    /** Session states as another document last reported them. */
    const peerStatus = new Map();
    let peerStatusVersion = 0;
    /** When the newest applied snapshot was announced (`at` from the Host); two readers (the push stream and the pull of the Host's cache) can overtake each other, and an older answer replacing the newer one makes a badge blink away again. */
    let peerStatusAt = 0;
    const peerStatusListeners = new Set();

    function publishPeer(message) {
      try {
        peerChannel?.postMessage(message);
      } catch {
        /* a channel closed during teardown is not an error worth surfacing */
      }
    }

    function subscribePeer(listener) {
      peerListeners.add(listener);
      return () => peerListeners.delete(listener);
    }

    function subscribePeerStatus(listener) {
      peerStatusListeners.add(listener);
      return () => peerStatusListeners.delete(listener);
    }

    function readPeerStatus() {
      return peerStatusVersion;
    }

    /** How long an answered question keeps its badge: answering and the turn really ending are two pieces of news on two channels, and drawn as they arrive a row would walk waiting-for-answer → running → idle in one glance. 200 ms outlasts the gap between two announcements of the same turn; more starts to read as lag. */
    const PENDING_LINGER_MS = 200;

    /** id → { kind, until }: questions answered less than PENDING_LINGER_MS ago. */
    const pendingLinger = new Map();

        /**
     * Adopt the rows another document published; they are shaped like DSH's own `sessionStatus` entries, so `withDshStatus` reads either source without knowing which.
     * @param {Array<{id: string, running?: boolean, pending?: string, completed?: boolean}>} rows
     * @param {number} [at] when the announcing document took the snapshot; an older one is dropped, since two carriers deliver the same rows in either order
     * @returns {boolean} whether the rows were applied
     */
    function applyPeerStatus(rows, at) {
      const stamp = Number(at);
      if (Number.isFinite(stamp) && stamp > 0) {
        if (stamp < peerStatusAt) return false;
        peerStatusAt = stamp;
      }
      const now = Date.now();
      const next = new Map();
      for (const row of rows) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (!id) continue;
        next.set(id, {
          running: row.running === true,
          pendingInteraction: typeof row.pending === "string" && row.pending ? row.pending : null,
          completionUnread: row.completed === true,
        });
      }
      // A question missing from the new snapshot was answered; hold it until the linger ends so the badge outlives the announcement.
      for (const [id, previous] of peerStatus) {
        if (!previous.pendingInteraction) continue;
        const fresh = next.get(id) ?? null;
        if (fresh && fresh.pendingInteraction === previous.pendingInteraction) continue;
        pendingLinger.set(id, { kind: previous.pendingInteraction, until: now + PENDING_LINGER_MS });
      }
      for (const [id, held] of pendingLinger) {
        if (held.until <= now) pendingLinger.delete(id);
      }
      peerStatus.clear();
      for (const [id, entry] of next) peerStatus.set(id, entry);
      peerStatusVersion += 1;
      for (const listener of peerStatusListeners) listener();
      return true;
    }

    /** How many session rows one status announcement may carry. */
    const STATUS_ROW_LIMIT = 500;

    /** How often a document re-reads states it already knows: not a poll for news (`publishStatusSnapshot` compares and stays silent, so it costs one projection), but the observable does not fire for every transition the badge depends on, and a missed one left the badge stuck on idle until something repainted. */
    const STATUS_TICK_MS = 1000;

    /** How often the window pulls the Host's cached snapshot; not gated on visibility, because the window is meant to be read later and a background page is exactly where the push is late. One loopback GET per second against an in-memory snapshot is cheaper than the staleness it removes. */
    const STATUS_PULL_MS = 1000;

    /** The states this document last announced, so a late document can ask for them: the panel only announces changes, and a window opened while a session already waits cannot learn it from a broadcast that predates it. @type {Array<{ id: string, running: boolean, pending: string | null, completed: boolean }> | null} */
    let latestStatusRows = null;

    /** The last announced snapshot, as JSON, so a repaint is not news. */
    let latestStatusKey = "";

        /**
     * Project DSH's status snapshot into rows the bridge can carry; an idle session is left out, and since the receiver rebuilds its map from the list, a session that stops waiting falls out of the next snapshot instead of needing a tombstone.
     * @param {Map<string, { running?: boolean, pendingInteraction?: unknown, completionUnread?: boolean }> | null | undefined} snapshot
     * @returns {Array<{ id: string, running: boolean, pending: string | null, completed: boolean }>}
     */
    function statusRowsOf(snapshot) {
      const rows = [];
      if (!(snapshot instanceof Map)) return rows;
      snapshot.forEach((entry, id) => {
        const key = typeof id === "string" ? id : String(id ?? "");
        if (!key) return;
        const pending = pendingKindOf(entry?.pendingInteraction);
        const running = entry?.running === true;
        const completed = entry?.completionUnread === true;
        if (!running && !pending && !completed) return;
        if (rows.length >= STATUS_ROW_LIMIT) return;
        rows.push({ id: key.slice(0, 200), running, pending, completed });
      });
      return rows;
    }

        /**
     * Announce this document's session states: BroadcastChannel reaches same-process peers but never leaves the process, so `session-status` also goes over the Host's command stream, where the detached window (its own Electron process, `uiSession` stubbed) reads it. Only the document owning `uiSession` calls this, or the window would echo back what it was just told.
     * @param {Array<object>} [rows] a newer snapshot, when the caller has one
     * @param {boolean} [force] answer even when the snapshot is the one last sent
     * @returns {boolean} whether anything was announced
     */
    function publishStatusSnapshot(rows, force = false) {
      if (Array.isArray(rows)) latestStatusRows = rows;
      if (!Array.isArray(latestStatusRows)) return false;
      // The bus holds 64 commands for 30 s: a repaint that changed nothing must not push a real "open session" out of that window. A forced answer is not a repaint.
      const key = JSON.stringify(latestStatusRows);
      if (!force && key === latestStatusKey) return false;
      latestStatusKey = key;
      publishPeer({ kind: "status", rows: latestStatusRows });
      if (!windowHost()) void sendBridgeCommand("session-status", { rows: latestStatusRows });
      return true;
    }

    if (peerChannel) {
      peerChannel.onmessage = (event) => {
        const message = event?.data;
        if (!message || typeof message !== "object") return;
        if (message.kind === "status" && Array.isArray(message.rows)) applyPeerStatus(message.rows);
        // A write from a window that cannot reach DSH: this side does it. A delete carries the ids it moved, so DSH's own removal frame is applied instead of pulling a baseline.
        if (message.kind === "refresh" && canRefreshDsh()) {
          const removed = Array.isArray(message.removed) ? message.removed : [];
          if (removed.length > 0) applyDshRemovals(removed);
          else if (message.needsDsh === true) void refreshDshViews();
        }
        for (const listener of peerListeners) {
          try {
            listener(message);
          } catch {
            /* one listener failing must not starve the others */
          }
        }
      };
    }
