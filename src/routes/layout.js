// routes group layout (3 routes)
import { moveNode } from "../domain/folders.js";
import { canAcceptSessions, canMove, nearestWorkspace } from "../domain/tree.js";
import { moveSessions } from "../host/move.js";
import { badRequest, expectedRevision } from "../routes/shared.js";
import { codedError } from "../store/sidecar.js";
import { optionalObject, requireIdArray } from "../validate.js";

export const layoutRoutes = {

  /** Re-home sessions: show a session under another container, moving its payload only when a cross-workspace drop asks for it. DSH derives the workspace from the header `cwd`, so a virtual drop into ungrouped (or back into the same workspace) only writes a grouping override to the sidecar; `move: true` lets a drop onto another workspace (its row or a folder inside it) run the real `/move` transaction first. `{ ids, parent, move? }`: `parent` is a container node id, and omitting it or passing the node the session already lives in clears the override. Failure codes bad-request, session-not-found. */
  "POST /sessions/placement": async (api, req) => {
    const body = optionalObject(req.body);
    const ids = requireIdArray(body.ids, "ids", { message: "ids is required" });
    const parent = typeof body.parent === "string" && body.parent ? body.parent : "";
    // `move: true` turns a cross-workspace drop into a real move: a folder is a sub-group of its own workspace and a session from elsewhere would be refused underneath it, and a workspace row has the same ownership rule. With move the payload changes home into the destination workspace first (header cwd rewritten, directories moved, the same transaction as cut and paste); the placement then puts it in the folder or on the workspace row. Without it this stays purely virtual.
    const wantsMove = body.move === true;
    // One listing answers every question: which ids exist, which are subagents, what the parent accepts, who sits in another workspace.
    const snapshot = await api.reader.snapshot({});
    const known = new Set(snapshot.sessions.map((session) => session.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      // Writing a placement for an id no view holds is an entry that can never be seen or cleared; the selection of the sender is stale.
      throw codedError("session-not-found", `unknown session ${unknown[0]}`);
    }
    // A subagent accepts a placement of its own, it is a row in the list like any other; but the workspace it belongs to still derives from its parent, so this override is a folder position, not a second home.
    const tree = snapshot.tree;
    /** @type {string[]} */
    const moved = [];
    /** @type {{ sessionId: string, code: string, message: string }[]} */
    const failed = [];
    // Checked against the live tree: a placement has to point at a node that can hold a session, otherwise the row disappears from every view.
    if (parent) {
      const node = tree.nodes[parent];
      if (!node) throw badRequest("parent node does not exist");
      if (!canAcceptSessions(parent, tree)) throw badRequest("this container cannot hold sessions");
      const home = nearestWorkspace(parent, tree);
      const byId = new Map(snapshot.sessions.map((session) => [session.id, session]));
      const foreign = ids.filter((id) => {
        const session = byId.get(id);
        return session ? (session.workspaceId ?? null) !== home : false;
      });
      // A folder outside the session's workspace has no valid virtual placement: without `move`
      // refuse it, with `move` change home first. A workspace row is the same destination in that
      // respect: with `move`, a session dropped on another workspace must actually change home,
      // otherwise the placement is ignored by the tree and the row snaps back.
      if (node.kind === "folder" && !node.fixed && foreign.length > 0 && !wantsMove) {
        throw badRequest("这个文件夹只接受它所在工作区里的会话");
      }
      if (wantsMove && home && foreign.length > 0) {
        const outcome = await moveSessions(api, { ids: foreign, target: { workspaceId: home } });
        for (const row of outcome?.results ?? []) {
          if (row && row.ok === false) {
            failed.push({
              sessionId: String(row.sessionId ?? ""),
              code: String(row.code ?? "io-error"),
              message: String(row.message ?? ""),
            });
          } else if (row) moved.push(String(row.sessionId));
        }
      }
    }
    // A session that cannot change home should not be stuffed into the folder it was dropped on: keep the old placement.
    const keep = ids.filter((id) => !failed.some((row) => row.sessionId === id));
    const document = await api.documents.tree.mutate(
      (draft) => {
        draft.sessionPlacement ??= {};
        for (const id of keep) {
          if (parent) draft.sessionPlacement[id] = parent;
          else delete draft.sessionPlacement[id];
        }
      },
      expectedRevision(req, api),
    );
    return {
      ids,
      parent: parent || null,
      revision: document.revision,
      sessionPlacement: document.sessionPlacement ?? {},
      moved,
      failed,
    };
  },

  /** Prime the next session in this folder, the other half of creating one. DSH accepts workspaces only (its sidebar has no level below), so a click inside a folder sends two things: this intent, then the draft request; the intent names the folder and the sessions that already exist, and the host folds the first session that appears in that workspace into it (see src/host/pending-drafts.js). `{ parent }`: a container that can hold sessions and sits inside a workspace; nothing is written here, the reply only says what was recorded. Failure code bad-request. */
  "POST /sessions/placement/pending": async (api, req) => {
    const parent = typeof req.body?.parent === "string" ? req.body.parent : "";
    if (!parent) throw badRequest("parent is required");
    // Checked against the live tree like a placement: an intent aimed at a node no view draws files the draft into nothing.
    const snapshot = await api.reader.snapshot({});
    const tree = snapshot.tree;
    if (!tree.nodes[parent]) throw badRequest("parent node does not exist");
    if (!canAcceptSessions(parent, tree)) throw badRequest("this container cannot hold sessions");
    const workspaceId = nearestWorkspace(parent, tree);
    if (!workspaceId) throw badRequest("这个位置不在任何工作区里，DSH 没法在那里新建会话");
    return api.pendingDrafts.arm({
      parent,
      workspaceId,
      known: snapshot.sessions.map((session) => session.id),
    });
  },

  /** Move a folder or workspace under a new parent. Failure code bad-request plus whatever `canMove` decides. */
  "POST /nodes/:id/move": async (api, req) => {
    const nodeId = String(req.params.id ?? "");
    const parentId = String(req.body?.parent ?? "");
    if (!parentId) throw badRequest("parent is required");
    const snapshot = await api.reader.snapshot({});
    const verdict = canMove(nodeId, parentId, snapshot.tree);
    if (!verdict.ok) throw codedError(verdict.code, verdict.message);
    const document = await api.documents.tree.mutate(
      (draft) => {
        moveNode(draft, nodeId, parentId);
      },
      expectedRevision(req, api),
    );
    return { nodeId, parent: parentId, revision: document.revision };
  },
};
