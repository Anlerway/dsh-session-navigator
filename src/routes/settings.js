// routes group settings (2 routes)
import { mergeSettings, normalizeSettings } from "../domain/settings.js";
import { pluginVersion } from "../host/update.js";
import { expectedRevision } from "../routes/shared.js";
import { optionalObject } from "../validate.js";

export const settingsRoutes = {

  /** The settings document itself, for the settings page. `/bootstrap` carries the same object, but the settings page hangs outside the panel and should not pay a full session scan just to render. */
  "GET /settings": async (api) => {
    const document = await api.documents.settings.read();
    return {
      settings: normalizeSettings(document),
      revision: document.revision,
      capabilities: await api.capabilities(),
      dataDir: api.dataDir,
      // Carried along so the about group prints the version without another request, and the client keeps no second copy of the number.
      version: pluginVersion(),
    };
  },

  /** Settings that must follow the user across browsers. The body is a partial document, so a nested group may be sent alone, for example `{ shell: { modal: { dim: 0.2 } } }`; mergeSettings drops keys it does not know instead of storing them. Failure code bad-request. */
  "PUT /settings": async (api, req) => {
    const body = optionalObject(req.body);
    const document = await api.documents.settings.mutate(
      (draft) => {
        const next = mergeSettings(draft, body);
        // A retired top-level group must also leave the stored draft, not just
        // be omitted from the returned value.
        for (const key of Object.keys(draft)) if (!(key in next)) delete draft[key];
        Object.assign(draft, next);
      },
      expectedRevision(req, api),
    );
    const settings = normalizeSettings(document);
    return { settings, revision: document.revision };
  },
};
