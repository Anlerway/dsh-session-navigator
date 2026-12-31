// routes group library (10 routes)
import { FIXED_NODES, PLUGIN_ID } from "../constants.js";
import { addLibraryTag, isAnnotationId, patchAnnotation, removeLibraryTag, tagIndex, tagVocabulary } from "../domain/annotations.js";
import { sessionStateOf } from "../domain/session-state.js";
import { normalizeSettings } from "../domain/settings.js";
import { sortedEntries, trashedSessionOf } from "../domain/trash.js";
import { WINDOWS_REVEAL_SCRIPT } from "../host/actions.js";
import { nativeRevealAvailable } from "../host/native-reveal.js";
import { warmRevealAgent } from "../host/reveal-agent.js";
import { searchSessionContent, searchSessionWithin } from "../plugin-runtime.js";
import { assertStandalone, badRequest, expectedRevision, serializeWorkspaces, shortcutSessionTargets, withHome } from "../routes/shared.js";
import { codedError } from "../store/sidecar.js";
import { requireText } from "../validate.js";

export const libraryRoutes = {

  /** Everything the panel needs in one call. The header scan goes through a TTL cache; `?refresh=1` (the refresh button, the client after a change) forces a full rescan. */
  "GET /bootstrap": async (api, _req, _res, query) => {
    // Show in folder is the action most likely to be wanted right after the panel opens, so the persistent PowerShell is started in the background first: the first click then costs about 150ms instead of 1.8s.
    if (process.platform === "win32" && !nativeRevealAvailable()) {
      warmRevealAgent(WINDOWS_REVEAL_SCRIPT);
    }
    const snapshot = await api.reader.snapshot({ refresh: query?.get("refresh") === "1" });
    const [annotations, settings, tree, trash] = await Promise.all([
      api.documents.annotations.read(),
      api.documents.settings.read(),
      api.documents.tree.read(),
      api.documents.trash.read(),
    ]);
    return {
      hello: { plugin: PLUGIN_ID, schema: 1 },
      capabilities: await api.capabilities(),
      workspaces: serializeWorkspaces(snapshot.registry),
      // Each session carries the container it is displayed in (R2) and whether that placement is virtual; the host derives it once.
      sessions: withHome(snapshot.sessions, snapshot.tree),
      // The log of an archived session has left the DSH sessions tree, so the merged view cannot describe it; the index entry is the only description left, which is why it snapshots the title.
      trashed: sortedEntries(trash.entries).map(trashedSessionOf),
      tree: snapshot.tree,
      // tagLibrary is the vocabulary of the selector (presets first, then tags that exist only on sessions); tags stays a plain usage index for the list.
      tags: tagIndex(annotations),
      tagLibrary: tagVocabulary(annotations),
      // Favourite and todo store shortcuts and their membership is read from the tree; the sidecar annotation flags only feed the one-time migration (see src/host/flags.js).
      favorites: shortcutSessionTargets(snapshot.tree, FIXED_NODES.favorites),
      todos: shortcutSessionTargets(snapshot.tree, FIXED_NODES.todos),
      settings: normalizeSettings(settings),
      revisions: {
        tree: tree.revision,
        annotations: annotations.revision,
        settings: settings.revision,
      },
      stats: snapshot.stats,
      scannedAt: snapshot.scannedAt,
    };
  },

  /** Tag vocabulary: the shared tag library first (in creation order), then the tags that are used on sessions only; `tags` is a plain usage index. */
  "GET /tags": async (api) => {
    const annotations = await api.documents.annotations.read();
    return { tags: tagIndex(annotations), library: tagVocabulary(annotations) };
  },

  /** Search the prompt/response fields through DSH's session search service. */
  "GET /search/content": async (api, req, _res, query) =>
    searchSessionContent(api, query?.get("q"), {
      limit: query?.get("limit"),
      signal: req?.signal,
      continuation: query?.get("continuation") === "1",
    }),

  /** Related prompt/response hits for one visible session, through DSH's own index. */
  "GET /search/session": async (api, req, _res, query) =>
    searchSessionWithin(api, query?.get("sessionId"), query?.get("q"), {
      limit: query?.get("limit"),
      signal: req?.signal,
    }),

  /** Add a tag to the shared tag library (the user's own vocabulary). */
  "POST /tags": async (api, req) => {
    const tag = requireText(req.body?.tag, "tag");
    const document = await api.documents.annotations.mutate(
      (draft) => {
        draft.tags = addLibraryTag(draft.tags, tag);
      },
      expectedRevision(req, api),
    );
    return { tag, library: tagVocabulary(document), revision: document.revision };
  },

  /** Delete a tag from the library; sessions that already carry it keep their own. */
  "DELETE /tags/:tag": async (api, req) => {
    const tag = String(req.params.tag ?? "");
    if (!tag) throw badRequest("tag is required");
    const document = await api.documents.annotations.mutate(
      (draft) => {
        draft.tags = removeLibraryTag(draft.tags, tag);
      },
      expectedRevision(req, api),
    );
    return { tag, library: tagVocabulary(document), revision: document.revision };
  },

  /** Change the annotations of one session (tags, note, favourite, todo); failure codes bad-request, subagent-unsupported, session-not-found. */
  "PATCH /annotations/:id": async (api, req) => {
    const id = String(req.params.id ?? "");
    if (!id) throw badRequest("session id is required");
    // The annotation document is keyed by session id: `__proto__` and friends would write the prototype of the object instead of a record.
    if (!isAnnotationId(id)) throw badRequest("session id is not a valid id");
    // Favourite, todo, tags and note are the user view of a session; a subagent is part of the run of its parent, so the view hangs on the parent.
    await assertStandalone(api, id);
    const patch = req.body && typeof req.body === "object" ? req.body : {};
    // Favourite and todo are stored as shortcuts, one fact one source: accepting them here would write a copy nobody reads, so the toggle reports success while nothing changes.
    const misplaced = ["favorite", "todo"].filter((key) => key in patch);
    if (misplaced.length > 0) {
      throw badRequest(`${misplaced.join(" / ")} is a shortcut, not an annotation; use POST /shortcuts`);
    }
    // The view only shows rows it knows: an id that is neither in the list nor an entry in the bin would stay here forever.
    const [snapshot, trash] = await Promise.all([api.reader.snapshot({}), api.documents.trash.read()]);
    const known = snapshot.sessions.some((session) => session.id === id) || Boolean(trash.entries?.[id]);
    if (!known) throw codedError("session-not-found", `unknown session ${id}`);
    const document = await api.documents.annotations.mutate(
      (draft) => {
        patchAnnotation(draft, id, patch, Date.now());
      },
      expectedRevision(req, api),
    );
    return {
      id,
      annotation: document.sessions[id] ?? null,
      revision: document.revision,
      tags: tagIndex(document),
      // Membership of favourite and todo belongs to the tree: answering from the annotation document would describe a copy nobody writes any more.
      favorites: shortcutSessionTargets(snapshot.tree, FIXED_NODES.favorites),
      todos: shortcutSessionTargets(snapshot.tree, FIXED_NODES.todos),
    };
  },

  /** The state of one session in the sidebar, for the buttons in the DSH session header and row menu - that UI sits outside the panel, has no bootstrap snapshot and will not download the whole library for three booleans. The answer is everything a toggle needs: the two annotation flags, the archived ownership DSH reports, whether the log is in the bin; re-read after every write, so a refused toggle shows the real state. */
  "GET /session-state/:id": async (api, req) => {
    const id = String(req.params.id ?? "");
    if (!id) throw badRequest("session id is required");
    const [tree, trash, snapshot] = await Promise.all([
      api.documents.tree.read(),
      api.documents.trash.read(),
      api.reader.snapshot({}),
    ]);
    // Favourite and todo are read from the shortcuts, as in the panel.
    return sessionStateOf({ shortcuts: tree.shortcuts, trash, sessions: snapshot.sessions }, id);
  },
};
