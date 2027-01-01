/**
 * One session's explorer state, as the buttons DSH renders outside the panel need it: those
 * surfaces know only a session id, so it is computed from the three sidecar documents, never
 * from the tree — there is no second "archived" or "in the bin" to drift from the panel's.
 */

import { FIXED_NODES } from "../constants.js";
import { normalizeShortcut } from "./shortcuts.js";

// Favorites / todos are shortcut containers: the shortcut *is* the membership, and its id is what
// un-favoriting has to delete.
/**
 * @param {Record<string, any> | null | undefined} shortcuts tree sidecar map
 * @param {string} id session id
 * @param {string} container id of the container node (f-favorites / f-todos)
 * @returns {string | null} the shortcut node id
 */
function membershipOf(shortcuts, id, container) {
  for (const [key, raw] of Object.entries(shortcuts ?? {})) {
    const shortcut = normalizeShortcut(raw, key);
    if (!shortcut || shortcut.kind !== "session") continue;
    if (shortcut.targetId !== id || shortcut.parent !== container) continue;
    return shortcut.id;
  }
  return null;
}

/**
 * Explorer state of one session: containers holding it, archived / trashed / subagent / running.
 *
 * @param {{ shortcuts?: Record<string, any> | null, trash?: { entries?: Record<string, unknown> } | null,
 *   sessions?: Array<{ id: string, archived?: boolean, trashed?: boolean, isSubagent?: boolean, running?: boolean }> | null }} documents
 * @param {string} id
 * @returns {{ id: string, favorite: boolean, todo: boolean, favoriteShortcut: string | null, todoShortcut: string | null, archived: boolean, trashed: boolean, subagent: boolean, running: boolean }}
 */
export function sessionStateOf(documents, id) {
  const session = (documents?.sessions ?? []).find((candidate) => candidate.id === id) ?? null;
  const favoriteShortcut = membershipOf(documents?.shortcuts, id, FIXED_NODES.favorites);
  const todoShortcut = membershipOf(documents?.shortcuts, id, FIXED_NODES.todos);
  // favoriteShortcut/todoShortcut: the strip's un-favorite deletes the shortcut, it does not write a flag.
  // trashed: bin record or DSH's settling flag; running is independent — trashing an open session is refused.
  return {
    id,
    favorite: favoriteShortcut !== null,
    todo: todoShortcut !== null,
    favoriteShortcut,
    todoShortcut,
    archived: session?.archived === true,
    trashed: Object.prototype.hasOwnProperty.call(documents?.trash?.entries ?? {}, id) || session?.trashed === true,
    subagent: session?.isSubagent === true,
    running: session?.running === true,
  };
}
