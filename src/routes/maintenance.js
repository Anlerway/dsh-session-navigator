// routes group maintenance (7 routes)
import { deleteWorkspace, renameSession } from "../host/actions.js";
import { moveSessions } from "../host/move.js";
import { emptyTrash, purgeLiveSessions, purgeSessions, restoreSessions, trashSessions } from "../host/trash.js";
import { assertStandalone, badRequest, trashClosure, withBoundChildren } from "../routes/shared.js";
import { requireIdArray, requireText } from "../validate.js";

export const maintenanceRoutes = {

  /** Move or copy across workspaces. `{ ids, target: { workspaceId }, copy? }` transfers workspace membership through DSH's public registry without relocating logs, headers or directories, see src/host/move.js. `copy: true` forks an independent session through the public SessionController under a new id. Each session reports its own result; failure codes include bad-request, session-not-found and capability-missing. */
  "POST /move": async (api, req) => {
    // Cut and copy act on the named ids, including a subagent: membership belongs to each session id and DSH's parent transcript keeps resolving that id. No child log or header is relocated and there is no payload cascade.
    return moveSessions(api, req.body ?? {});
  },

  /** Move a session to the trash. This is a real payload move: the session directory leaves the sessions tree DSH walks, so it disappears from the DSH sidebar as well; restore puts the payload back where it came from. A session still open in DSH is refused before any file is touched (see src/host/trash.js). */
  "POST /trash": async (api, req) => {
    // The batch has to name something here: withBoundChildren turns unresolvable ids into an empty table, and deleting nothing is a malformed request.
    const ids = requireIdArray(req.body?.ids, "ids", { message: "ids must be a non-empty array", emptyWhen: "input" });
    // A cold child can be trashed on its own: only its payload moves, and DSH's parent transcript still resolves the delegation by id. The cascade below keeps the other direction: trashing a parent includes every child under it in the same call. Each session still open in DSH is refused individually without moving its payload.
    return trashSessions(api, await withBoundChildren(api, ids));
  },

  /** Put them back. Ids that are not in the trash are skipped, not reported. */
  "POST /restore": async (api, req) => restoreSessions(api, await trashClosure(api, req.body?.ids)),

  /** Delete the payload for good. With `direct: true` the ids are live sessions: they are moved to the safety backup and purged immediately under one queue, so success never leaves them in the bin. Ordinary purge only addresses existing trash entries and expands their bound children. */
  "POST /purge": async (api, req) => req.body?.direct === true
    ? purgeLiveSessions(api, await withBoundChildren(api, req.body?.ids))
    : purgeSessions(api, await trashClosure(api, req.body?.ids)),

  /** Empty the trash in one call. */
  "POST /trash/empty": async (api) => emptyTrash(api),

  /** Rename a session. This is the DSH rename: it appends a user-authored `session/title` event that outranks automatic title generation, so the name survives later turns; no sidecar is written. Failure code bad-request. */
  "POST /sessions/:id/rename": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    // A title belongs to the whole run of the parent session: renaming the delegation would leave the parent transcript and its own label out of step.
    await assertStandalone(api, sessionId);
    const title = requireText(req.body?.title, "title");
    return renameSession(api, sessionId, title);
  },

  /** Drop a workspace registration. DSH keeps the directory and every session log, only the group entry disappears and the sessions fall back to ungrouped, which is what native removal means, so there is no homemade unlink here. Failure codes bad-request, workspace/not-found. */
  "POST /workspaces/:id/delete": async (api, req) => {
    const workspaceId = String(req.params.id ?? "");
    if (!workspaceId) throw badRequest("workspace id is required");
    return deleteWorkspace(api, workspaceId);
  },
};
