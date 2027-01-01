/**
 * Host capability probe: every DSH service this plugin touches is fetched defensively — a lean
 * profile may lack the row, and one missing service should degrade one feature, not the plugin.
 * The snapshot goes back with /bootstrap so the UI disables what is absent instead of failing silently.
 */
/**
 * Read one Cordis service off the plugin context through the public `ctx.get()` accessor.
 * exposes. An accessor that throws is treated as absent.
 *
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
export function getService(ctx, name) {
  try {
    return ctx?.get?.(name) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Snapshot which host services are usable right now.
 * @param {any} ctx
 * @param {{ dataDir?: string, component?: string }} [extra] */
export function capabilities(ctx, extra = {}) {
  const webServer = getService(ctx, "webServer");
  const workspaces = getService(ctx, "workspaceRegistry");
  const sessions = getService(ctx, "sessions");
  const persistence = getService(ctx, "sessionPersistence");
  const agents = getService(ctx, "agents");
  const controller = getService(ctx, "workspaceController");

  const archiveApi = typeof controller?.archiveSession === "function";
  const pinApi = typeof controller?.pinSession === "function";

  return {
    webServer: typeof webServer?.register === "function",
    /* Detached windows need the optional Electron component; "absent" is the normal state and the settings page offers the install. */
    component: extra.component ?? "absent",
    workspaces: typeof workspaces?.list === "function",
    archive: archiveApi,
    pin: pinApi,
    /* Membership transfer uses WorkspaceRegistry.list() and each Workspace's public
       attachSession/detachSession methods. Archive and pin are WorkspaceController RPCs. */
    move: typeof workspaces?.list === "function",
    sessions: Boolean(sessions),
    /* A resolvable registry means the service resolved. */
    sessionPersistence: Boolean(persistence),
    agents: Boolean(agents),
    dataDir: extra.dataDir ?? null,
    platform: process.platform,
    node: process.versions.node,
  };
}
