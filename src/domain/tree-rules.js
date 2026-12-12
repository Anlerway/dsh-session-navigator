/**
 * dsh-session-navigator — the tree rules, in one place: which sessions a node shows, where a dragged node
 * may land, what a dropped session may join. Rules R1–R5 are listed in buildTree (src/domain/tree.js);
 * three copies of one rule set is a bug generator, so tree.js, src/index.js and lib/client.js all read here.
 */

import { FIXED_NODES, WORKSPACE_NODE_PREFIX } from "../constants.js";
import { canHoldShortcuts } from "./shortcuts.js";

/** Node `kind` values the client uses to pick an icon and a scope behaviour. */
export const NODE_KINDS = Object.freeze({
  root: "root",
  defaultWorkspace: "default-workspace",
  workspace: "workspace",
  ungrouped: "ungrouped",
  favorites: "favorites",
  todos: "todos",
  trash: "trash",
  folder: "folder",
  shortcut: "shortcut",
  all: "all",
});

/** How a node fills the list pane when selected — shipped as `node.scope`. */
const SCOPE_MODES = Object.freeze({
  all: "all",
  favorites: "favorites",
  todos: "todos",
  trash: "trash",
  tree: "tree",
  none: "none",
});

/**
 * @param {string} workspaceId
 * @returns {string} the node id that workspace is shown under
 */
export function workspaceNodeId(workspaceId) {
  return WORKSPACE_NODE_PREFIX + workspaceId;
}

/**
 * @param {string} nodeId
 * @returns {string | null} the workspace id, or null for a non-workspace node
 */
export function workspaceIdOfNode(nodeId) {
  return typeof nodeId === "string" && nodeId.startsWith(WORKSPACE_NODE_PREFIX)
    ? nodeId.slice(WORKSPACE_NODE_PREFIX.length)
    : null;
}

/**
 * Ancestor chain of a node, root first (the breadcrumbs).
 *
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {string[]}
 */
export function ancestorsOf(nodeId, tree) {
  /** @type {string[]} */
  const chain = [];
  const seen = new Set();
  let cursor = nodeId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    chain.unshift(cursor);
    cursor = tree.nodes[cursor]?.parent ?? null;
  }
  return chain;
}

/**
 * The workspace a node belongs to, following the parent chain: a folder holding only folders has none,
 * which is why it is derived rather than stored.
 *
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {string | null}
 */
export function nearestWorkspace(nodeId, tree) {
  const chain = ancestorsOf(nodeId, tree);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const workspaceId = workspaceIdOfNode(chain[index]);
    if (workspaceId) return workspaceId;
  }
  return null;
}

/**
 * The node a shortcut points at, or null when the target is gone. Each kind stores its own id space: a
 * workspace shortcut DSH's bare workspace id, a folder shortcut a node id, a session one a session id.
 *
 * @param {any} node
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {string | null}
 */
export function shortcutTargetNodeId(node, tree) {
  if (!node || node.kind !== NODE_KINDS.shortcut) return null;
  if (node.shortcutKind === "workspace") {
    const target = workspaceNodeId(node.targetId);
    return tree.nodes?.[target] ? target : null;
  }
  if (node.shortcutKind === "folder") return tree.nodes?.[node.targetId] ? node.targetId : null;
  return null;
}

/**
 * Every node id at or below one node, itself included; a shortcut contributes what it points at, so a
 * reference row shows real rows. Cycle-safe.
 * `followReferences: false` answers the *structural* question — what actually moves with this node — so the
 * two tree-shape rules never treat a reference as a parent edge.
 *
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any>, children: Record<string, string[]> }} tree
 * @param {{ followReferences?: boolean }} [options]
 * @returns {Set<string>}
 */
export function subtreeOf(nodeId, tree, options = {}) {
  const followReferences = options.followReferences !== false;
  /** @type {Set<string>} */
  const ids = new Set();
  const stack = [nodeId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || ids.has(current)) continue;
    ids.add(current);
    const node = tree.nodes?.[current];
    if (node?.kind === NODE_KINDS.shortcut) {
      if (!followReferences) continue;
      const target = shortcutTargetNodeId(node, tree);
      if (target && target !== current) stack.push(target);
      // A shortcut has no children of its own: its whole meaning is the target.
      continue;
    }
    for (const child of tree.children?.[current] ?? []) stack.push(child);
  }
  return ids;
}

/**
 * The container node a session is *shown* in: normally its DSH workspace node, overridable by a virtual
 * placement in the sidecar (see the counts block in {@link buildTree}). Null means "nowhere" — the
 * workspace it names is gone, so the session appears in the all-sessions view but in no container.
 *
 * @param {{ id: string, workspaceId?: string | null }} session
 * @param {{ nodes: Record<string, any>, sessionPlacement?: Record<string, string> }} tree
 * @returns {string | null}
 */
export function placementOfNode(session, tree) {
  const override = tree.sessionPlacement?.[session.id];
  if (typeof override === "string" && placementOverrideHolds(session, override, tree)) return override;
  if (!session.workspaceId) return FIXED_NODES.ungrouped;
  const nodeId = workspaceNodeId(session.workspaceId);
  return tree.nodes?.[nodeId] ? nodeId : null;
}

// Whether a stored placement still names a container this session may sit in: an override is honoured only
// when it agrees with the session's own workspace (the unfiled bucket always does, a workspace node must be
// *its*, a user folder must sit inside it), so a folder dragged back out falls back instead of lying. A
// session with no workspace keeps the permissive reading: any live container may hold it.
/**
 * @param {{ id: string, workspaceId?: string | null }} session
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {boolean}
 */
function placementOverrideHolds(session, nodeId, tree) {
  const node = tree.nodes?.[nodeId];
  if (!node) return false;
  if (nodeId === FIXED_NODES.ungrouped || node.kind === NODE_KINDS.ungrouped) return true;
  if (!session.workspaceId) return true;
  if (node.kind === NODE_KINDS.workspace) return workspaceIdOfNode(nodeId) === session.workspaceId;
  if (node.kind === NODE_KINDS.folder && !node.fixed) return nearestWorkspace(nodeId, tree) === session.workspaceId;
  return false;
}

/**
 * The sessions a node draws as its own rows: the ones that live *in* it (`placementOfNode()` equals the
 * node), never a nested workspace's — those belong to that workspace's page. A reference row answers for
 * its target. The badge beside a container is a different question ({@link sessionsUnderNode}), so it may
 * exceed these rows, never fall below. All-sessions is everything, favorites/todos filter on the flags,
 * trash is the bin, the root lists directories only.
 *
 * @param {string} nodeId
 * @param {{ sessions: object[] }} view merged session view
 * @param {{ children: Record<string, string[]>, nodes: Record<string, any>, sessionPlacement?: Record<string, string> }} tree
 * @param {{ trashedIds?: Set<string> | string[] }} [options]
 * @returns {object[]}
 */
export function sessionsOfNode(nodeId, view, tree, options = {}) {
  const trashed = options.trashedIds instanceof Set ? options.trashedIds : new Set(options.trashedIds ?? []);
  const node = tree.nodes?.[nodeId];
  if (!node) return [];
  const live = view.sessions.filter((session) => !trashed.has(session.id));

  switch (node.kind) {
    case NODE_KINDS.all:
      return live;
    case NODE_KINDS.favorites:
      return live.filter((session) => session.favorite);
    case NODE_KINDS.todos:
      return live.filter((session) => session.todo);
    case NODE_KINDS.trash:
      return view.sessions.filter((session) => trashed.has(session.id));
    // The root holds directories, not sessions: its rows are the folders,
    // workspaces and views below it. The flat list is one click away in all-sessions.
    case NODE_KINDS.root:
      return [];
    default:
      break;
  }

  // A shortcut to a session is exactly one row, so it shows exactly that one.
  if (node.kind === NODE_KINDS.shortcut && node.shortcutKind === "session") {
    return live.filter((session) => session.id === node.targetId);
  }

  // A container lists the sessions that live *in* it, never those below: flattening a nested workspace's
  // sessions made a folder read as if it owned them, and the two levels look alike.
  const holder = node.kind === NODE_KINDS.shortcut ? node.ref ?? nodeId : nodeId;
  return live.filter((session) => placementOfNode(session, tree) === holder);
}

/**
 * Sessions shown anywhere *below* a node, itself included: the number a container wears, not the list it
 * draws — a directory's count says how many files are inside, its page lists only what it holds.
 *
 * @param {string} nodeId
 * @param {{ sessions: object[] }} view merged session view
 * @param {{ children: Record<string, string[]>, nodes: Record<string, any>, sessionPlacement?: Record<string, string> }} tree
 * @param {{ trashedIds?: Set<string> | string[] }} [options]
 * @returns {object[]}
 */
export function sessionsUnderNode(nodeId, view, tree, options = {}) {
  const trashed = options.trashedIds instanceof Set ? options.trashedIds : new Set(options.trashedIds ?? []);
  const live = view.sessions.filter((session) => !trashed.has(session.id));
  const ids = subtreeOf(nodeId, tree);
  return live.filter((session) => {
    const home = placementOfNode(session, tree);
    return Boolean(home && ids.has(home));
  });
}

// Whether a node can hold a *directory* at all: the root, unfiled, user folders and workspaces are
// structural containers; favorites/todos hold shortcuts, all-sessions is a view, trash a bin, a shortcut a
// reference.
/**
 * @param {any} node
 * @returns {boolean}
 */
function holdsDirectories(node) {
  if (!node) return false;
  if (node.kind === NODE_KINDS.root || node.kind === NODE_KINDS.ungrouped) return true;
  if (node.fixed) return false;
  return node.kind === NODE_KINDS.folder || node.kind === NODE_KINDS.workspace;
}

// Whether a session may be filed directly in this container: unfiled takes the workspace-less ones, a
// workspace its own, and a user folder *inside* a workspace too (a folder layer inside a workspace, and the
// session keeps the workspace's count and colour). The root and a folder outside every workspace refuse —
// that would take the session out of its workspace — and favorites/todos/trash are not homes either.
/**
 * @param {string} nodeId
 * @param {any} node
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {boolean}
 */
function acceptsSessions(nodeId, node, tree) {
  if (nodeId === FIXED_NODES.ungrouped) return true;
  if (!node) return false;
  if (node.kind === NODE_KINDS.workspace) return true;
  if (node.kind === NODE_KINDS.folder && !node.fixed) return nearestWorkspace(nodeId, tree) !== null;
  return false;
}

// The answers a container gives a drag, as one object: `accepts.folder` may a directory land here,
// `accepts.workspace` may one that carries a workspace (R1 from the target's side), `accepts.session` may
// a session be filed here, `accepts.shortcut` may a reference. The client paints a drop target from these
// four booleans alone, so it never needs to know that unfiled is an id or favorites a special case.
/**
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {{ session: boolean, folder: boolean, workspace: boolean, shortcut: boolean }}
 */
function acceptsOf(nodeId, tree) {
  const node = tree.nodes?.[nodeId];
  const folder = holdsDirectories(node);
  return {
    session: acceptsSessions(nodeId, node, tree),
    folder,
    // R1 from the target side: a workspace (or a folder carrying one) lands only where none is above it.
    workspace: folder && node?.kind !== NODE_KINDS.workspace && nearestWorkspace(nodeId, tree) === null,
    shortcut: canHoldShortcuts(node),
  };
}

/**
 * Whether sessions may be dropped on / pasted into one node — stated from the container's side so the
 * client can grey out an invalid target before a drop happens: a session belongs to exactly one workspace
 * (its own node, a folder below it — sub-grouping inside a workspace — or unfiled when DSH gave it none),
 * and the root, a folder outside every workspace and the fixed views all refuse it.
 *
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any> }} tree
 * @returns {boolean}
 */
export function canAcceptSessions(nodeId, tree) {
  return acceptsOf(nodeId, tree).session;
}

/**
 * Whether a subtree contains a workspace, the node itself included: "does moving this drag a workspace
 * along", which is all R1 needs once the target said it cannot take one.
 *
 * @param {string} nodeId
 * @param {{ nodes: Record<string, any>, children: Record<string, string[]> }} tree
 * @returns {boolean}
 */
export function hasWorkspace(nodeId, tree) {
  // Structural only: a shortcut to a workspace is a reference, and moving the
  // folder that holds it does not move that workspace anywhere.
  for (const id of subtreeOf(nodeId, tree, { followReferences: false })) {
    if (tree.nodes?.[id]?.kind === NODE_KINDS.workspace) return true;
  }
  return false;
}

/**
 * Validate a placement: may `nodeId` become a child of `parentId`? Exactly two rules — a workspace never
 * nests inside another (directly or through a folder that moves with it), and a node never moves into its
 * own subtree. Everything else combines freely; session placement is `canAcceptSessions`' own question.
 * Fixed nodes are not the user's to move. The client greys a target out from the decorated fields; the
 * host re-checks here, because a stale client must never write an illegal tree.
 *
 * @param {string} nodeId
 * @param {string} parentId
 * @param {{ nodes: Record<string, any>, children: Record<string, string[]> }} tree
 * @returns {{ ok: true } | { ok: false, code: string, message: string }}
 */
export function canMove(nodeId, parentId, tree) {
  const node = tree.nodes[nodeId];
  const parent = tree.nodes[parentId];
  if (!node) return { ok: false, code: "bad-request", message: `unknown node ${nodeId}` };
  if (!parent) return { ok: false, code: "bad-request", message: `unknown node ${parentId}` };
  if (node.fixed) return { ok: false, code: "bad-request", message: `${nodeId} is a fixed node` };
  if (parentId === nodeId) return { ok: false, code: "bad-request", message: "a node cannot contain itself" };

  const accepts = acceptsOf(parentId, tree);
  // Favorites/todos mirror a set of sessions and trash is the bin: none is a container. Unfiled *is* one, so
  // it stays a legal parent here, exactly as `accepts.folder` says.
  if (!accepts.folder) {
    return { ok: false, code: "bad-request", message: `${parent.name ?? parentId} 不接收目录` };
  }

  // The only structural rule: a workspace may not end up inside another one. "Inside" is transitive, so the
  // check asks the target's ancestor chain; a folder moving into a workspace is fine unless it carries one.
  if (!accepts.workspace) {
    if (node.kind === NODE_KINDS.workspace) {
      return { ok: false, code: "bad-request", message: "工作区不能放进工作区" };
    }
    if (hasWorkspace(nodeId, tree)) {
      return { ok: false, code: "bad-request", message: "这个文件夹里有工作区，放进去会变成工作区套工作区" };
    }
  }

  // Refuse a cycle — structural only, so a shortcut into the node it points at is not one.
  for (const id of subtreeOf(nodeId, tree, { followReferences: false })) {
    if (id === parentId) {
      return { ok: false, code: "bad-request", message: "不能把目录放进它自己的子目录" };
    }
  }

  return { ok: true };
}

/**
 * @param {any} node
 * @returns {string} the scope mode its list pane uses
 */
export function scopeOf(node) {
  switch (node?.kind) {
    case NODE_KINDS.all:
      return SCOPE_MODES.all;
    case NODE_KINDS.favorites:
      return SCOPE_MODES.favorites;
    case NODE_KINDS.todos:
      return SCOPE_MODES.todos;
    case NODE_KINDS.trash:
      return SCOPE_MODES.trash;
    case NODE_KINDS.root:
      return SCOPE_MODES.none;
    case NODE_KINDS.shortcut:
      // A reference to a session is one row and nothing else; a reference to a
      // folder or workspace shows what it points at (see `subtreeOf`).
      return node.shortcutKind === "session" ? SCOPE_MODES.none : SCOPE_MODES.tree;
    default:
      return SCOPE_MODES.tree;
  }
}

/**
 * Attach the derived answers to every node, in place. Called once by `buildTree`, so `/bootstrap` ships the
 * answers instead of the questions: the client reads `node.accepts` / `node.scope` / `node.ref` and holds
 * no rule of its own.
 *
 * @param {{ nodes: Record<string, any>, children: Record<string, string[]> }} tree
 * @returns {{ nodes: Record<string, any>, children: Record<string, string[]> }} the same tree
 */
export function decorateTree(tree) {
  for (const [id, node] of Object.entries(tree.nodes ?? {})) {
    node.accepts = acceptsOf(id, tree);
    node.hasWorkspace = hasWorkspace(id, tree);
    // The workspace a node *belongs to*, for a new session started inside a folder: derived, never stored,
    // and deliberately not named `workspaceId` — that one means "this node *is* a workspace".
    node.homeWorkspaceId = nearestWorkspace(id, tree);
    node.ref = shortcutTargetNodeId(node, tree);
    node.scope = scopeOf(node);
  }
  return tree;
}
