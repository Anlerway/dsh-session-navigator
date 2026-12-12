/**
 * Which sessions are live, as the kernel sees it: log files cannot answer "running", and `ctx.sessions` lists what the
 * process *loaded*, which would keep the sidebar lit after a restart. `ctx.agents` has the answer — one agent per live
 * session, `status` running exactly while it drives, and its id is the session id (packages/core/agent/src/index.ts:568).
 */

import { getService } from "../capabilities.js";

/**
 * @typedef {object} LiveSessions
 * @property {Set<string>} running session ids an agent is driving right now
 * @property {Set<string>} idle session ids with an agent that is not driving
 * @property {"agents" | "sessions" | "none"} source which registry answered
 */

/**
 * Read the live-session sets. Every lookup is defensive: a profile without the agent row still has to list, and a
 * throwing registry degrades to "nothing is known to be running" instead of failing `/bootstrap`.
 *
 * @param {any} ctx the plugin context
 * @returns {LiveSessions}
 */
export function liveSessions(ctx) {
  /** @type {Map<string, boolean>} id → running */
  const agents = new Map();
  const registry = getService(ctx, "agents");
  if (registry && typeof registry.list === "function") {
    let list = null;
    try {
      list = registry.list();
    } catch {
      list = null;
    }
    if (Array.isArray(list)) {
      for (const agent of list) {
        const id = idOf(agent);
        if (!id) continue;
        // A replaced agent keeps the same session id and the later registration wins: the registry returns them in
        // registration order.
        agents.set(id, agent?.status === "running");
      }
      return split(agents, "agents");
    }
  }

  // No agent registry: only the session registry is left, and it cannot tell running from idle, so nothing is reported
  // as running — a false "running" is worse than none, since it blocks archive and delete.
  const sessions = getService(ctx, "sessions");
  if (!sessions) return { running: new Set(), idle: new Set(), source: "none" };
  for (const id of sessionIdsOf(sessions)) agents.set(id, false);
  return split(agents, "sessions");
}

/**
 * Session ids the registry holds, accepting both shapes it exposes.
 * @param {any} sessions
 * @returns {string[]}
 */
function sessionIdsOf(sessions) {
  try {
    if (Array.isArray(sessions.ids)) return sessions.ids.map(String);
    if (typeof sessions.list !== "function") return [];
    const listed = sessions.list();
    if (!Array.isArray(listed)) return [];
    const ids = [];
    for (const entry of listed) {
      const id = typeof entry === "string" ? entry : idOf(entry);
      if (id) ids.push(id);
    }
    return ids;
  } catch {
    /* A registry that cannot be read means nothing is known to be live. */
    return [];
  }
}

/**
 * @param {any} agent
 * @returns {string | null}
 */
function idOf(agent) {
  const raw = agent?.id ?? agent?.session?.id;
  if (raw === undefined || raw === null) return null;
  const id = String(raw);
  return id === "" ? null : id;
}

/**
 * @param {Map<string, boolean>} statuses
 * @param {LiveSessions["source"]} source
 * @returns {LiveSessions}
 */
function split(statuses, source) {
  /** @type {Set<string>} */
  const running = new Set();
  /** @type {Set<string>} */
  const idle = new Set();
  for (const [id, isRunning] of statuses) {
    if (isRunning) running.add(id);
    else idle.add(id);
  }
  return { running, idle, source };
}
