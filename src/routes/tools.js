// routes group tools (8 routes)
import { describeDataDir, inspectDataDir, migrateDataDir } from "../host/datadir.js";
import { installInput } from "../routes/shared.js";

export const toolsRoutes = {

  /** Where the data lives now and what is in it. The settings page shows this before offering a migration, so the user sees how big a move would be and whether the env var overrides the location (`DSH_SE_DATA_DIR` makes a migration pointless). */
  "GET /datadir": async (api) => describeDataDir(api),

  /** Migration preflight: validate the destination, report the plan, change nothing. Failure code bad-request. */
  "POST /datadir/inspect": async (api, req) => inspectDataDir(api, req.body?.target),

  /** Move the data directory. Blocks other writes while it runs (step 3 of the seven-step flow in the planning notes, section 5.5). */
  "POST /datadir/migrate": async (api, req) => migrateDataDir(api, req.body ?? {}),

  /** Component status: what the settings page polls. Polling instead of SSE because the only live number is the download percentage and the page showing it is open for seconds; a push stream nobody subscribed to is surface for nothing. */
  "GET /component/status": async (api) => api.component.status(),

  /** Start or resume the component install. Failure code bad-request. */
  "POST /component/install": async (api, req) => api.component.install(installInput(req.body)),

  /** Cancel an install in progress, keeping the bytes for a resume. */
  "POST /component/cancel": async (api) => api.component.cancel(),

  /** Remove the component. Refused while the detached window runs. */
  "POST /component/remove": async (api) =>
    api.component.remove({
      closeHelper: async () => {
        if (!api.detached.running) return true;
        return api.detached.close();
      },
    }),

  /** Retry after an error; an existing .part is resumed instead of restarted. */
  "POST /component/retry": async (api, req) => api.component.install(installInput(req.body)),
};
