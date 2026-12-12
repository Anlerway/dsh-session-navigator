/**
 * The last session states the DSH page announced, kept because the rows exist
 * only in DSH's renderer: the cached snapshot outlives the command bus's
 * MAX_AGE_MS and a throttled background page. No history — a missing row is a gone badge.
 */

/**
 * Create the one-slot board.
 *
 * @param {{ now?: () => number }} [options] `now` is for tests; the timestamp is
 *   what lets a reader skip a snapshot it already applied.
 */
export function createStatusBoard(options = {}) {
  const now = typeof options.now === "function" ? options.now : Date.now;
  /** @type {Array<{ id: string, running: boolean, pending: string | null, completed: boolean }>} */
  let rows = [];
  let at = 0;

  return {
        /**
     * Record an already-normalised snapshot (normalizeStatusRows runs in the route).
     * @param {any} next
     * @returns {{ rows: Array<any>, at: number }}
     */
    set(next) {
      rows = Array.isArray(next) ? next : [];
      at = now();
      return { rows, at };
    },

    /** What was last announced, and when. `at` is 0 when nothing ever was. */
    snapshot() {
      return { rows, at };
    },

    /** When the last snapshot arrived; 0 while the board is empty. */
    get at() {
      return at;
    },

    /** Drop the snapshot (a data-directory migration, or a reset). */
    clear() {
      rows = [];
      at = 0;
    },
  };
}
