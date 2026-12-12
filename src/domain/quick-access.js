/**
 * Quick access: the strip of container buttons above the directory. The whole strip is **one sequence**
 * (`{ nodeId: sequence }`, larger first), so dropping a folder in and reordering buttons are the same write:
 * the client always submits the full order. Kept apart from `pins`, which orders within a container.
 */

import { FOLDER_NODE_PREFIX } from "./tree.js";

/** The workspace node ids look like `w-<native id>`; nothing else uses the prefix. */
export const WORKSPACE_NODE_PREFIX = "w-";

/**
 * May this node be a bookmark at all? Only a real container — an existing folder or a workspace. Views, the
 * favorites / todos strips and shortcuts are not places.
 *
 * @param {{ folders?: Record<string, any> }} draft
 * @param {unknown} id
 * @returns {boolean}
 */
export function isBookmarkable(draft, id) {
  if (typeof id !== "string" || id === "") return false;
  if (id.startsWith(WORKSPACE_NODE_PREFIX)) return id.length > WORKSPACE_NODE_PREFIX.length;
  if (!id.startsWith(FOLDER_NODE_PREFIX)) return false;
  return Boolean(draft?.folders?.[id]);
}

/**
 * Write the strip in the given order; ids missing from `ids` are removed and new ones added —
 * "here is the order now" is one sentence, which is also how a stale row gets cleaned up.
 * Non-bookmarkable ids are skipped, not rejected: a stale row in a drag gesture must not
 * fail the whole drop.
 *
 * @param {{ quickAccess?: Record<string, number>, folders?: Record<string, any> }} draft
 * @param {string[]} ids in display order, first row first
 * @param {number} [now]
 * @returns {{ order: string[], skipped: string[] }}
 */
export function applyQuickAccessOrder(draft, ids, now = Date.now()) {
  draft.quickAccess ??= {};
  // "The list is the whole strip" only holds for a list: a body that is not one (null, an
  // object, a single id) would read as "the strip is empty" and wipe every bookmark.
  if (!Array.isArray(ids)) {
    const kept = Object.keys(draft.quickAccess).sort((a, b) => draft.quickAccess[b] - draft.quickAccess[a]);
    return { order: kept, skipped: [] };
  }
  const wanted = new Set(ids.filter((id) => typeof id === "string"));
  for (const id of Object.keys(draft.quickAccess)) {
    // A stored row goes when the list no longer names it, or when it is no longer an
    // openable container (a folder deleted by an older build left the entry behind).
    if (!wanted.has(id) || !isBookmarkable(draft, id)) delete draft.quickAccess[id];
  }
  /** @type {string[]} */
  const order = [];
  /** @type {string[]} */
  const skipped = [];
  let slot = 0;
  for (const id of ids) {
    if (!isBookmarkable(draft, id)) {
      skipped.push(String(id));
      continue;
    }
    // Descending so the first row has the largest sequence: newest first, and
    // every other writer uses Date.now().
    draft.quickAccess[id] = now - slot;
    slot += 1;
    order.push(id);
  }
  return { order, skipped };
}
