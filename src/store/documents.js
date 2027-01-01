/**
 * The five sidecar documents the plugin's own state lives in: `tree` (folders, placement,
 * pins, quickAccess, sessionPlacement), `annotations`, `settings`, `summaries` and
 * `trash/index` — only what DSH does not know itself, so any one can go without a session.
 */

import { dataPaths } from "../paths.js";
import { defaultSettings } from "../domain/settings.js";
import { emptySummaries } from "../domain/summaries.js";
import { createSidecar } from "./sidecar.js";

/** Schema version written by this build. Bump it when a payload shape changes. */
const SIDECAR_VERSION = 1;

/**
 * @param {object} [paths]
 * @returns {{ tree: any, annotations: any, settings: any, trash: any, paths: any }}
 */
export function openDocuments(paths = dataPaths()) {
  const tree = createSidecar({
    path: paths.tree,
    tmpDir: paths.tmpDir,
    quarantineDir: paths.quarantine,
    version: SIDECAR_VERSION,
  // `shortcuts` holds shortcut nodes — references, never moves; `sessionPlacement` maps a
    // session id to the container it is *shown* in. This is grouping only: workspace membership
    // is owned by DSH's public registry, independent of the sidecar and the header's `cwd`.
    empty: () => ({ folders: {}, placement: {}, workspaceOrder: {}, shortcuts: {}, pins: {}, quickAccess: {}, sessionPlacement: {}, rowOrder: {} }),
    migrate: migrateTree,
  });

  const annotations = createSidecar({
    path: paths.annotations,
    tmpDir: paths.tmpDir,
    quarantineDir: paths.quarantine,
    version: SIDECAR_VERSION,
    // `tags` is the shared tag library (the user's own vocabulary, picked from
    // in the detail pane); `sessions` is the per-session annotation.
    empty: () => ({ sessions: {}, tags: [] }),
    migrate: migrateAnnotations,
  });

  const settings = createSidecar({
    path: paths.settings,
    tmpDir: paths.tmpDir,
    quarantineDir: paths.quarantine,
    version: SIDECAR_VERSION,
    // The full settings shape lives in domain/settings.js so the sidecar, the
    // HTTP layer and the settings page cannot drift apart.
    empty: () => defaultSettings(),
    migrate: null,
  });

  const trash = createSidecar({
    path: paths.trashIndex,
    tmpDir: paths.tmpDir,
    quarantineDir: paths.quarantine,
    version: SIDECAR_VERSION,
    empty: () => ({ entries: {} }),
    migrate: null,
  });

  // AI fields: text a model was paid to write, plus the spend ledger — quarantined when
  // unparseable, never overwritten.
  const summaries = createSidecar({
    path: paths.summaries,
    tmpDir: paths.tmpDir,
    quarantineDir: paths.quarantine,
    version: SIDECAR_VERSION,
    empty: () => emptySummaries(),
    migrate: null,
  });

  return { tree, annotations, settings, summaries, trash, paths };
}

/** A v0 payload stored folders as an array; converting keeps the user's folders instead of quarantining the file. @param {any} raw */
function migrateTree(raw) {
  const folders = {};
  if (Array.isArray(raw?.folders)) {
    for (const folder of raw.folders) {
      if (folder && typeof folder.id === "string") folders[folder.id] = folder;
    }
  } else if (raw?.folders && typeof raw.folders === "object") {
    Object.assign(folders, raw.folders);
  }
  return {
    folders,
    placement: raw?.placement && typeof raw.placement === "object" ? raw.placement : {},
    workspaceOrder: raw?.workspaceOrder && typeof raw.workspaceOrder === "object" ? raw.workspaceOrder : {},
    shortcuts: raw?.shortcuts && typeof raw.shortcuts === "object" ? raw.shortcuts : {},
    /* `pins` maps a container node id to a sequence number; DSH pins *sessions*, so the two
       pin sets stay separate stores even though both draw the Pin group. */
    pins: raw?.pins && typeof raw.pins === "object" ? raw.pins : {},
  // `quickAccess` is a *separate* map from `pins`: Pin is a ranking where the row already
  // lives, Quick access is a bookmark strip; one map made the two indistinguishable.
    quickAccess: raw?.quickAccess && typeof raw.quickAccess === "object" ? raw.quickAccess : {},
    // See `empty` above: a virtual, sidecar-only placement for a session whose
    // real directory still belongs to its original workspace.
    sessionPlacement:
      raw?.sessionPlacement && typeof raw.sessionPlacement === "object" ? raw.sessionPlacement : {},
    rowOrder: raw?.rowOrder && typeof raw.rowOrder === "object" ? raw.rowOrder : {},
  };
}

/** A v0 payload stored annotations as an array keyed by session id. @param {any} raw */
function migrateAnnotations(raw) {
  const sessions = {};
  const put = (id, entry) => {
    if (typeof id !== "string" || !entry || typeof entry !== "object") return;
  // Priority is not part of an annotation; the normaliser would drop it on the next write.
    const { priority, ...rest } = entry;
    sessions[id] = rest;
  };
  if (Array.isArray(raw?.sessions)) {
    for (const entry of raw.sessions) put(entry?.id, entry);
  } else if (raw?.sessions && typeof raw.sessions === "object") {
    for (const [id, entry] of Object.entries(raw.sessions)) put(id, entry);
  }
  return { sessions, tags: Array.isArray(raw?.tags) ? raw.tags : [] };
}
