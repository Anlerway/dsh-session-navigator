// routes group bridge (4 routes)
import { WINDOW_COMMANDS, normalizeCommand } from "../host/bridge.js";

export const bridgeRoutes = {

  /** The write end of the bridge: one command from the detached window. No auth beyond the helper token the preload attaches, because no data rides the bus, only actions such as the user pressing open, and consumers still go through the ordinary routes and their validation. */
  "POST /bridge/commands": async (api, req) => {
    const command = normalizeCommand(req.body ?? {});
    // My write landed, read again: the sender is a document that cannot reach DSH (the detached window runs in its own process), so the state the DSH page is about to read must be refreshed here, even if the event asking it to read is still queued.
    if (command.kind === "refresh") {
      try {
        api.reader.invalidate();
      } catch {
        /* a cache that refuses to drop is not a reason to drop the command */
      }
    }
    // A snapshot is not an event: the newest one is the fact, and a window that asks late still needs it even after the bus forgot it (MAX_AGE_MS).
    const board = api.statusBoard;
    const at = board && command.kind === "session-status" ? board.set(command.payload.rows).at : 0;
    const published = api.bridge.publish(command.kind, at ? { ...command.payload, at } : command.payload);
    // The question is answered from this cache alone and never wakes the page: a window asks on mount and on return to the foreground, and by then the bus may have forgotten the announcement.
    if (board && command.kind === "status-request") {
      const last = board.snapshot();
      if (last.at > 0) api.bridge.publish("session-status", { rows: last.rows, at: last.at });
    }
    // How many documents were listening when it was published; the window counts itself, so 1 means nobody but me, which is how it can say already sent instead of opened in the DSH window when DSH is not running at all.
    return { seq: published.seq, kind: published.kind, listeners: api.bridge.listeners };
  },

  /** The read end of the cache: the last session state the page announced. The window pulls this on a timer, because a push can be late (a throttled background document sends its announcement minutes later and the badge looks stuck), and a timestamped snapshot turns how late into a comparison the reader makes for itself. `at` is the announcement's time, not this response's time: a reader that already applied a newer snapshot must not go backwards. */
  "GET /bridge/status": async (api) => {
    const board = api.statusBoard;
    const last = board ? board.snapshot() : { rows: [], at: 0 };
    return { rows: last.rows, at: last.at, cursor: api.bridge.cursor };
  },

  /** The second read end of the bridge: polling, for documents that cannot hold a stream open. A stream is the right default (push, one connection, no wake-ups) but also the fragile half (a buffering proxy, a throttled background document, a peer that believes the connection is alive and the other end closed it); a failed poll shows up as an error and the next tick asks again, so both documents run polling and the stream side by side and dedupe by `seq`.
   * @param {any} api
   * @param {any} req
   * @param {any} res
   * @param {URLSearchParams} query */
  "GET /bridge/poll": async (api, req, res, query) => {
    const cursor = Number(query?.get("since") ?? 0);
    return { cursor: api.bridge.cursor, commands: api.bridge.since(Number.isFinite(cursor) ? cursor : 0) };
  },

  /** The read end of the bridge, for the panel: SSE instead of polling, because the panel is closed most of the time and a command only matters if it lands now. `since` lets a reconnecting panel skip what already ran. */
  "GET /bridge/events": async (api, req, res, query) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const write = (event, data, id) => {
      try {
        const frame = id === undefined ? `event: ${event}\ndata: ${JSON.stringify(data)}\n\n` : `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        // false means the socket buffer is full: end the stream instead of letting it grow, the panel reconnects with `Last-Event-ID` and resumes from the last frame it really received.
        return res.write(frame);
      } catch {
        /* the panel went away; the close handler cleans up */
        return false;
      }
    };

    // `Last-Event-ID` is what EventSource sends on reconnect and the query parameter is the cursor of the first connection; the header wins, so a reconnect does not replay frames that already ran.
    const lastEventId = Number(req.headers?.["last-event-id"]);
    const since = Number.isFinite(lastEventId) && lastEventId > 0 ? lastEventId : Number(query?.get("since") ?? 0);
    write("ready", { cursor: api.bridge.cursor, kinds: WINDOW_COMMANDS });

    /** @type {{ closed: boolean }} */
    const state = { closed: false };
    /** @type {NodeJS.Timeout | null} */
    let keepAlive = null;
    const unsubscribe = api.bridge.subscribe((command) => {
      if (state.closed) return;
      if (write("command", command, command.seq) === false) close();
    });
    if (!unsubscribe) {
      // The bus is full: refuse before replaying, so a reconnect storm does not stack onto a response that is already stuck.
      res.statusCode = 503;
      res.end();
      return undefined;
    }

    for (const command of api.bridge.since(since)) {
      if (write("command", command, command.seq) === false) {
        close();
        return undefined;
      }
    }

    keepAlive = setInterval(() => {
      try {
        res.write(": keep-alive\n\n");
      } catch {
        /* handled by close */
      }
    }, 15_000);
    keepAlive.unref?.();

    function close() {
      if (state.closed) return;
      state.closed = true;
      if (keepAlive) clearInterval(keepAlive);
      unsubscribe();
      try {
        res.end();
      } catch {
        /* already ended */
      }
    }
    req.on("close", close);
    req.on("aborted", close);
    return undefined;
  },
};
