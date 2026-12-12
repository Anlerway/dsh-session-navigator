// helpers shared by routes: view assembly, the subagent guard, If-Match parsing, request body narrowing.
import { FIXED_NODES } from "../constants.js";
import { boundIds, withDescendants } from "../domain/subagents.js";
import { workspaceNodeId } from "../domain/tree.js";
import { samePath } from "../paths.js";
import { codedError } from "../store/sidecar.js";
import { rejectUnknownKeys, requireEnum, requireObject, requireText } from "../validate.js";

/** Mark every session with the container it is displayed in: `home` is the resolved result (workspace, user folder or ungrouped, and null when the workspace it points at is gone), and `homeOverride` says a sidecar moved it out rather than DSH placing it. The client sorts, groups and drops using only these two fields.
 * @param {object[]} sessions merged session view
 * @param {{ sessionHome?: Record<string, string>, sessionPlacement?: Record<string, string> }} tree
 * @returns {object[]} */
export function withHome(sessions, tree) {
  const home = tree?.sessionHome ?? {};
  const placement = tree?.sessionPlacement ?? {};
  return sessions.map((session) => {
    const homeId = home[session.id] ?? null;
    const explicit = typeof placement[session.id] === "string";
    // A delegation without a placement of its own shows in the container of its parent (see domain/tree.js); the client has to tell it apart from a stored row, because clearing a placement is a write only when one exists.
    const own = session.workspaceId ? workspaceNodeId(session.workspaceId) : FIXED_NODES.ungrouped;
    return {
      ...session,
      home: homeId,
      homeOverride: explicit,
      homeInherited: !explicit && Boolean(homeId) && session.isSubagent === true && homeId !== own,
    };
  });
}

/** Refuse to touch a subagent session on its own: delete, move, copy and cut, favourite, todo, rename, fork and archive all rewrite the store and are refused here; hiding the action in the UI is a courtesy, this is the rule. Reads, openings and the parent's own operations are unaffected, and the parent reaches its subagents by cascade or derivation (see domain/subagents.js).
 * @param {PluginApi} api
 * @param {unknown} ids one id or a list of them
 * @param {any} [snapshot] a snapshot the caller already read, so a route that
 * @returns {Promise<string[]>} the ids that are *not* bound (for cascading) */
export async function assertStandalone(api, ids, snapshot) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id !== "");
  if (list.length === 0) return [];
  const view = snapshot ?? (await api.reader.snapshot({}));
  const bound = boundIds(view.sessions, list);
  if (bound.length > 0) {
    const first = bound[0];
    throw codedError(
      "subagent-unsupported",
      bound.length === 1
        ? `${first} 是子智能体：它跟随父会话，不能单独操作。请打开父会话再处理。`
        : `其中 ${bound.length} 个是子智能体（如 ${first}）：它们跟随父会话，不能单独操作。`,
    );
  }
  return list;
}

/** Expand the ids of parent sessions to every subagent below them, so one operation covers the whole delegation chain (the cascade into the bin).
 * @param {PluginApi} api
 * @param {unknown} ids
 * @returns {Promise<string[]>} */
export async function withBoundChildren(api, ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id !== "");
  if (list.length === 0) return [];
  const snapshot = await api.reader.snapshot({});
  return withDescendants(snapshot.sessions, list);
}

/** Expand `ids` to the subagents that go into the bin with them.
 * @param {PluginApi} api
 * @param {unknown} ids
 * @returns {Promise<string[]>} */
export async function trashClosure(api, ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => typeof id === "string" && id !== "");
  if (list.length === 0) return [];
  const index = await api.documents.trash.read().catch(() => ({ entries: {} }));
  const entries = index?.entries ?? {};
  /** @type {Map<string, string[]>} */
  const children = new Map();
  for (const [id, entry] of Object.entries(entries)) {
    const parent = typeof entry?.parentSession === "string" && entry.parentSession !== "" ? entry.parentSession : null;
    if (!parent) continue;
    const bucket = children.get(parent);
    if (bucket) bucket.push(id);
    else children.set(parent, [id]);
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  const queue = [...list];
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return out;
}

/** The revision a mutating request expects: `If-Match` is the header form, `revision` in the body is the JSON form, and both missing means last writer wins. A header that is present but is not a revision is a 400 - it must not silently degrade into no expectation.
 * @param {any} req
 * @param {PluginApi} api
 * @returns {number | undefined} */
export function expectedRevision(req, _api) {
  const header = req.headers?.["if-match"];
  if (typeof header === "string") {
    const raw = header.trim();
    // `*` means any current representation; a revision check cannot express it, so treat it as no expectation.
    if (raw !== "" && raw !== "*") {
      // Weak tags (`W/\u00223\u0022`) only describe how to compare, not the identity, so they have to be stripped, or `Number()` yields NaN and the conditional write becomes unconditional.
      const tag = raw.replace(/^W\//i, "").replace(/"/g, "").trim();
      // An empty entity tag says nothing; only the empty string means no expectation, which is not the same as revision 0, the legal revision of a sidecar that was never written.
      if (tag !== "") {
        if (!/^\d+$/.test(tag)) throw badRequest(`unparseable If-Match: ${raw}`);
        return Number(tag);
      }
    }
  }
  const body = req.body?.revision;
  if (Number.isFinite(body)) return body;
  return undefined;
}

/** The sessions a shortcut container references, as a plain list of ids (for callers such as `/bootstrap` that only want ids).
 * @param {any} tree derived tree
 * @param {string} container node id of the container (f-favorites / f-todos)
 * @returns {string[]} session ids referenced there */
export function shortcutSessionTargets(tree, container) {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const node of Object.values(tree?.nodes ?? {})) {
    if (!node || node.kind !== "shortcut" || node.shortcutKind !== "session") continue;
    if (node.parent !== container) continue;
    if (typeof node.targetId === "string" && node.targetId) ids.add(node.targetId);
  }
  return [...ids];
}

/** @returns {string} a short id for a new folder, unlikely to collide. */
export function newId() {
  return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

/**
 * @param {any} registry normalized registry (service or file)
 * @returns {{ workspaces: object[] }}
 */
export function serializeWorkspaces(registry) {
  if (!registry) return { workspaces: [] };
  return {
    workspaces: registry.workspaceIds
      .map((id) => registry.workspaces.get(id))
      .filter(Boolean)
      .map((workspace) => ({
        id: workspace.id,
        title: workspace.title,
        path: workspace.path,
        sessionIds: workspace.sessionIds,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      })),
  };
}

/**
 * @param {string} message
 * @returns {Error & { code: string }}
 */
export function badRequest(message) {
  return codedError("bad-request", message);
}

/** Narrow the body of the component download and retry requests to the keys the installer really reads: `source` (mirror / github) or `borrowed` (the path of a runtime another plugin has already installed, from /component/scan). Silently ignoring the other keys would let the caller believe a choice took effect that was never read.
 * @param {any} body
 * @returns {{ source?: "mirror" | "github" }} */
export function installInput(body) {
  if (body === undefined || body === null) return {};
  requireObject(body, "body");
  // A typo has to fail here, otherwise it starts a 150 MB download instead of saying it is not recognised.
  rejectUnknownKeys(body, ["source", "borrowed"], "install option");
  const input = {};
  if (body.source !== undefined) {
    input.source = requireEnum(body.source, ["mirror", "github"], "source", { unknown: "install source" });
  }
  if (body.borrowed !== undefined) {
    input.borrowed = requireText(body.borrowed, "borrowed", { message: "borrowed must be a runtime path" });
  }
  return input;
}

/** Whether `path` is a directory this plugin already displays - a session cwd or a workspace directory, nothing else. The same snapshot the tree is built from: a path the UI can show may be opened, anything else is refused.
 * @param {any} api
 * @param {string} path
 * @returns {Promise<boolean>} */
export async function knownDirectory(api, path) {
  const snapshot = await api.reader.snapshot({});
  /** @type {string[]} */
  const known = [];
  for (const session of snapshot.sessions ?? []) {
    if (typeof session?.cwd === "string" && session.cwd) known.push(session.cwd);
  }
  for (const session of snapshot.trashed ?? []) {
    if (typeof session?.cwd === "string" && session.cwd) known.push(session.cwd);
  }
  for (const node of Object.values(snapshot.tree?.nodes ?? {})) {
    const candidate = /** @type {any} */ (node);
    if (candidate?.type === "workspace" && typeof candidate.path === "string" && candidate.path) {
      known.push(candidate.path);
    }
  }
  return known.some((candidate) => {
    try {
      return samePath(candidate, path);
    } catch {
      return false;
    }
  });
}

/** Whether two palettes are identical token by token.
 * @param {Record<string, string>} [a]
 * @param {Record<string, string>} [b]
 * @returns {boolean} */
export function sameTokens(a, b) {
  const left = a ?? {};
  const right = b ?? {};
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => left[key] === right[key]);
}
