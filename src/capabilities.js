/**
 * Host capability probe: every DSH service this plugin touches is fetched defensively — a lean
 * profile may lack the row, and one missing service should degrade one feature, not the plugin.
 * The snapshot goes back with /bootstrap so the UI disables what is absent instead of failing silently.
 */

/**
 * Read one Cordis service off the plugin context: `ctx.get()` is the supported accessor, but a row
 * may also sit on the context object, so try both — a kernel change either way cannot break the probe.
 *
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
export function getService(ctx, name) {
  try {
    if (typeof ctx?.get === "function") {
      const value = ctx.get(name);
      if (value !== undefined && value !== null) return value;
    }
  } catch {
    /* An accessor that throws is treated as absent. */
  }
  try {
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

/** Snapshot which host services are usable right now.
 * @param {any} ctx
 * @param {{ dataDir?: string, component?: string }} [extra] */
export function capabilities(ctx, extra = {}) {
  const webServer = getService(ctx, "webServer");
  const workspaces = getService(ctx, "workspaceRegistry") ?? getService(ctx, "workspaces");
  const sessions = getService(ctx, "sessions");
  const persistence = getService(ctx, "sessionPersistence");
  const agents = getService(ctx, "agents");

  const archiveApi = typeof workspaces?.archiveSession === "function";
  const pinApi = typeof workspaces?.pinSession === "function";

  return {
    webServer: typeof webServer?.register === "function",
    /* Detached windows need the optional Electron component; "absent" is the normal state and the settings page offers the install. */
    component: extra.component ?? "absent",
    workspaces: Boolean(workspaces),
    archive: archiveApi,
    pin: pinApi,
    /* Moving across workspaces needs the live registry (bookkeeping swap) plus attachSession/detachSession on the controller;
       reading it off the registry is exactly what the move path itself requires. */
    move: typeof workspaces?.list === "function" && typeof workspaces?.enqueueOperation === "function",
    sessions: Boolean(sessions),
    /* Either API shape is enough; the older one has no `locate`. A resolvable registry means the service resolved. */
    sessionPersistence: Boolean(persistence),
    agents: Boolean(agents),
    dataDir: extra.dataDir ?? null,
    platform: process.platform,
    node: process.versions.node,
  };
}
