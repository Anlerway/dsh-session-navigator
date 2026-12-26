/**
 * Unified manual row order for the tree sidebar. One array per parent, where a key names the *row*:
 * `node:<nodeId>` is a container or shortcut node (a session shortcut stays distinct from its target),
 * and `session:<sessionId>` is a session row. The move is an atomic before/after insertion that never
 * changes placement, shortcut targets or pin state; the legacy order fields remain the default sort.
 */

import { codedError } from '../store/sidecar.js';

/** @param {'node'|'session'} type @param {string} id */
export function sidebarRowKey(type, id) {
  return `${type}:${id}`;
}

/** @param {unknown} raw @returns {{ type: 'node'|'session', id: string } | null} */
export function parseSidebarRowKey(raw) {
  if (typeof raw !== 'string') return null;
  const split = raw.indexOf(':');
  if (split < 0) return null;
  const type = raw.slice(0, split);
  const id = raw.slice(split + 1);
  if ((type !== 'node' && type !== 'session') || !id) return null;
  return { type, id };
}

/** Drop malformed entries instead of letting a corrupt sidecar poison every sort. @param {unknown} raw */
export function normalizeSidebarOrder(raw) {
  /** @type {Record<string, string[]>} */
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [parent, list] of Object.entries(raw)) {
    if (!parent || !Array.isArray(list)) continue;
    const keys = [];
    const seen = new Set();
    for (const key of list) {
      if (!parseSidebarRowKey(key) || seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
    out[parent] = keys;
  }
  return out;
}

/** The pinned marker the client actually draws: a session shortcut borrows its target session's pin. */
function nodePinned(node, pins, sessionById) {
  if (node.shortcutKind === 'session') return sessionById.get(String(node.targetId ?? ''))?.pinned === true;
  return pins[node.id] !== undefined && pins[node.id] !== null;
}

function memberOf(tree, sessions, parent, row) {
  const pins = tree?.pins && typeof tree.pins === 'object' ? tree.pins : {};
  if (row.type === 'node') {
    const node = tree?.nodes?.[row.id];
    if (!node || node.fixed === true || node.parent !== parent) return null;
    return { key: sidebarRowKey('node', row.id), pinned: nodePinned(node, pins, sessions.byId) };
  }
  const session = sessions.byId.get(row.id);
  if (!session || session.blank === true || session.isSubagent === true) return null;
  if (tree?.sessionHome?.[row.id] !== parent) return null;
  return { key: sidebarRowKey('session', row.id), pinned: session.pinned === true };
}

/** Sessions are assessed in their existing default order: pinned first, then latest activity. */
function defaultSessionOrder(sessions) {
  return sessions.list.slice().sort((a, b) => {
    const pin = Number(b.pinned === true) - Number(a.pinned === true);
    if (pin !== 0) return pin;
    const atA = a.activityAt ?? a.lastPromptAt ?? a.createdAt ?? 0;
    const atB = b.activityAt ?? b.lastPromptAt ?? b.createdAt ?? 0;
    return (atB || 0) - (atA || 0);
  });
}

/**
 * Apply an insertion intent `{ parent, item, target, position: 'before'|'after' }` to a draft sidecar.
 * Rejects unknown rows, fixed rows, cross-parent rows and a cross-pin-group insertion; archived/hidden
 * rows stay in the sequence because visibility is a view choice, not a deletion. Leaves `tree` alone.
 */
export function applySidebarRowMove(draft, input, tree, sessionList) {
  const parent = typeof input?.parent === 'string' ? input.parent : '';
  if (!parent || !tree?.nodes?.[parent]) throw codedError('bad-request', 'unknown row parent');
  const item = parseSidebarRowKey(input?.item);
  const target = parseSidebarRowKey(input?.target);
  const position = input?.position === 'before' || input?.position === 'after' ? input.position : '';
  if (!item || !target || !position) throw codedError('bad-request', 'item, target and position are required');
  if (item.type === target.type && item.id === target.id) throw codedError('bad-request', 'a row cannot be placed relative to itself');
  const sessions = { byId: new Map(), list: [] };
  for (const session of Array.isArray(sessionList) ? sessionList : []) {
    if (!session || typeof session.id !== 'string' || session.blank === true || session.isSubagent === true) continue;
    sessions.byId.set(session.id, session);
    sessions.list.push(session);
  }
  const from = memberOf(tree, sessions, parent, item);
  const to = memberOf(tree, sessions, parent, target);
  if (!from) throw codedError('bad-request', 'dragged row does not belong here');
  if (!to) throw codedError('bad-request', 'target row does not belong here');
  if (from.pinned !== to.pinned) throw codedError('bad-request', 'pinned and unpinned rows sort separately');

  // Existing saved keys retain their order. Rows created later join the front of their own pin
  // group, never above pinned rows when they are unpinned. This mirrors the client projection.
  const saved = (normalizeSidebarOrder(draft?.rowOrder)[parent] ?? []).filter((key) => {
    const parsed = parseSidebarRowKey(key);
    return parsed ? Boolean(memberOf(tree, sessions, parent, parsed)) : false;
  });
  const savedSet = new Set(saved);
  const natural = [];
  for (const id of Array.isArray(tree.children?.[parent]) ? tree.children[parent] : []) {
    const member = memberOf(tree, sessions, parent, { type: 'node', id });
    if (member && !savedSet.has(member.key)) natural.push(member);
  }
  for (const session of defaultSessionOrder(sessions)) {
    const member = memberOf(tree, sessions, parent, { type: 'session', id: session.id });
    if (member && !savedSet.has(member.key)) natural.push(member);
  }
  const savedMembers = saved.map((key) => {
    const parsed = /** @type {{ type: 'node'|'session', id: string }} */ (parseSidebarRowKey(key));
    return /** @type {{ key: string, pinned: boolean }} */ (memberOf(tree, sessions, parent, parsed));
  });
  const sequence = [
    ...natural.filter((row) => row.pinned),
    ...savedMembers.filter((row) => row.pinned),
    ...natural.filter((row) => !row.pinned),
    ...savedMembers.filter((row) => !row.pinned),
  ].map((row) => row.key);
  const without = sequence.filter((key) => key !== from.key);
  const at = without.indexOf(to.key);
  if (at < 0) throw codedError('bad-request', 'target row is unavailable');
  without.splice(position === 'before' ? at : at + 1, 0, from.key);
  const order = normalizeSidebarOrder(draft?.rowOrder);
  order[parent] = without;
  draft.rowOrder = order;
  return { parent, item: from.key, target: to.key, position, order: without.slice() };
}
