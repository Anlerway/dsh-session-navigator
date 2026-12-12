// routes group summaries (8 routes)
import { addLibraryTag, isAnnotationId, patchAnnotation, tagVocabulary } from "../domain/annotations.js";
import { normalizeSettings } from "../domain/settings.js";
import { mergeNote, normalizeSummaries, pendingBreakdown, pickTags } from "../domain/summaries.js";
import { renameSession } from "../host/actions.js";
import { assertStandalone, badRequest } from "../routes/shared.js";
import { codedError } from "../store/sidecar.js";
import { requireEnum } from "../validate.js";

export const summariesRoutes = {

  /** AI fields: what is stored, what was spent, which rows are still missing. `pending` is computed on the server so that fill-all and the settings counter can never disagree: [missing field] has exactly one definition (domain/summaries.js > pendingBreakdown), and it looks only at description and tags, so a session renamed by hand still counts as pending - the name is not a summary. */
  "GET /summaries": async (api) => {
    const [document, snapshot, settings] = await Promise.all([
      api.documents.summaries.read(),
      api.reader.snapshot({}),
      api.documents.settings.read(),
    ]);
    const summaries = normalizeSummaries(document);
    const choice = normalizeSettings(settings).summary;
    return {
      sessions: summaries.sessions,
      spend: summaries.spend,
      pending: pendingBreakdown(snapshot.sessions, summaries, choice.fields).ids,
      revision: document.revision,
      // Echo the route that would actually be used: the stored model differs from it once that model leaves the profile.
      choice,
    };
  },

  /** The summary models this profile can use, with their reasoning efforts. `?refresh=1` drops the one-minute cache, which is the refresh button of the settings page, for when a provider was just added in another tab. */
  "GET /summarize/catalog": async (api, _req, _res, query) => {
    // Drop the cache only when the caller says the world changed; a plain page load reuses it.
    if (query?.get("refresh") === "1") api.summarizer.refresh();
    return api.summarizer.catalog(query?.get("refresh") === "1");
  },

  /** Progress, for the settings page and the status bar to poll. The GET has no side effects: during a batch the panel polls once a second and stops as soon as `running` is false. The spend ledger comes along, which is what makes the total visibly climb during a batch. */
  "GET /summarize/state": async (api) => api.summarizer.state(),

  /** Queue one or more sessions for summarization. Body: `{ ids, titles?, lang? }`; titles are the names the panel shows for those rows today (DSH title or user rename), used in progress lines and passed into the prompt as the session title so a summary calls it what the list calls it. */
  "POST /summarize": async (api, req) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const ids = Array.isArray(body.ids) ? body.ids : [];
    return api.summarizer.start(ids, { titles: body.titles, lang: body.lang });
  },

  /** Fill in the fields that are still missing: compute the pending set, then use the same queue. When everything is complete it is refused with `nothing-pending`, so the button can say that instead of starting a run that ends immediately. `skipped` reports how many were already done. Failure code nothing-pending. */
  "POST /summarize/pending": async (api, req) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const [document, snapshot, settings] = await Promise.all([
      api.documents.summaries.read(),
      api.reader.snapshot({}),
      api.documents.settings.read(),
    ]);
    const breakdown = pendingBreakdown(snapshot.sessions, normalizeSummaries(document), normalizeSettings(settings).summary.fields);
    if (breakdown.ids.length === 0) throw codedError("nothing-pending", "所有会话都已经有描述和标签了");
    const titles = {};
    for (const session of snapshot.sessions) {
      if (session && typeof session.id === "string") titles[session.id] = session.displayTitle ?? session.id;
    }
    const state = await api.summarizer.start(breakdown.ids, { titles, lang: body.lang });
    return { ...state, candidates: breakdown.total, skipped: breakdown.skipped };
  },

  /** Stop after the call in flight; what is already finished stays on disk. */
  "POST /summarize/cancel": async (api) => api.summarizer.cancel(),

  /** Forget a set of stored fields (the next run regenerates them). Failure code bad-request. */
  "DELETE /summaries/:id": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    if (!isAnnotationId(sessionId)) throw badRequest("session id is not a valid id");
    const document = await api.documents.summaries.mutate((draft) => {
      const next = normalizeSummaries(draft);
      delete next.sessions[sessionId];
      return next;
    });
    return { sessionId, revision: document.revision };
  },

  /** Adopt one generated field. Three fields, three meanings, and every one of them is a click by the user: `title` goes through the DSH rename event; `description` is appended after the notes the user wrote and never replaces them; `tags` only merges the ones the user checked and adds them to the tag library. Writing at generation time would turn a batch over twenty sessions into a library nobody reviewed. Body: `{ field, tags? }`. Failure codes bad-request, session/not-found, nothing-to-apply. */
  "POST /summaries/:id/apply": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    if (!isAnnotationId(sessionId)) throw badRequest("session id is not a valid id");
    // Names and tags belong to a session; a subagent is part of the run of its parent and is carried by it (the same rule as the rename and annotation routes).
    await assertStandalone(api, sessionId);
    const field = requireEnum(String(req.body?.field ?? ""), ["title", "description", "tags"], "field", {
      message: "field must be title, description or tags",
    });
    const stored = normalizeSummaries(await api.documents.summaries.read());
    const entry = stored.sessions[sessionId];
    if (!entry) throw codedError("session/not-found", `会话 ${sessionId} 还没有生成过字段`);
    if (field === "title") {
      if (entry.title === "") throw codedError("nothing-to-apply", "这段会话还没有生成标题");
      const renamed = await renameSession(api, sessionId, entry.title);
      const document = await api.documents.summaries.mutate((draft) => {
        const next = normalizeSummaries(draft);
        const row = next.sessions[sessionId];
        if (row) row.applied = { ...row.applied, title: true };
        return next;
      });
      return { sessionId, field, title: entry.title, renamed, applied: document.sessions[sessionId]?.applied ?? null };
    }
    if (field === "description") {
      if (entry.description === "") throw codedError("nothing-to-apply", "这段会话还没有生成描述");
      const annotations = await api.documents.annotations.mutate((draft) => {
        const current = typeof draft.sessions?.[sessionId]?.note === "string" ? draft.sessions[sessionId].note : "";
        patchAnnotation(draft, sessionId, { note: mergeNote(current, entry.description) }, Date.now());
      });
      const document = await api.documents.summaries.mutate((draft) => {
        const next = normalizeSummaries(draft);
        const row = next.sessions[sessionId];
        if (row) row.applied = { ...row.applied, description: true };
        return next;
      });
      return {
        sessionId,
        field,
        note: annotations.sessions[sessionId]?.note ?? "",
        applied: document.sessions[sessionId]?.applied ?? null,
      };
    }
    // When none of the selected items exist that is a refusal, not [everything]: a stale tick on a record must not quietly merge in everything again after a regeneration.
    const picked = pickTags(entry.tags, req.body?.tags);
    if (picked.length === 0) throw codedError("nothing-to-apply", "没有勾选要合并的标签");
    const annotations = await api.documents.annotations.mutate((draft) => {
      const current = Array.isArray(draft.sessions?.[sessionId]?.tags) ? draft.sessions[sessionId].tags : [];
      const tags = [];
      for (const tag of [...current, ...picked]) if (!tags.includes(tag)) tags.push(tag);
      patchAnnotation(draft, sessionId, { tags }, Date.now());
      // The tag library is the vocabulary the next run sees: a tag the user just accepted has to go in, or the model will invent it again next time.
      for (const tag of picked) draft.tags = addLibraryTag(draft.tags, tag);
    });
    const document = await api.documents.summaries.mutate((draft) => {
      const next = normalizeSummaries(draft);
      const row = next.sessions[sessionId];
      if (row) row.applied = { ...row.applied, tags: true };
      return next;
    });
    return {
      sessionId,
      field,
      tags: annotations.sessions[sessionId]?.tags ?? [],
      library: tagVocabulary(annotations),
      applied: document.sessions[sessionId]?.applied ?? null,
    };
  },
};
