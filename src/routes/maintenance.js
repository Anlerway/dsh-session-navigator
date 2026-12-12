// routes group maintenance (7 routes)
import { deleteWorkspace, renameSession } from "../host/actions.js";
import { moveSessions } from "../host/move.js";
import { emptyTrash, purgeSessions, restoreSessions, trashSessions } from "../host/trash.js";
import { assertStandalone, badRequest, trashClosure, withBoundChildren } from "../routes/shared.js";
import { requireIdArray, requireText } from "../validate.js";

export const maintenanceRoutes = {

  /** Move or copy across workspaces. `{ ids, target: { workspaceId }, copy? }` gives the payload a new home (header cwd rewritten, directories moved) and swaps the registry bookkeeping in the same transaction, see src/host/move.js. `copy: true` writes a second, independent session under a new id. Failure codes bad-request, session-not-found. */
  "POST /move": async (api, req) => {
    // Cut and copy: a subagent may be moved or copied on its own, because its log is an ordinary session directory and the host transcript points at ids that do not change. Moving the parent takes its children along (followChildren in src/host/move.js), so one run is never split across two workspaces.
    return moveSessions(api, req.body ?? {});
  },

  /** Move a session to the trash. This is a real move: the session directory leaves the sessions tree DSH walks, so it disappears from the DSH sidebar as well; the trash is a trash and not a filter, which is why restore has to put the payload back where it came from (see src/host/trash.js). */
  "POST /trash": async (api, req) => {
    // The batch has to name something here: withBoundChildren turns unresolvable ids into an empty table, and deleting nothing is a malformed request.
    const ids = requireIdArray(req.body?.ids, "ids", { message: "ids must be a non-empty array", emptyWhen: "input" });
    // A subagent can be trashed on its own: trashing moves the payload and restore puts it back, the run of the parent is untouched and the transcript still resolves the delegation it points at, and a child nobody wants does not have to live as long as its parent. The cascade below keeps the other direction: trashing a parent takes every child under it in the same call.
    return trashSessions(api, await withBoundChildren(api, ids));
  },

  /** Put them back. Ids that are not in the trash are skipped, not reported. */
  "POST /restore": async (api, req) => restoreSessions(api, await trashClosure(api, req.body?.ids)),

  /** Delete the payload for good. */
  "POST /purge": async (api, req) => purgeSessions(api, await trashClosure(api, req.body?.ids)),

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
