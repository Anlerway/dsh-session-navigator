/**
 * Shortcuts: references to a node already in the tree (folder / workspace / session), stored in the tree
 * sidecar. A shortcut **never moves its target** (hard constraint 5). `targetId` uses the target's own id
 * space (`d-…` / native workspace id / session id).
 */

import { FIXED_NODES } from "../constants.js";
import { codedError } from "../store/sidecar.js";

export const SHORTCUT_NODE_PREFIX = "s-";

/** Kinds a shortcut may point at. */
const SHORTCUT_KINDS = Object.freeze(["folder", "workspace", "session"]);

/**
 * @param {any} nodeId
 * @returns {boolean}
 */
export function isShortcutNodeId(nodeId) {
  return typeof nodeId === "string" && nodeId.startsWith(SHORTCUT_NODE_PREFIX);
}

/**
 * Containers that hold shortcuts rather than a subtree: favorites and todos. Unfiled is *not* one — it holds
 * real sessions, and a session with no workspace has no other home.
 *
 * @param {string} nodeId
 * @returns {boolean}
 */
export function isShortcutContainer(nodeId) {
  return nodeId === FIXED_NODES.favorites || nodeId === FIXED_NODES.todos;
}

/**
 * May this *node* hold shortcuts? The root and all-sessions are views, the bin is a bin, and a shortcut is not
 * a container; a folder, a workspace, favorites, todos and unfiled are all real homes.
 *
 * @param {any} node
 * @returns {boolean}
 */
export function canHoldShortcuts(node) {
  if (!node) return false;
  if (node.kind === "shortcut") return false;
  if (node.id === FIXED_NODES.root || node.id === FIXED_NODES.all || node.id === FIXED_NODES.trash) return false;
  return true;
}

/**
 * The sessions referenced from one shortcut container; membership is this set, and every
 * reader (list, counts, detail header) derives it here instead of keeping a second copy.
 * A shortcut in another container, or one pointing at a folder or workspace, is not a member.
 *
 * @param {Record<string, any> | null | undefined} shortcuts raw sidecar map
 * @param {string} container id of the container node (f-favorites / f-todos)
 * @returns {Set<string>} session ids
 */
export function shortcutTargetsIn(shortcuts, container) {
  const ids = new Set();
  for (const [id, raw] of Object.entries(shortcuts ?? {})) {
    const shortcut = normalizeShortcut(raw, id);
    if (!shortcut || shortcut.kind !== "session") continue;
    if (shortcut.parent !== container) continue;
    ids.add(shortcut.targetId);
  }
  return ids;
}

/**
 * Normalize one stored shortcut, or null when it is unusable (wrong prefix, unknown kind,
 * no target).
 *
 * @param {any} raw
 * @param {string} id
 * @returns {any | null}
 */
export function normalizeShortcut(raw, id) {
  const key = typeof id === "string" && id ? id : raw?.id;
  if (!isShortcutNodeId(key)) return null;
  const kind = SHORTCUT_KINDS.includes(raw?.kind) ? raw.kind : null;
  if (!kind) return null;
  const targetId = typeof raw?.targetId === "string" && raw.targetId ? raw.targetId : "";
  if (!targetId) return null;
  return {
    id: key,
    kind,
    targetId,
    parent: typeof raw?.parent === "string" && raw.parent ? raw.parent : FIXED_NODES.root,
    order: typeof raw?.order === "number" && Number.isFinite(raw.order) ? raw.order : 0,
    label: typeof raw?.label === "string" && raw.label.trim() ? raw.label.trim() : null,
    createdAt: typeof raw?.createdAt === "number" ? raw.createdAt : null,
  };
}

/**
 * Add a shortcut to a container; refuses a duplicate of the same (kind, target) in the same
 * parent, since two identical references would be two rows with one meaning.
 *
 * @param {{ shortcuts?: Record<string, any> }} draft
 * @param {{ kind: string, targetId: string, parent?: string, label?: string }} input
 * @param {() => string} newId
 * @param {object} [tree] the real tree, when the host has one
 * @returns {string} the new shortcut node id
 */
export function createShortcut(draft, input, newId, tree) {
  const kind = SHORTCUT_KINDS.includes(input?.kind) ? input.kind : null;
  if (!kind) throw codedError("bad-request", "shortcut kind must be folder, workspace or session");
  const targetId = typeof input?.targetId === "string" ? input.targetId.trim() : "";
  if (!targetId) throw codedError("bad-request", "shortcut targetId is required");
  // Parent defaults to favorites, the container built for references: the root and all-sessions are views and
  // the bin is a bin, where a shortcut would outlive the thing it points at.
  const parent = typeof input?.parent === "string" && input.parent ? input.parent : FIXED_NODES.favorites;
  if (parent === FIXED_NODES.root || parent === FIXED_NODES.all || parent === FIXED_NODES.trash) {
    throw codedError("bad-request", "这个位置不能放快捷方式");
  }
  // With a real tree the host is the authority: an unknown, shortcut-typed or non-container
  // parent is refused, not written and silently re-parented to root at render time (orphan row).
  if (tree && tree.nodes) {
    const parentNode = tree.nodes[parent];
    if (!parentNode) throw codedError("bad-request", `unknown parent ${parent}`);
    if (parentNode.kind === "shortcut") throw codedError("bad-request", "快捷方式不能放在快捷方式里");
    if (!canHoldShortcuts(parentNode)) {
      throw codedError("bad-request", `${parentNode.name ?? parent} 不能放快捷方式`);
    }
    // The target must resolve, or the row renders as a reference to nothing.
    const targetNode =
      kind === "workspace" ? tree.nodes[`w-${targetId}`] : kind === "folder" ? tree.nodes[targetId] : null;
    if (kind !== "session" && !targetNode) {
      throw codedError("bad-request", `没有可以指向的${kind === "folder" ? "文件夹" : "工作区"}：${targetId}`);
    }
  }

  draft.shortcuts ??= {};
  const duplicate = Object.values(draft.shortcuts).some(
    (entry) => entry && entry.kind === kind && entry.targetId === targetId && (entry.parent ?? FIXED_NODES.root) === parent,
  );
  if (duplicate) throw codedError("target-exists", "这个位置已经有指向它的快捷方式");

  const id = SHORTCUT_NODE_PREFIX + newId();
  const siblings = Object.values(draft.shortcuts).filter((entry) => (entry?.parent ?? FIXED_NODES.root) === parent);
  draft.shortcuts[id] = {
    id,
    kind,
    targetId,
    parent,
    order: siblings.length,
    label: typeof input?.label === "string" && input.label.trim() ? input.label.trim() : null,
    createdAt: Date.now(),
  };
  return id;
}

/**
 * Delete one shortcut. The target is untouched by definition.
 *
 * @param {{ shortcuts?: Record<string, any> }} draft
 * @param {string} shortcutId
 * @returns {{ removed: string }}
 */
export function deleteShortcut(draft, shortcutId) {
  if (!isShortcutNodeId(shortcutId)) throw codedError("bad-request", `${shortcutId} is not a shortcut`);
  const shortcut = draft.shortcuts?.[shortcutId];
  if (!shortcut) throw codedError("bad-request", `unknown shortcut ${shortcutId}`);
  delete draft.shortcuts[shortcutId];
  return { removed: shortcutId };
}

/**
 * Drop every shortcut that points at a target, wherever it lives. Called when the target
 * goes away (a folder deleted, a session purged): a dangling shortcut renders as a row that
 * opens nothing, which is worse than the row being gone.
 *
 * @param {{ shortcuts?: Record<string, any> }} draft
 * @param {string} kind
 * @param {string} targetId
 * @returns {string[]} removed shortcut ids
 */
export function dropShortcutsTo(draft, kind, targetId) {
  if (!draft.shortcuts) return [];
  const removed = [];
  for (const [id, entry] of Object.entries(draft.shortcuts)) {
    if (entry && entry.kind === kind && entry.targetId === targetId) {
      delete draft.shortcuts[id];
      removed.push(id);
    }
  }
  return removed;
}

/**
 * Move every reference that lives *in* one container to another. Deleting a folder or
 * workspace must not take the user's references along, nor leave them parented to a node
 * that no longer exists — the projection drops such a row, making it invisible and undeletable.
 *
 * @param {{ shortcuts?: Record<string, any> }} draft
 * @param {string} fromNodeId
 * @param {string} toNodeId
 * @returns {string[]} moved shortcut ids
 */
export function liftShortcutsFrom(draft, fromNodeId, toNodeId) {
  if (!draft.shortcuts) return [];
  const moved = [];
  /** @type {number} */
  let order = 0;
  for (const entry of Object.values(draft.shortcuts)) {
    if (!entry || entry.parent !== fromNodeId) continue;
    entry.parent = toNodeId;
    entry.order = order;
    order += 1;
    moved.push(entry.id);
  }
  return moved;
}
