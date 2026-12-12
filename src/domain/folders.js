/**
 * dsh-session-navigator — folder and placement rules: new folder / rename / move / delete, applied to a
 * *draft* of `tree.v1.json`, so tree.js's rules hold where the mutation happens. Deletion is
 * recursive-but-explicit: a folder still holding anything is refused unless its contents are lifted.
 */

import { FIXED_NODES } from "../constants.js";
import { FOLDER_NODE_PREFIX, isFolderNodeId } from "./tree.js";
import { isShortcutNodeId } from "./shortcuts.js";
import { codedError } from "../store/sidecar.js";

/** Longest accepted folder name. */
const FOLDER_NAME_MAX = 64;

/** @param {any} input
 * @returns {string} */
function folderName(input) {
  const name = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
  if (!name) throw codedError("bad-request", "folder name is required");
  if (name.length > FOLDER_NAME_MAX) {
    throw codedError("bad-request", `folder name is longer than ${FOLDER_NAME_MAX} characters`);
  }
  return name;
}

// May this container hold *folders* (and workspaces)? Unfiled and the root are real directories; favorites,
// todos, the bin and recently closed hold references, so none of those may grow a subtree.
/**
 * @param {any} node
 * @returns {boolean}
 */
function canHoldFolders(node) {
  if (!node) return false;
  // A shortcut is a reference, not a container — the same answer `tree-rules.holdsDirectories`
  // gives. Without this line a folder could be created "inside" a shortcut and then re-parented to
  // the root at render time, appearing somewhere the user never dropped it.
  if (node.kind === "shortcut") return false;
  if (!node.fixed) return true;
  return node.id === FIXED_NODES.root || node.kind === "ungrouped";
}

// The next free `order` among `siblings`, computed from the values in use: `siblings.length` collides
// after a deletion (siblings 0,1,2 minus the middle one numbers the next folder 2, which the last
// sibling already holds), and order is what keeps a user's arrangement stable.
/**
 * @param {any[]} siblings
 * @returns {number}
 */
function nextOrder(siblings) {
  let highest = -1;
  for (const sibling of siblings) {
    const order = typeof sibling?.order === "number" && Number.isFinite(sibling.order) ? sibling.order : -1;
    if (order > highest) highest = order;
  }
  return highest + 1;
}

// Refuse a second folder with the same name under the same parent: two rows called "work" in one container are
// indistinguishable to the user and to any drag-and-drop they perform.
/** @param {{ folders: Record<string, any> }} draft
 * @param {string} parent
 * @param {string} name
 * @param {string} [exceptId] */
function assertUniqueName(draft, parent, name, exceptId) {
  const wanted = name.toLocaleLowerCase();
  for (const folder of Object.values(draft.folders ?? {})) {
    if (!folder || folder.id === exceptId) continue;
    if ((folder.parent ?? FIXED_NODES.root) !== parent) continue;
    if (String(folder.name ?? "").toLocaleLowerCase() === wanted) {
      throw codedError("bad-request", `同一个位置已经有了名为「${name}」的文件夹`);
    }
  }
}

// The name a new folder under `parent` ends up with: `name`, or `name (1)`, `name (2)` … when a sibling took
// it. New folder is a single gesture — the user expects a folder, not a validation error about a row they
// cannot see — so the second one numbers itself. Renaming still refuses a duplicate: there the row is in sight.
/** @param {{ folders: Record<string, any> }} draft
 * @param {string} parent
 * @param {string} name
 * @returns {string} */
function uniqueFolderName(draft, parent, name) {
  /** @type {Set<string>} */
  const taken = new Set();
  for (const folder of Object.values(draft.folders ?? {})) {
    if (!folder) continue;
    if ((folder.parent ?? FIXED_NODES.root) !== parent) continue;
    taken.add(String(folder.name ?? "").toLocaleLowerCase());
  }
  if (!taken.has(name.toLocaleLowerCase())) return name;
  for (let index = 1; index < 1000; index += 1) {
    const suffix = ` (${index})`;
    let stem = name.slice(0, Math.max(1, FOLDER_NAME_MAX - suffix.length));
    // Never cut a surrogate pair in half: half an emoji is not a name.
    if (/[\uD800-\uDBFF]$/.test(stem)) stem = stem.slice(0, -1);
    const candidate = stem + suffix;
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
  throw codedError("bad-request", `too many folders named ${name} here`);
}

// Would `parentId` end up inside `nodeId`? Re-checked against the draft, not the tree the route read:
// two moves that arrive together (A into B, B into A) both pass that check and the stored result is a
// cycle, so the second one has to see the draft the first one produced.
/** @param {{ folders: Record<string, any>, placement: Record<string, string> }} draft
 * @param {string} nodeId
 * @param {string} parentId
 * @returns {boolean} */
function isInsideDraft(draft, nodeId, parentId) {
  /** @type {Set<string>} */
  const seen = new Set();
  let current = parentId;
  while (current && current !== FIXED_NODES.root) {
    if (current === nodeId) return true;
    // A loop that is already stored must not be extended either.
    if (seen.has(current)) return true;
    seen.add(current);
    const folder = draft.folders?.[current];
    if (folder) {
      current = folder.parent ?? FIXED_NODES.root;
      continue;
    }
    const placed = draft.placement?.[current];
    current = typeof placed === "string" && placed ? placed : null;
  }
  return false;
}

/**
 * Create a folder under `parentId`.
 *
 * A duplicate name is numbered instead of refused (see `uniqueFolderName`), so the stored `name`
 * may differ from `input.name`; the route reads it back from the draft to report the real name.
 *
 * @param {{ folders: Record<string, any>, placement: Record<string, string>, workspaceOrder: Record<string, number> }} draft
 * @param {{ name: string, parent?: string }} input
 * @param {{ nodes: Record<string, any> }} tree the current tree, for validation
 * @param {() => string} newId id factory (injectable for tests)
 * @returns {string} the new folder id
 */
export function createFolder(draft, input, tree, newId) {
  const name = folderName(input.name);
  const parent = typeof input.parent === "string" && input.parent ? input.parent : FIXED_NODES.root;

  const parentNode = tree.nodes[parent];
  if (!parentNode) throw codedError("bad-request", `unknown parent ${parent}`);
  // A folder may be created inside any container: a folder, a workspace, unfiled or the root.
  if (!canHoldFolders(parentNode)) {
    throw codedError("bad-request", `${parentNode.name ?? parent} 不能放文件夹`);
  }

  draft.folders ??= {};
  draft.placement ??= {};

  const id = FOLDER_NODE_PREFIX + newId();
  const accepted = uniqueFolderName(draft, parent, name);
  const siblings = Object.values(draft.folders).filter((folder) => (folder.parent ?? FIXED_NODES.root) === parent);
  draft.folders[id] = {
    id,
    name: accepted,
    parent,
    order: nextOrder(siblings),
    createdAt: Date.now(),
  };
  return id;
}

/**
 * Rename a folder. Fixed nodes are refused: the root, favorites, todos, the bin and unfiled are not the user's
 * to rename.
 *
 * @param {{ folders: Record<string, any> }} draft
 * @param {string} folderId
 * @param {string} name
 * @returns {string} the accepted name
 */
export function renameFolder(draft, folderId, name) {
  if (!isFolderNodeId(folderId)) throw codedError("bad-request", `${folderId} is not a folder`);
  const folder = draft.folders?.[folderId];
  if (!folder) throw codedError("bad-request", `unknown folder ${folderId}`);
  const accepted = folderName(name);
  assertUniqueName(draft, folder.parent ?? FIXED_NODES.root, accepted, folderId);
  folder.name = accepted;
  return folder.name;
}

/**
 * Move a folder or a workspace to a new parent. The caller validates with `canMove` first; this only
 * applies the change, so a refusal and an application never disagree about the rules.
 *
 * @param {{ folders: Record<string, any>, placement: Record<string, string>, workspaceOrder: Record<string, number> }} draft
 * @param {string} nodeId
 * @param {string} parentId
 * @returns {{ nodeId: string, parent: string }}
 */
export function moveNode(draft, nodeId, parentId) {
  draft.folders ??= {};
  draft.placement ??= {};
  draft.shortcuts ??= {};

  if (isShortcutNodeId(nodeId)) {
    const shortcut = draft.shortcuts[nodeId];
    if (!shortcut) throw codedError("bad-request", `unknown shortcut ${nodeId}`);
    // A move answers to the same rule `createShortcut` enforces: one pointer per (kind, target) per
    // container, or two rows would mean one thing and deleting either would look like a no-op.
    const clash = Object.values(draft.shortcuts).some(
      (entry) =>
        entry &&
        entry.id !== nodeId &&
        (entry.parent ?? FIXED_NODES.root) === parentId &&
        entry.kind === shortcut.kind &&
        entry.targetId === shortcut.targetId,
    );
    if (clash) throw codedError("target-exists", "这个位置已经有指向它的快捷方式");
    shortcut.parent = parentId;
    const siblings = Object.values(draft.shortcuts)
      .filter((entry) => entry.id !== nodeId && (entry.parent ?? FIXED_NODES.root) === parentId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    shortcut.order = nextOrder(siblings);
    return { nodeId, parent: parentId };
  }

  if (isFolderNodeId(nodeId)) {
    const folder = draft.folders[nodeId];
    if (!folder) throw codedError("bad-request", `unknown folder ${nodeId}`);
    if (isInsideDraft(draft, nodeId, parentId)) {
      throw codedError("bad-request", `cannot move ${nodeId} inside itself`);
    }
    assertUniqueName(draft, parentId, String(folder.name ?? ""), nodeId);
    folder.parent = parentId;
    // Placed at the end of its new parent instead of colliding with an existing order value.
    const siblings = Object.values(draft.folders)
      .filter((entry) => entry.id !== nodeId && (entry.parent ?? FIXED_NODES.root) === parentId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    folder.order = nextOrder(siblings);
    return { nodeId, parent: parentId };
  }

  const workspaceId = nodeId.startsWith("w-") ? nodeId.slice(2) : null;
  if (!workspaceId) throw codedError("bad-request", `${nodeId} is not movable`);
  if (parentId === FIXED_NODES.root) delete draft.placement[workspaceId];
  else draft.placement[workspaceId] = parentId;
  return { nodeId, parent: parentId };
}

/**
 * Delete a folder. A folder that still holds items is refused unless `liftContents` is set; the
 * contents are then lifted to its parent, never dropped.
 *
 * @param {{ folders: Record<string, any>, placement: Record<string, string>, workspaceOrder: Record<string, number> }} draft
 * @param {string} folderId
 * @param {{ nodes: Record<string, any>, children: Record<string, string[]> }} tree
 * @param {{ liftContents?: boolean }} [options]
 * @returns {{ removed: string[], lifted: string[] }}
 */
export function deleteFolder(draft, folderId, tree, options = {}) {
  if (!isFolderNodeId(folderId)) throw codedError("bad-request", `${folderId} is not a folder`);
  const folder = draft.folders?.[folderId];
  if (!folder) throw codedError("bad-request", `unknown folder ${folderId}`);

  const kids = tree.children[folderId] ?? [];
  if (kids.length > 0 && options.liftContents !== true) {
    throw codedError(
      "bad-request",
      `${folder.name} still holds ${kids.length} item(s); move them out or pass liftContents`,
    );
  }

  const parent = folder.parent ?? FIXED_NODES.root;
  /** @type {string[]} */
  const lifted = [];
  for (const child of kids) {
    const workspaceId = child.startsWith("w-") ? child.slice(2) : null;
    if (workspaceId) {
      if (parent === FIXED_NODES.root) delete draft.placement[workspaceId];
      else draft.placement[workspaceId] = parent;
      lifted.push(child);
      continue;
    }
    const childFolder = draft.folders[child];
    if (childFolder) {
      childFolder.parent = parent;
      lifted.push(child);
      continue;
    }
    // A shortcut is lifted too, and to favorites rather than the root, because the root holds directories and
    // would drop the reference at render time.
    const shortcut = draft.shortcuts?.[child];
    if (shortcut) {
      shortcut.parent = parent === FIXED_NODES.root ? FIXED_NODES.favorites : parent;
      lifted.push(child);
    }
  }

  delete draft.folders[folderId];
  // Its pin and its bookmark now point at nothing; the tree filters both at render time, but a map
  // that only ever grows is a leak, so a deleted folder keeps no row here.
  if (draft.pins) delete draft.pins[folderId];
  if (draft.quickAccess) delete draft.quickAccess[folderId];
  // Sessions filed here fell back to their workspace (tree.js resolves a dead placement that way),
  // so the entry is dead weight and would resurface if a later folder reused the id.
  for (const [sessionId, target] of Object.entries(draft.sessionPlacement ?? {})) {
    if (target === folderId) delete draft.sessionPlacement[sessionId];
  }
  return { removed: [folderId], lifted };
}

/**
 * Reorder a node among its siblings.
 *
 * @param {{ folders: Record<string, any>, workspaceOrder: Record<string, number> }} draft
 * @param {string} nodeId
 * @param {number} order
 * @returns {{ nodeId: string, order: number }}
 */
export function reorderNode(draft, nodeId, order) {
  const value = Number(order);
  if (!Number.isFinite(value)) throw codedError("bad-request", "order must be a number");
  draft.folders ??= {};
  draft.workspaceOrder ??= {};

  if (isShortcutNodeId(nodeId)) {
    const shortcut = draft.shortcuts?.[nodeId];
    if (!shortcut) throw codedError("bad-request", `unknown shortcut ${nodeId}`);
    shortcut.order = value;
    return { nodeId, order: value };
  }

  if (isFolderNodeId(nodeId)) {
    const folder = draft.folders[nodeId];
    if (!folder) throw codedError("bad-request", `unknown folder ${nodeId}`);
    folder.order = value;
    return { nodeId, order: value };
  }

  const workspaceId = nodeId.startsWith("w-") ? nodeId.slice(2) : null;
  if (!workspaceId) throw codedError("bad-request", `${nodeId} is not reorderable`);
  // A workspace is ranked under its bare id, the form the tree derivation reads; a rank parked
  // under the node id would be invisible to it.
  delete draft.workspaceOrder[nodeId];
  draft.workspaceOrder[workspaceId] = value;
  return { nodeId, order: value };
}
