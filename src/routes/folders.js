// routes group folders (9 routes)
import { createFolder, deleteFolder, renameFolder, reorderNode } from "../domain/folders.js";
import { applyQuickAccessOrder, isBookmarkable } from "../domain/quick-access.js";
import { createShortcut, deleteShortcut, dropShortcutsTo } from "../domain/shortcuts.js";
import { applySidebarRowMove } from "../domain/sidebar-order.js";
import { badRequest, expectedRevision, newId } from "../routes/shared.js";
import { codedError } from "../store/sidecar.js";
import { optionalObject, requireFiniteNumber, requireIdArray, requireText } from "../validate.js";

export const foldersRoutes = {

  /** Atomically insert one sidebar row before/after another row under the same parent. Only the unified manual sequence moves; filing, shortcut targets and pins stay untouched. */
  "POST /sidebar/order": async (api, req) => {
    const expected = expectedRevision(req, api);
    const snapshot = await api.reader.snapshot({});
    if (typeof expected === "number" && snapshot.tree.revision !== expected) {
      throw codedError("revision-conflict", `tree is at revision ${snapshot.tree.revision}, request expected ${expected}`);
    }
    /** @type {any} */
    let moved = null;
    const document = await api.documents.tree.mutate(
      (draft) => {
        moved = applySidebarRowMove(draft, req.body ?? {}, snapshot.tree, snapshot.sessions);
      },
      expected,
    );
    return { ...moved, revision: document.revision };
  },

  /** Create a folder. */
  "POST /folders": async (api, req) => {
    const snapshot = await api.reader.snapshot({});
    const body = req.body ?? {};
    /** @type {string} */
    let created = "";
    const document = await api.documents.tree.mutate(
      (draft) => {
        created = createFolder(draft, { name: body.name, parent: body.parent }, snapshot.tree, newId);
      },
      expectedRevision(req, api),
    );
    return { id: created, folder: document.folders[created], revision: document.revision };
  },

  /** Rename a folder. */
  "PATCH /folders/:id": async (api, req) => {
    const id = String(req.params.id ?? "");
    // A rename without a name is a malformed request, not a no-op: answering 200 would claim a write that did not happen.
    const name = requireText(optionalObject(req.body).name, "name");
    const document = await api.documents.tree.mutate(
      (draft) => {
        renameFolder(draft, id, name);
      },
      expectedRevision(req, api),
    );
    return { id, folder: document.folders[id] ?? null, revision: document.revision };
  },

  /** Delete a folder, lifting its contents to its parent first. */
  "DELETE /folders/:id": async (api, req, _res, query) => {
    const id = String(req.params.id ?? "");
    const snapshot = await api.reader.snapshot({});
    const liftContents = query?.get("lift") !== "0";
    /** @type {any} */
    let result = null;
    const document = await api.documents.tree.mutate(
      (draft) => {
        result = deleteFolder(draft, id, snapshot.tree, { liftContents });
        // A shortcut goes with its target: with the folder gone, the row pointing at it opens nothing.
        dropShortcutsTo(draft, "folder", id);
      },
      expectedRevision(req, api),
    );
    return { ...result, revision: document.revision };
  },

  /** Create a shortcut: `{ kind, targetId, parent? }` is a reference rather than a move (hard rule 5), so the target stays where it is and favorites, todos and any folder can hold the row. */
  "POST /shortcuts": async (api, req) => {
    const snapshot = await api.reader.snapshot({});
    const body = req.body ?? {};
    // Container targets are checked against the tree by the domain; session targets need the list, because a row pointing at a session nobody knows opens nothing.
    if (body.kind === "session") {
      const targetId = String(body.targetId ?? "");
      const trash = await api.documents.trash.read();
      const known = snapshot.sessions.some((session) => session.id === targetId) || Boolean(trash.entries?.[targetId]);
      if (!known) throw codedError("session-not-found", `unknown session ${targetId}`);
    }
    /** @type {string} */
    let created = "";
    const document = await api.documents.tree.mutate(
      (draft) => {
        created = createShortcut(
          draft,
          { kind: body.kind, targetId: body.targetId, parent: body.parent, label: body.label },
          newId,
          snapshot.tree,
        );
      },
      expectedRevision(req, api),
    );
    return { id: created, shortcut: document.shortcuts[created], revision: document.revision };
  },

  /** Drop a shortcut; the target stays. */
  "DELETE /shortcuts/:id": async (api, req) => {
    const id = String(req.params.id ?? "");
    const document = await api.documents.tree.mutate(
      (draft) => {
        deleteShortcut(draft, id);
      },
      expectedRevision(req, api),
    );
    return { removed: id, revision: document.revision };
  },

  /** Pin or unpin a container (folder or workspace). DSH pins sessions only, so a container pin lives in the tree sidecar; both appear in one pinned area but are two stores. Failure codes bad-request, node-not-found. */
  "POST /nodes/:id/pin": async (api, req) => {
    const nodeId = String(req.params.id ?? "");
    if (!nodeId) throw badRequest("node id is required");
    // A pin is a reference: pinning a row that does not exist leaves an entry nobody can ever unpin.
    const snapshot = await api.reader.snapshot({});
    const known = Boolean(snapshot.tree.nodes[nodeId] ?? snapshot.tree.shortcuts?.[nodeId]);
    if (!known) throw codedError("node-not-found", `unknown node ${nodeId}`);
    const pinned = req.body?.pinned !== false;
    const document = await api.documents.tree.mutate(
      (draft) => {
        draft.pins ??= {};
        if (pinned) draft.pins[nodeId] = Date.now();
        else delete draft.pins[nodeId];
      },
      expectedRevision(req, api),
    );
    return { nodeId, pinned, revision: document.revision };
  },

  /** Add a container to quick access (the row of buttons above the directory) or take it out. Stored apart from pinning: a pin ranks a node inside its own tree, a bookmark is a second entrance, and one map for both would blur the two. The host records the order and the client only chooses which nodes may come. Failure code bad-request. */
  "POST /nodes/:id/quick-access": async (api, req) => {
    const nodeId = String(req.params.id ?? "");
    if (!nodeId) throw badRequest("node id is required");
    const on = req.body?.quickAccess !== false;
    const document = await api.documents.tree.mutate(
      (draft) => {
        draft.quickAccess ??= {};
        if (!on) {
          delete draft.quickAccess[nodeId];
          return;
        }
        // Quick access holds only containers the user can open: a view, a reference, or a folder the sidecar does not have would draw a row into nothing.
        if (!isBookmarkable(draft, nodeId)) throw badRequest("this node cannot be bookmarked");
        draft.quickAccess[nodeId] = Date.now();
      },
      expectedRevision(req, api),
    );
    return { nodeId, quickAccess: on, revision: document.revision };
  },

  /** Order a node among its siblings: `{ order }` is the number the sidecar ordering uses. A shortcut and a folder share this write, workspaces sort by `workspaceOrder`, because their rows belong to a workspace band rather than to one parent folder. Failure codes bad-request, node-not-found. */
  "POST /nodes/:id/reorder": async (api, req) => {
    const nodeId = String(req.params.id ?? "");
    if (!nodeId) throw badRequest("node id is required");
    const order = requireFiniteNumber(req.body?.order, "order");
    // `reorderNode` can only rank a node it finds, and a workspace lives in the registry rather than in the document, so it is checked here; otherwise a mistyped id would store an order nobody reads back.
    const before = await api.reader.snapshot();
    const known = Boolean(before.tree.nodes[nodeId] ?? before.tree.shortcuts?.[nodeId]);
    if (!known) throw codedError("node-not-found", `unknown node ${nodeId}`);
    const document = await api.documents.tree.mutate(
      (draft) => {
        reorderNode(draft, nodeId, order);
      },
      expectedRevision(req, api),
    );
    return { nodeId, order, revision: document.revision };
  },

  /** Write the whole quick access row as one ordered list. A bookmark has no `order` of its own, the row is a sequence, so a drop is either an insert (dragged up from the directory) or a reorder, and both mean this is the order now. The host checks every id (`isBookmarkable`) and skips views, shortcuts and folders it does not know instead of answering 400: the gesture comes from a live tree, and one stale row should not void the whole gesture. */
  "POST /quick-access": async (api, req) => {
    const ids = requireIdArray(req.body?.ids, "ids", { allowEmpty: true, message: "ids must be an array of node ids" });
    /** @type {string[]} */
    let order = [];
    /** @type {string[]} */
    let skipped = [];
    const document = await api.documents.tree.mutate(
      (draft) => {
        const result = applyQuickAccessOrder(draft, ids);
        order = result.order;
        skipped = result.skipped;
      },
      expectedRevision(req, api),
    );
    return { order, skipped, quickAccess: document.quickAccess ?? {}, revision: document.revision };
  },
};
