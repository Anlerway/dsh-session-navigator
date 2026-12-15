// routes group release (5 routes)
import { clearCaches } from "../host/maintenance.js";
import { writeNotesSeen } from "../host/notes-seen.js";
import { openLink } from "../host/open-link.js";
import { resetData } from "../host/reset.js";
import { checkUpdate } from "../host/update.js";

export const releaseRoutes = {

  /** Whether a newer version exists above this build, read from npm on the host rather than from the page. `?force=1` skips the short cache, for the second press of the button. */
  "GET /update": async (api, req, res, query) => checkUpdate({ force: query?.get("force") === "1" }),

  /** Open one page of the project (repo / star / issues / releases). The body names a target instead of giving a URL, see `LINK_TARGETS`: a route that opens any address would be a launch-anything primitive for every page on this origin. Failure code bad-request. */
  "POST /about/open": async (api, req) => openLink(req.body?.target),

  /** Mark the update notes of this version as delivered. The panel writes it when the sheet closes with the content, so a document that fails to parse does not burn the announcement. No revision check: the newest answer wins and a lost write costs one announcement. */
  "POST /release-notes/seen": async (api, req) => ({
    version: await writeNotesSeen(api.paths.notesSeen, req.body?.version),
  }),

  /** Drop what this plugin accumulated: cached answers in memory, `.tmp` leftovers, half-downloaded components. Never the quarantine area, never the projection caches DSH owns, see src/host/maintenance.js for the exclusions and why. `closeWindow` ends the detached helper and removes its Chromium profile as well. */
  "POST /cache/clear": async (api, req) => clearCaches(api, { closeWindow: req.body?.closeWindow === true }),

  /** Erase the data: every folder, tag, note, trash payload and setting this plugin owns. Irreversible, so the body must carry the word `DELETE`; the panel and this side both gate it (src/host/reset.js). The Electron component is not user data and is left alone, so an install survives the reset the way it survives clearing the cache. Failure code bad-request. */
  "POST /data/reset": async (api, req) => resetData(api, { confirm: req.body?.confirm }),
};
