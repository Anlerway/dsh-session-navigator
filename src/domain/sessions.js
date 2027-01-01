/**
 * dsh-session-navigator — session view model: one pure function merges the three read paths
 * (L2 headers decide existence and identity, the L1 projcache may only fill fields, the workspace
 * registry owns DSH's archived/pinned sets) into the flat list the UI renders. Synchronous, I/O-free.
 */

import { workspaceLabel } from "./tree.js";

/**
 * DSH's own display-title rule, reproduced so the explorer shows exactly what the sidebar shows:
 * title → cwd directory name → id.
 *
 * @param {object} session
 * @returns {string}
 */
export function displayTitleOf(session) {
  const title = typeof session?.title === "string" ? session.title.trim() : "";
  if (title) return title;
  const cwd = typeof session?.cwd === "string" ? session.cwd.trim() : "";
  if (cwd) {
    const trimmed = cwd.replace(/[\\/]+$/, "");
    const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    const base = index === -1 ? trimmed : trimmed.slice(index + 1);
    if (base) return base;
  }
  return session?.id ?? "(unknown)";
}

// `createdAt` + the log format are the identity witness: a mismatch means the cache belongs to a
// recycled id (or a rewritten log) and is dropped, not merged. `cwd` is deliberately not compared:
// workspace membership is independent of it, and DSH may update the cached header separately.
/**
 * @param {object} identity cache `record.identity`
 * @param {object} header session header
 * @returns {boolean}
 */
function identityMatches(identity, header) {
  if (!identity || !header) return false;
  if (Number.isFinite(identity.createdAt) && Number.isFinite(header.createdAt) && identity.createdAt !== header.createdAt) return false;
  if (Number.isFinite(identity.formatVersion) && Number.isFinite(header.formatVersion) && identity.formatVersion !== header.formatVersion) return false;
  return true;
}

/**
 * Build the merged session list.
 *
 * @param {object} input
 * @param {Map<string, object>} input.headers sessionId → header (L2)
 * @param {Map<string, { version: number, facts: object }>} input.projcache sessionId → cache entry (L1)
 * @param {{ workspaces: Map<string, any>, archivedSessionIds: string[], pinnedSessionIds: string[] } | null} input.registry
 * @param {Set<string>} [input.running] ids with a live session in this process
 * @param {Map<string, { turnStart: boolean | null }>} [input.logFacts]
 *   sessionId → whether the log itself ever held a turn
 * @param {Record<string, any>} [input.annotations] sessionId → sidecar annotation
 * @returns {{ sessions: object[], stats: { total: number, withCache: number, headerOnly: number, cacheRejected: number } }}
 */
export function buildSessionView(input) {
  const { headers, projcache, registry, running, logFacts, annotations } = input;
  const archived = new Set(registry?.archivedSessionIds ?? []);
  const pinned = new Set(registry?.pinnedSessionIds ?? []);

  /** @type {Map<string, string>} sessionId → workspaceId */
  const workspaceOf = new Map();
  /** @type {Map<string, string>} lower-cased workspace path → workspaceId */
  const workspaceByPath = new Map();
  for (const [workspaceId, workspace] of registry?.workspaces ?? new Map()) {
    for (const sessionId of workspace.sessionIds ?? []) {
      if (!workspaceOf.has(sessionId)) workspaceOf.set(sessionId, workspaceId);
    }
    const path = typeof workspace?.path === "string" ? workspace.path.replace(/[\\/]+$/, "") : "";
    if (path && !workspaceByPath.has(path.toLowerCase())) workspaceByPath.set(path.toLowerCase(), workspaceId);
  }

  // The label a workspace id is shown under: `workspaceLabel` translates DSH's literal
  // "default-workspace" id into the user-facing name and passes every other title through.
    /**
   * @param {string | null} workspaceId
   * @returns {string | null}
   */
  const titleOfWorkspace = (workspaceId) =>
    workspaceId
      ? workspaceLabel(
          registry?.workspaces.get(workspaceId)?.title,
          registry?.workspaces.get(workspaceId)?.path,
          workspaceId,
          workspaceId === registry?.defaultWorkspaceId,
        )
      : null;

  let withCache = 0;
  let headerOnly = 0;
  let cacheRejected = 0;
  /** @type {object[]} */
  const sessions = [];

  for (const [id, header] of headers) {
    const cached = projcache?.get(id);
    let facts = null;
    if (cached) {
      if (identityMatches(cached.facts.identity, header)) {
        facts = cached.facts;
        withCache += 1;
      } else {
        cacheRejected += 1;
      }
    }
    if (!facts) headerOnly += 1;

    const workspaceId = workspaceOf.get(id) ?? null;
    const createdAt = header.createdAt ?? facts?.createdAt ?? null;
    const lastPromptAt = facts?.lastPromptAt ?? null;
    // Two ideas share the word "favorite" in the UI: `pinned` is DSH's own pin, `favorite` is this plugin's
    // sidecar flag; they are kept apart so neither overwrites the other.
    const annotation = annotations?.[id] ?? null;
    // The log is the witness for whether a turn was ever started, which the cache only knows for sessions DSH
    // listed itself. Liveness is not read from the log — DSH decides it in memory and reports that state.
    const logFact = logFacts?.get(id) ?? null;
    const session = {
      id,
      workspaceId,
      workspaceTitle: titleOfWorkspace(workspaceId),
      title: facts?.title ?? null,
      displayTitle: displayTitleOf({ title: facts?.title, cwd: header.cwd, id }),
      createdAt,
      lastPromptAt,
      activityAt: Math.max(createdAt ?? 0, lastPromptAt ?? 0) || null,
      cwd: header.cwd ?? facts?.cwd ?? null,
      agentPreset: header.agentPreset ?? facts?.agentPreset ?? null,
      isSeeded: header.isSeeded,
      delegationDepth: header.delegationDepth ?? 0,
      parentSession: header.parentSession ?? null,
      origin: header.origin ?? null,
      // A subagent is a delegation, and DSH creates one two ways: `dsh-subagent` stamps
      // origin:"subagent", while in-process team members only persist delegationDepth. Either
      // signal counts; a fork is neither (depth 0, parentSession + isSeeded), so it stays a
      // sibling of its source (user instruction, 2026-10-18).
      isSubagent:
        header.origin === "subagent" ||
        (header.origin === null && (header.delegationDepth ?? 0) > 0),
      // A log that has ever held a turn is not blank; a log whose head was never read falls back
      // to the cache.
      blank: logFact?.turnStart === true ? false : logFact?.turnStart === false ? true : (facts?.blank ?? null),
      stats: facts?.stats ?? null,
      tokenUsage: facts?.tokenUsage ?? null,
      contextPressure: facts?.contextPressure ?? null,
      modelSelection: facts?.modelSelection ?? null,
      archived: archived.has(id),
      pinned: pinned.has(id),
      running: running?.has(id) ?? false,
      hasCache: Boolean(facts),
      formatVersion: header.formatVersion ?? null,
      sizeBytes: header.sizeBytes ?? null,
      // The host path, so the export route can read the log without a second directory walk; the
      // client never opens it.
      logPath: header.logPath ?? null,
      tags: annotation?.tags ?? [],
      note: annotation?.note ?? "",
      favorite: annotation?.favorite === true,
      todo: annotation?.todo === true,
    };
    sessions.push(session);
  }

  // A child whose parent is not in the listing would render as an orphan row with a child badge and no parent to
  // nest under, so the relation is kept only when it is resolvable.
  const ids = new Set(sessions.map((session) => session.id));
  for (const session of sessions) {
    if (session.parentSession && !ids.has(session.parentSession)) session.parentSession = null;
  }

  // A child's workspace. DSH's registry only lists sessions a user opened from a workspace; every child of a
  // delegated run is created by its parent, so it arrives with `workspaceId: null`. A child inherits down the
  // whole parent chain, else falls back to an exact cwd match; a fork never moves.
  const byId = new Map(sessions.map((session) => [session.id, session]));
  /** @type {Map<string, { workspaceId: string, workspaceTitle: string | null } | null>} */
  const inherited = new Map();

  /** @param {object} session
   * @param {Set<string>} seen ids already on this chain (cycle guard)
   * @returns {{ workspaceId: string, workspaceTitle: string | null } | null} */
  const homeOfChain = (session, seen) => {
    if (session.workspaceId) {
      return { workspaceId: session.workspaceId, workspaceTitle: session.workspaceTitle ?? titleOfWorkspace(session.workspaceId) };
    }
    if (inherited.has(session.id)) return inherited.get(session.id);
    const parent = session.parentSession ? byId.get(session.parentSession) : null;
    if (!parent || seen.has(parent.id)) {
      inherited.set(session.id, null);
      return null;
    }
    seen.add(session.id);
    const found = homeOfChain(parent, seen);
    inherited.set(session.id, found);
    return found;
  };

  for (const session of sessions) {
    if (!session.isSubagent || session.workspaceId) continue;
    let home = homeOfChain(session, new Set([session.id]));
    if (!home && typeof session.cwd === "string") {
      const path = session.cwd.replace(/[\\/]+$/, "").toLowerCase();
      const workspaceId = workspaceByPath.get(path);
      if (workspaceId) home = { workspaceId, workspaceTitle: titleOfWorkspace(workspaceId) };
    }
    if (!home) continue;
    session.workspaceId = home.workspaceId;
    session.workspaceTitle = home.workspaceTitle;
  }

  // A child's archived state. `archivedSessionIds` only ever names the parent, so a child's state is derived down
  // the ancestor chain — one fact instead of a write per child. A child archived on its own stays archived.
  /** @type {Map<string, boolean>} */
  const archivedUp = new Map();
    /**
   * @param {object} session
   * @returns {boolean}
   */
  const isArchivedUp = (session) => {
    if (session.archived) return true;
    const memo = archivedUp.get(session.id);
    if (memo !== undefined) return memo;
    // Cycle guard: a chain that loops must not recurse forever.
    archivedUp.set(session.id, false);
    const parent = session.parentSession ? byId.get(session.parentSession) : null;
    const value = parent ? isArchivedUp(parent) : false;
    archivedUp.set(session.id, value);
    return value;
  };
  for (const session of sessions) {
    if (!session.isSubagent) continue;
    session.archived = isArchivedUp(session);
  }

  sessions.sort(compareSessions);

  return {
    sessions,
    stats: { total: sessions.length, withCache, headerOnly, cacheRejected },
  };
}

// Listing order: pinned first, then most recent activity, then title. Archived sessions keep their position in
// the array — the UI greys them out and sinks them, never hiding them.
/**
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
function compareSessions(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const delta = (b.activityAt ?? 0) - (a.activityAt ?? 0);
  if (delta !== 0) return delta;
  return a.displayTitle.localeCompare(b.displayTitle);
}
