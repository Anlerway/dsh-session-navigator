/**
 * Subagent binding rules: a subagent is a delegation inside one run of its parent session, not a session of
 * the user's. Operations that change the store (delete/move/copy/cut/favorite/todo/rename/fork/archive) are
 * all refused, since they would orphan the parent's history; the parent's operations reach it by cascade.
 */

/**
 * True when the session is a delegation of another one.
 *
 * @param {object|null|undefined} session
 * @returns {boolean}
 */
export function isBound(session) {
  return session?.isSubagent === true;
}

/**
 * Ids of every subagent below `id`, at any depth, parents before children.
 * Cycle-guarded: a corrupt sidecar or a hand-edited header must not hang the route.
 *
 * @param {Array<object>} sessions
 * @param {string} id
 * @returns {string[]}
 */
export function descendantsOf(sessions, id) {
  /** @type {Map<string, string[]>} */
  const children = new Map();
  for (const session of sessions) {
    if (!isBound(session) || !session.parentSession) continue;
    const list = children.get(session.parentSession) ?? [];
    list.push(session.id);
    children.set(session.parentSession, list);
  }
  const out = [];
  const seen = new Set([id]);
  const queue = [...(children.get(id) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return out;
}

/**
 * `ids` plus every subagent below them, deduped, in input order.
 * Ids that name no session are dropped: a child that is not listed cannot be cascaded to.
 *
 * @param {Array<object>} sessions
 * @param {string[]} ids
 * @returns {string[]}
 */
export function withDescendants(sessions, ids) {
  const known = new Set(sessions.map((session) => session.id));
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const child of descendantsOf(sessions, id)) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
    }
  }
  return out;
}

/**
 * The ids in `ids` that are subagents; a standalone operation refuses when this is
 * non-empty and the caller turns the first id into "open the parent instead".
 *
 * @param {Array<object>} sessions
 * @param {string[]} ids
 * @returns {string[]}
 */
export function boundIds(sessions, ids) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return ids.filter((id) => isBound(byId.get(id)));
}
