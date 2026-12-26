/**
 * dsh-session-navigator — tree projection: the derived structure (one node per DSH workspace plus the
 * fixed entries, recomputed from the live registry) joined with the user's own folders, placement,
 * shortcuts, pinned order and quick-access strip. Pure: no kernel, no filesystem, directly testable.
 */

import { FIXED_NODES } from "../constants.js";
import { normalizeSidebarOrder } from "./sidebar-order.js";
import { normalizeShortcut } from "./shortcuts.js";
import {
  NODE_KINDS,
  decorateTree,
  placementOfNode,
  sessionsOfNode,
  sessionsUnderNode,
  workspaceIdOfNode,
  workspaceNodeId,
} from "./tree-rules.js";

/** The rules themselves live in `./tree-rules.js`; this module re-exports the names callers use. */
export {
  NODE_KINDS,
  ancestorsOf,
  canAcceptSessions,
  canMove,
  nearestWorkspace,
  placementOfNode,
  sessionsOfNode,
  sessionsUnderNode,
  workspaceIdOfNode,
  workspaceNodeId,
} from "./tree-rules.js";

/** Prefix for user folders, so a folder id can never collide with a fixed node. */
export const FOLDER_NODE_PREFIX = "d-";

/**
 * The label a workspace shows in the tree: exactly the literal `default-workspace` title is
 * translated, so the row stays readable without overriding a title the user chose.
 *
 * @param {string} [title]
 * @param {string} [path]
 * @param {string} [workspaceId]
 * @param {boolean} [isDefault]
 * @returns {string}
 */
export function workspaceLabel(title, path, workspaceId, isDefault) {
  const name = typeof title === "string" ? title.trim() : "";
  if (name && !(isDefault && /^default[-_ ]?workspace$/i.test(name))) return name;
  if (isDefault) return "默认工作区";
  return name || path || workspaceId || "";
}

/**
 * @param {string} folderId
 * @returns {boolean}
 */
export function isFolderNodeId(folderId) {
  return typeof folderId === "string" && folderId.startsWith(FOLDER_NODE_PREFIX);
}

/** Order of the fixed entries inside the root; workspaces fill in after these. */
const ROOT_ENTRY_ORDER = Object.freeze({
  [FIXED_NODES.all]: 1,
  [FIXED_NODES.ungrouped]: 2,
  [FIXED_NODES.todos]: 3,
  [FIXED_NODES.favorites]: 4,
});

/** Where workspaces start when no user folder claims them. */
const WORKSPACE_BASE_ORDER = ROOT_ENTRY_ORDER[FIXED_NODES.favorites] + 1;

/**
 * Build the tree: nodes, children, counts, pin/quick-access order and each session's resolved home.
 *
 * @param {object} input
 * @param {{ workspaceIds: string[], workspaces: Map<string, any>, defaultWorkspaceId?: string | null } | null} input.registry
 * @param {object[]} input.sessions merged session view
 * @param {Set<string> | string[]} [input.trashedIds] ids already moved to the trash
 * @param {{ folders?: Record<string, any>, placement?: Record<string, string>, workspaceOrder?: Record<string, number> } | null} [input.userTree]
 *        the user sidecar: `folders` maps folder id → { id, name, parent, order },
 *        `placement` maps a workspace id → the folder id that now holds it.
 * @param {{ hideBlank?: boolean } | null} [input.listSettings]
 *        the view settings that remove rows: a hidden session leaves the counts too.
 * @returns {{ revision: number, roots: string[], nodes: Record<string, any>, children: Record<string, string[]>, counts: Record<string, number> }}
 */
export function buildTree({ registry, sessions, trashedIds, userTree, listSettings }) {
  // Load-bearing rules (test/tree.test.mjs): R1 a workspace never nests in another workspace; R2 a session's
  // container is its workspace node or the unfiled bucket; R3 it is counted once, there; R4 favorites/todos
  // hold shortcuts, so a shortcut never changes the total and the root holds no sessions; R5 a vanished
  // parent degrades to the root and a cycle cannot be built.
  /** @type {Record<string, any>} */
  const nodes = {};
  /** @type {Record<string, string[]>} */
  const children = {};
  /** @type {Record<string, number>} */
  const counts = {};

  const add = (node, parent, order) => {
    nodes[node.id] = { ...node, parent, order };
    (children[parent] ??= []).push(node.id);
    children[node.id] ??= [];
    return node.id;
  };

  const trashed = trashedIds instanceof Set ? trashedIds : new Set(trashedIds ?? []);
  const live = sessions.filter((session) => !trashed.has(session.id));
  // Hide-blank-sessions starts here rather than in the client: a badge counting a row the list will not draw
  // is the disagreement R2/R3 forbid, one step out. It is a setting, not a deletion.
  const shown = listSettings?.hideBlank === false ? live : live.filter((session) => session.blank !== true);

  add({ id: FIXED_NODES.root, type: "folder", name: "根目录", fixed: true, kind: NODE_KINDS.root }, null, 0);

  // The default workspace is a *real* workspace: a `default` marker for the UI, otherwise an ordinary
  // movable container — no pinned position, no rename lock.
  const defaultWorkspaceId =
    registry?.defaultWorkspaceId && registry.workspaces?.has(registry.defaultWorkspaceId)
      ? registry.defaultWorkspaceId
      : null;

  const workspaceIds = (registry?.workspaceIds ?? []).filter((id) => registry?.workspaces?.get(id));

  // ── user folders ────────────────────────────────────────────────────────────
  // Broken parents (R5) and cycles degrade to the root rather than losing the subtree.
  const folders = userTree?.folders && typeof userTree.folders === "object" ? userTree.folders : {};
  const folderIds = Object.keys(folders).filter((id) => isFolderNodeId(id));

  // Effective parent of a folder: the recorded parent is honoured only when the chain above it ends
  // at the root; a missing parent, a non-folder parent or a cycle degrade to the root (R5). Pure over
  // `folders`, so it does not depend on iteration order.
    /**
   * @param {string} id
   * @returns {string}
   */
  const folderParent = (id) => {
    const raw = folders[id]?.parent;
    if (typeof raw !== "string" || raw === FIXED_NODES.root) return FIXED_NODES.root;
    // A folder may live in a folder, a workspace or unfiled — all three are directories. All-sessions and
    // recently-closed are views and favorites/todos hold references, so a folder recorded there degrades (R5).
    const inFolder = isFolderNodeId(raw) && Boolean(folders[raw]);
    const workspaceId = workspaceIdOfNode(raw);
    const inWorkspace = Boolean(workspaceId && registry?.workspaces?.has(workspaceId));
    const inUngrouped = raw === FIXED_NODES.ungrouped;
    if (!inFolder && !inWorkspace && !inUngrouped) return FIXED_NODES.root;

    const seen = new Set([id]);
    let cursor = raw;
    while (cursor) {
      if (seen.has(cursor)) return FIXED_NODES.root;
      seen.add(cursor);
      const next = folders[cursor]?.parent;
      if (typeof next !== "string" || !isFolderNodeId(next) || !folders[next]) break;
      cursor = next;
    }
    return raw;
  };

  for (const id of folderIds) {
    const folder = folders[id];
    const parent = folderParent(id);
    const order = typeof folder.order === "number" && Number.isFinite(folder.order) ? folder.order : 0;
    add(
      {
        id,
        type: "folder",
        name: typeof folder.name === "string" && folder.name.trim() ? folder.name : "新建文件夹",
        fixed: false,
        kind: NODE_KINDS.folder,
        createdAt: folder.createdAt ?? null,
      },
      parent,
      order,
    );
  }

  // ── workspaces ──────────────────────────────────────────────────────────────
  const placement = userTree?.placement && typeof userTree.placement === "object" ? userTree.placement : {};
  const workspaceOrder =
    userTree?.workspaceOrder && typeof userTree.workspaceOrder === "object" ? userTree.workspaceOrder : {};

  let fallbackOrder = 0;
  for (const workspaceId of workspaceIds) {
    const workspace = registry.workspaces.get(workspaceId);
    if (!workspace) continue;
    const isDefault = workspaceId === defaultWorkspaceId;

    // R1: a workspace hangs off the root or a user folder — never off another workspace.
    const recorded = placement[workspaceId];
    const parent = typeof recorded === "string" && isFolderNodeId(recorded) && folders[recorded] ? recorded : FIXED_NODES.root;

    const order =
      typeof workspaceOrder[workspaceId] === "number" ? workspaceOrder[workspaceId] : WORKSPACE_BASE_ORDER + fallbackOrder;
    fallbackOrder += 1;

    add(
      {
        id: workspaceNodeId(workspaceId),
        type: "workspace",
        // DSH stores the default workspace under the literal English name
        // "default-workspace"; that is an identifier, not a label. Only that
        // exact value is translated, so a workspace the user renamed to anything
        // else keeps their name (and a rename is never a silent no-op).
        name: workspaceLabel(workspace.title, workspace.path, workspaceId, isDefault),
        fixed: false,
        kind: NODE_KINDS.workspace,
        workspaceId,
        path: workspace.path ?? "",
        default: isDefault,
      },
      parent,
      order,
    );
  }

  // The root holds directories only, so the flat list (the all-sessions view) lives here, not on the root.
  add({ id: FIXED_NODES.all, type: "folder", name: "所有会话", fixed: true, kind: NODE_KINDS.all }, FIXED_NODES.root, ROOT_ENTRY_ORDER[FIXED_NODES.all]);
  // Unfiled is a real container: a session with no workspace has no other home.
  add({ id: FIXED_NODES.ungrouped, type: "folder", name: "未分组", fixed: true, kind: NODE_KINDS.ungrouped }, FIXED_NODES.root, ROOT_ENTRY_ORDER[FIXED_NODES.ungrouped]);
  // Todos / favorites hold *shortcuts* — references that never move their target.
  add({ id: FIXED_NODES.todos, type: "folder", name: "待办", fixed: true, kind: NODE_KINDS.todos }, FIXED_NODES.root, ROOT_ENTRY_ORDER[FIXED_NODES.todos]);
  add({ id: FIXED_NODES.favorites, type: "folder", name: "收藏", fixed: true, kind: NODE_KINDS.favorites }, FIXED_NODES.root, ROOT_ENTRY_ORDER[FIXED_NODES.favorites]);

  // Trash is the one branch that sits outside the root.
  add({ id: FIXED_NODES.trash, type: "folder", name: "回收站", fixed: true, kind: NODE_KINDS.trash }, null, 1);

  // ── shortcuts ──────────────────────────────────────────────────────────────
  // Added *after* the real containers so a shortcut never shadows a real id, and contributing no
  // sessions to its parent's count (R4): a session appears once where it lives, once per reference.
  const shortcuts = userTree?.shortcuts && typeof userTree.shortcuts === "object" ? userTree.shortcuts : {};
  // A session reference survives while the session exists, the bin included (a trashed session can
  // come back). Once the payload is gone the row would open nothing and could not be removed by hand,
  // so it leaves with its target; the host prunes the sidecar on purge.
  const sessionIds = new Set(sessions.map((session) => session.id));
  for (const [id, raw] of Object.entries(shortcuts)) {
    const shortcut = normalizeShortcut(raw, id);
    if (!shortcut) continue;
    if (shortcut.kind === "session" && !sessionIds.has(shortcut.targetId) && !trashed.has(shortcut.targetId)) continue;
    // The container has to still exist, and the root is not a fallback for a reference (it holds
    // directories, so re-parenting produced an unrenderable row): a reference whose container is gone
    // is dropped — the host lifts them on delete, so this is the hand-edited-sidecar case.
    const parent = nodes[shortcut.parent] ? shortcut.parent : null;
    if (!parent) continue;
    // The target has to resolve too: a folder or workspace shortcut whose target is gone is a row that
    // opens nothing and cannot be deleted by hand. Session shortcuts are filtered above.
    if (shortcut.kind === "folder" && !nodes[shortcut.targetId]) continue;
    if (shortcut.kind === "workspace" && !nodes[workspaceNodeId(shortcut.targetId)]) continue;
    add(
      {
        id: shortcut.id,
        type: "shortcut",
        // The client resolves the label from the target, so a rename needs no sidecar write.
        name: shortcut.label ?? "",
        fixed: false,
        kind: NODE_KINDS.shortcut,
        shortcutKind: shortcut.kind,
        targetId: shortcut.targetId,
      },
      parent,
      shortcut.order,
    );
  }

  // ── derived facts ──────────────────────────────────────────────────────────
  // Every node leaves here carrying the answers the UI asks about it (accepted drops, list filling,
  // shortcut target, workspace in subtree), so the client keeps no second copy of the rules.
  decorateTree({ nodes, children });

  // A container's number counts the sessions living *under* it (`sessionsUnderNode`), while the list it
  // draws holds only what it holds directly — the root has always drawn exactly that distinction. A
  // *virtual* placement pulls a session out of its workspace without moving a byte (DSH derives the
  // workspace from `cwd`, and hard constraint 1 forbids restructuring `sessions/`), so it lives in the
  // sidecar, affects grouping only, and resolves once into `sessionHome`.
  const sessionPlacement =
    userTree?.sessionPlacement && typeof userTree.sessionPlacement === "object" ? userTree.sessionPlacement : {};

  // The counting view is the list's own set; `placementOfNode` still runs over every live session,
  // because a hidden session must know where it belongs once it is shown again.
  const countView = { sessions: shown };
  // A child session follows its parent's file position: with no placement of its own it shares the parent's
  // container. Inheritance walks the parentSession chain and only applies to isSubagent (a fork is an
  // independent copy); a child's own placement always wins.
  const placements = inheritPlacements(live, sessionPlacement);
  const treeLike = { nodes, children, sessionPlacement: placements };
  /** @type {Record<string, string>} */
  const sessionHome = {};
  for (const session of live) {
    const home = placementOfNode(session, treeLike);
    if (home) sessionHome[session.id] = home;
  }

  // A container's number also counts the *reference rows* in its subtree: counting sessions only made
  // a folder holding one session shortcut show 0 while its page showed that row.
  const shortcutRowsWithin = (id, match = null) => {
    let total = 0;
    const stack = [...(children[id] ?? [])];
    while (stack.length > 0) {
      const child = stack.pop();
      const node = nodes[child];
      if (!node) continue;
      if (node.kind === NODE_KINDS.shortcut) {
        if (!match || match(node)) total += 1;
        continue; // a reference has no children of its own
      }
      stack.push(...(children[child] ?? []));
    }
    return total;
  };

  for (const [id, node] of Object.entries(nodes)) {
    if (node.kind === NODE_KINDS.shortcut) continue; // a reference is one row, counted below
    if (!node.accepts.folder) continue; // the views and the bin count themselves, below
    counts[id] = sessionsUnderNode(id, countView, treeLike, { trashedIds: trashed }).length + shortcutRowsWithin(id);
  }

  // The root lists directories, so its badge is the shown total — which is what it claims to be.
  counts[FIXED_NODES.root] = shown.length;

  // R4: favorites/todos hold a session because a shortcut to it does, so the badge counts the rows the page
  // draws — the sessions shown (once each, however many pointers name them) plus folder/workspace
  // shortcuts, which are rows of their own. Counting session shortcuts too counted each favorite twice.
  const pointerOnly = (node) => node.shortcutKind !== "session";
  counts[FIXED_NODES.favorites] =
    shown.filter((session) => session.favorite).length + shortcutRowsWithin(FIXED_NODES.favorites, pointerOnly);
  counts[FIXED_NODES.todos] =
    shown.filter((session) => session.todo).length + shortcutRowsWithin(FIXED_NODES.todos, pointerOnly);
  counts[FIXED_NODES.trash] = trashed.size;
  counts[FIXED_NODES.all] = shown.length;

  // Parents always precede their children, so sort each child list by `order`.
  for (const parent of Object.keys(children)) {
    children[parent].sort((a, b) => (nodes[a]?.order ?? 0) - (nodes[b]?.order ?? 0));
  }

  // Shortcut rows last: a session shortcut is one row, a folder/workspace shortcut shows the size of
  // its target so the number is not zero-looking.
  for (const [id, node] of Object.entries(nodes)) {
    if (node.kind !== NODE_KINDS.shortcut) continue;
    if (node.shortcutKind === "session") {
      counts[id] = 1;
    } else if (node.shortcutKind === "workspace") {
      counts[id] = counts[workspaceNodeId(node.targetId)] ?? 0;
    } else {
      counts[id] = counts[node.targetId] ?? 0;
    }
  }

  // Pins for containers: DSH pins *sessions*, so a container pin lives in the sidecar. A pin is a
  // *ranking* — the row sorts to the top of where it already lives, not a separate band.
  const pins = userTree?.pins && typeof userTree.pins === "object" ? userTree.pins : {};
  const pinnedNodes = Object.entries(pins)
    .filter(([id]) => nodes[id] && !nodes[id].fixed)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([id]) => id);

  // Quick access is the bookmark strip above the directories: a flat list of containers one click away. Not
  // a pin (which orders a row inside the tree) and not a subtree (it opens the scope, unfolds nothing).
  // Only real containers qualify: the fixed entries already have a rail row.
  const quickAccess =
    userTree?.quickAccess && typeof userTree.quickAccess === "object" ? userTree.quickAccess : {};
  const quickAccessNodes = Object.entries(quickAccess)
    .filter(([id]) => {
      const node = nodes[id];
      return Boolean(node) && !node.fixed && (node.type === "folder" || node.type === "workspace");
    })
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([id]) => id);

  return {
    revision: typeof userTree?.revision === "number" ? userTree.revision : 0,
    roots: [FIXED_NODES.root, FIXED_NODES.trash],
    nodes,
    children,
    counts,
    pinnedNodes,
    pins,
    quickAccessNodes,
    quickAccess,
    sessionPlacement,
    rowOrder: normalizeSidebarOrder(userTree?.rowOrder),
    // session id → the node it is shown in, resolved once so the client never replays R2.
    sessionHome,
  };
}

// The placement map with the delegations folded in: a session's own row is an explicit filing decision,
// a subagent without one inherits its parent's container up the `parentSession` chain (one level below
// sessions.js's workspace home). Cycle-guarded; a fork is never a child. Returns a copy.
/**
 * @param {object[]} sessions live, hidden included
 * @param {Record<string, string>} placement
 * @returns {Record<string, string>}
 */
function inheritPlacements(sessions, placement) {
  const own = placement && typeof placement === "object" ? placement : {};
  /** @type {Record<string, string>} */
  const out = { ...own };
  if (sessions.length === 0) return out;
  const byId = new Map(sessions.map((session) => [session.id, session]));

    /**
   * @param {any} session
   * @param {Set<string>} seen
   * @returns {string}
   */
  const chain = (session, seen) => {
    if (!session) return "";
    if (typeof own[session.id] === "string") return own[session.id];
    if (!session.isSubagent || !session.parentSession) return "";
    if (seen.has(session.id)) return "";
    seen.add(session.id);
    return chain(byId.get(session.parentSession), seen);
  };

  for (const session of sessions) {
    if (typeof out[session.id] === "string") continue;
    const inherited = chain(session, new Set());
    if (inherited) out[session.id] = inherited;
  }
  return out;
}

/** Backwards-compatible alias: the derived structure without user folders. @param {object} input */
export function buildAutoTree(input) {
  return buildTree(input);
}
