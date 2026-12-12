/**
 * The bridge between the floating panel and the detached window: two processes
 * that share no globals, only this Host's in-memory ring buffer. Fire-and-forget
 * by design — an unheard command is dropped, and nothing survives a restart.
 */

import { normalizeLang } from "../lang.js";

/** How many commands to keep. Beyond this the oldest are dropped. */
const CAPACITY = 64;

/** A command's lifetime: a stale "open" would move the user's view unasked. */
const MAX_AGE_MS = 30_000;

/** Cap on open SSE connections: the panel reconnects on its own, so one that never closed would pile up. */
const MAX_LISTENERS = 32;

/**
 * @typedef {object} BridgeCommand
 * @property {number} seq strictly increasing, the consumer's cursor
 * @property {string} kind
 * @property {any} payload
 * @property {number} createdAt
 */

/**
 * Create the in-memory command bus.
 *
 * @param {{ now?: () => number, capacity?: number }} [options]
 */
export function createBridge(options = {}) {
  const now = () => (typeof options.now === "function" ? options.now() : Date.now());
  const capacity = Number.isFinite(options.capacity) && options.capacity > 0 ? options.capacity : CAPACITY;
  /** @type {BridgeCommand[]} */
  let commands = [];
  let seq = 0;
  /** @type {Set<(command: BridgeCommand) => void>} */
  const listeners = new Set();

    /**
   * Payload is not validated here: a dumb bus is what lets a newer panel talk to an older window.
   * @param {string} kind
   * @param {any} [payload]
   * @returns {BridgeCommand}
   */
  function publish(kind, payload) {
    const command = { seq: ++seq, kind: String(kind), payload: payload ?? null, createdAt: now() };
    commands.push(command);
    if (commands.length > capacity) commands = commands.slice(commands.length - capacity);
    for (const listener of [...listeners]) {
      try {
        listener(command);
      } catch {
        /* one broken subscriber must not stop the others */
      }
    }
    return command;
  }

    /**
   * A cursor older than the buffer yields everything still held; replaying what survives beats nothing.
   * @param {number} since
   * @returns {BridgeCommand[]}
   */
  function since(cursor) {
    const from = Number.isFinite(cursor) ? cursor : 0;
    const cutoff = now() - MAX_AGE_MS;
    return commands.filter((command) => command.seq > from && command.createdAt >= cutoff);
  }

    /**
   * @param {(command: BridgeCommand) => void} listener
   * @returns {(() => void) | null} unsubscribe, or null when the bus is full
   */
  function subscribe(listener) {
    if (listeners.size >= MAX_LISTENERS) return null;
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    publish,
    since,
    subscribe,
    /** Listeners currently attached, so the route can refuse early. */
    get listeners() {
      return listeners.size;
    },
    /** The newest sequence number; 0 when nothing has ever been published. */
    get cursor() {
      return seq;
    },
    /** Drop everything (tests, and a data-directory migration). */
    clear() {
      commands = [];
      seq = 0;
    },
    get size() {
      return commands.length;
    },
  };
}

/**
 * Kinds a detached window may send; anything else is refused by the route.
 *
 * `lang-changed` has no click behind it: the window's dictionary is fixed in its
 * URL, so a language switch must be delivered for the window to reload.
 * `session-status` carries row states announced by whichever document owns
 * `uiSession` (the window's shim stubs it out); `status-request` is that cache's
 * on-demand entry, so a closed window learns changed states without a full beat.
 */
export const WINDOW_COMMANDS = Object.freeze([
  "open-session",
  "new-session",
  "reveal",
  "refresh",
  "open-settings",
  "lang-changed",
  "session-status",
  "status-request",
]);

/** How many session rows one announcement may carry. Matches the client's cap. */
const STATUS_ROW_LIMIT = 500;

/** The pending kinds a status row may name; anything else means "not waiting". */
const PENDING_KINDS = new Set(["approval", "plan-review", "question"]);

/**
 * Coerce status rows into the shape both documents trust. A malformed row is
 * dropped rather than repaired: the other surface draws its badge from it, and a
 * wrong badge ("waiting for approval" on an idle session) is worse than none.
 *
 * @param {any} rows
 * @returns {Array<{ id: string, running: boolean, pending: string | null, completed: boolean }>}
 */
export function normalizeStatusRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const id = typeof row.id === "string" ? row.id.slice(0, 200) : "";
    if (!id) continue;
    const pending = PENDING_KINDS.has(row.pending) ? row.pending : null;
    const running = row.running === true;
    const completed = row.completed === true;
    if (!running && !pending && !completed) continue;
    out.push({ id, running, pending, completed });
    if (out.length >= STATUS_ROW_LIMIT) break;
  }
  return out;
}

/**
 * @param {any} body
 * @returns {{ kind: string, payload: any }}
 */
export function normalizeCommand(body) {
  const kind = typeof body?.kind === "string" ? body.kind : "";
  if (!WINDOW_COMMANDS.includes(kind)) {
    const error = new Error(`unsupported bridge command: ${kind || "(none)"}`);
    error.code = "bad-request";
    throw error;
  }
  const raw = body?.payload && typeof body.payload === "object" ? body.payload : {};
  /** @type {Record<string, any>} */
  const payload = {};
  for (const key of ["sessionId", "workspaceId", "scope"]) {
    if (typeof raw[key] === "string" && raw[key] !== "") payload[key] = raw[key].slice(0, 200);
  }
  // A language is an enum, not free text: anything else is dropped rather than
  // forwarded, so a window never reloads into an unknown dictionary (src/lang.js).
  if (kind === "lang-changed") {
    const lang = normalizeLang(raw.lang);
    if (lang) payload.lang = lang;
  }
  // Session states are rows, not free-form data: the route rebuilds the array.
  if (kind === "session-status") payload.rows = normalizeStatusRows(raw.rows);
  return { kind, payload };
}
