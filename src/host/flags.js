/**
 * Favorites / To-do are shortcut containers (tree-derived, src/sources/reader.js); only
 * the legacy `favorite` / `todo` booleans in `annotations.v1.json` are read here,
 * migrated one way on start: shortcut first, then the flag is cleared.
 */

import { FIXED_NODES } from "../constants.js";
import { normalizeAnnotation } from "../domain/annotations.js";
import { SHORTCUT_NODE_PREFIX } from "../domain/shortcuts.js";

/** Give one session a shortcut in `container` unless it already has one; not `createShortcut`, which validates against a built tree and would fail on a stale flag.
 * @param {{ shortcuts?: Record<string, any> }} draft
 * @param {string} container
 * @param {string} targetId
 * @param {() => string} newId
 * @returns {{ id: string, created: boolean }}
 */
function ensureShortcut(draft, container, targetId, newId) {
  const shortcuts = draft.shortcuts ?? (draft.shortcuts = {});
  for (const [id, entry] of Object.entries(shortcuts)) {
    if (!entry || entry.kind !== "session" || entry.targetId !== targetId) continue;
    if ((entry.parent ?? FIXED_NODES.favorites) === container) return { id, created: false };
  }
  // Append: migrated rows keep flag order, after any hand-made shortcut.
  const siblings = Object.values(shortcuts).filter((entry) => (entry?.parent ?? FIXED_NODES.root) === container);
  const id = SHORTCUT_NODE_PREFIX + newId();
  shortcuts[id] = {
    id,
    kind: "session",
    targetId,
    parent: container,
    order: siblings.length,
    label: null,
    createdAt: Date.now(),
  };
  return { id, created: true };
}

/**
 * Move every Favorites / To-do flag into a shortcut, then clear the flag.
 *
 * @param {any} api
 * @param {() => string} newId id factory (the same one folders and shortcuts use)
 * @returns {Promise<{ moved: number, created: number }>} sessions migrated,
 *   shortcuts created; a session in both containers counts once and twice.
 */
export async function migrateFlagsToShortcuts(api, newId) {
  const annotations = await api.documents.annotations.read();
  const entries = annotations?.sessions ?? {};
  /** @type {Array<{ id: string, favorite: boolean, todo: boolean }>} */
  const flagged = [];
  for (const [id, entry] of Object.entries(entries)) {
    const state = normalizeAnnotation(entry);
    if (!state.favorite && !state.todo) continue;
    flagged.push({ id, favorite: state.favorite, todo: state.todo });
  }
  if (flagged.length === 0) return { moved: 0, created: 0 };

  let created = 0;
  await api.documents.tree.mutate((draft) => {
    for (const item of flagged) {
      if (item.favorite && ensureShortcut(draft, FIXED_NODES.favorites, item.id, newId).created) created += 1;
      if (item.todo && ensureShortcut(draft, FIXED_NODES.todos, item.id, newId).created) created += 1;
    }
  });

  await api.documents.annotations.mutate((draft) => {
    // Clearing is a delete, not a patch: a rewritten `false` would read as
    // "explicitly not favorited" forever, and `patchAnnotation` no longer carries the flags.
    for (const item of flagged) {
      const entry = draft.sessions?.[item.id];
      if (!entry) continue;
      delete entry.favorite;
      delete entry.todo;
      const rest = normalizeAnnotation(entry);
      if (rest.tags.length === 0 && rest.note === "") {
        delete draft.sessions[item.id];
        continue;
      }
      entry.updatedAt = Date.now();
    }
  });

  return { moved: flagged.length, created };
}
