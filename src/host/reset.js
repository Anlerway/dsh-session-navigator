/**
 * Clear data: deletes the five sidecar documents, the bin's payloads (a *move*, not a
 * copy — src/host/trash.js), quarantine/, .tmp/ and wallpaper/, leaving the data
 * directory and DSH's sessions. Gated on "DELETE", checked on the host.
 */

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { dataPaths, isUsableDataDir } from "../paths.js";
import { codedError } from "../store/sidecar.js";
import { emptyDir, invalidateMemory, sizeOf } from "./maintenance.js";

/** The word a user has to type. Case-sensitive, whitespace-tolerant. */
export const RESET_CONFIRMATION = "DELETE";

/** Sidecar documents, by the name \`api.documents\` uses. */
const DOCUMENT_NAMES = ["tree", "annotations", "settings", "summaries", "trash"];

/** The absolute paths of the five sidecar files, from \`api.documents\` when present (a test can point those anywhere), else from the data directory.
 * @param {any} api
 * @param {ReturnType<typeof dataPaths>} paths
 * @returns {{ name: string, path: string }[]}
 */
function documentFiles(api, paths) {
  const documents = api?.documents ?? {};
  const fallback = {
    tree: paths.tree,
    annotations: paths.annotations,
    settings: paths.settings,
    summaries: paths.summaries,
    trash: paths.trashIndex,
  };
  return DOCUMENT_NAMES.map((name) => {
    const declared = documents?.[name]?.path;
    return { name, path: typeof declared === "string" && declared !== "" ? declared : fallback[name] };
  });
}

/** Delete one file, reporting what it was worth; a missing file is not an error, since it is the desired end state.
 * @param {string} path
 * @returns {{ removed: boolean, bytes: number }}
 */
function removeFile(path) {
  if (!existsSync(path)) return { removed: false, bytes: 0 };
  const bytes = sizeOf(path);
  try {
    rmSync(path, { force: true });
    return { removed: true, bytes };
  } catch {
    // Usually a scanner holding the file open on Windows; report it as not removed
    // rather than as an error, so the caller's summary describes what happened.
    return { removed: false, bytes: 0 };
  }
}

/**
 * Wipe this plugin's own records.
 *
 * @param {any} api
 * @param {{ confirm?: unknown }} [options]
 * @returns {Promise<{
 *   freedBytes: number,
 *   documents: Record<string, { removed: boolean, bytes: number }>,
 *   notesSeen: { removed: boolean, bytes: number },
 *   trash: { removed: number, bytes: number },
 *   quarantine: { removed: number, bytes: number },
 *   tmp: { removed: number, bytes: number },
 *   keptLocation: string | null,
 *   dataDir: string,
 *   tookMs: number,
 * }>}
 */
export async function resetData(api, options = {}) {
  const started = Date.now();

  // The gate. Checked before anything is read, let alone deleted, so a wrong or
  // missing word costs nothing and leaves no half-applied state behind.
  const typed = typeof options?.confirm === "string" ? options.confirm.trim() : "";
  if (typed !== RESET_CONFIRMATION) {
    throw codedError("confirm-required", "type DELETE to confirm; nothing was deleted");
  }

  const dataDir = typeof api?.dataDir === "string" ? api.dataDir : "";
  // The same refusal the env override and the migration target go through: a root
  // directory or one on DSH's own tree is never emptied, however it was found.
  if (!dataDir || !isUsableDataDir(dataDir)) {
    throw codedError("reset-refused", "refusing to clear an unusable data directory: " + (dataDir || "(none)"));
  }

  const paths = api?.paths ?? dataPaths(dataDir);

  // Remember where the plugin lives before the document recording it is deleted;
  // a migrated install would otherwise fall back to the default directory next start.
  let keptLocation = null;
  try {
    const settings = await api?.documents?.settings?.read?.();
    const recorded = settings?.dataDir?.current;
    if (typeof recorded === "string" && recorded.trim() !== "" && isUsableDataDir(recorded.trim())) {
      keptLocation = recorded.trim();
    }
  } catch {
    // An unreadable settings document is the kind of thing this button clears.
    keptLocation = null;
  }

  /** @type {Record<string, { removed: boolean, bytes: number }>} */
  const documents = {};
  for (const file of documentFiles(api, paths)) {
    documents[file.name] = removeFile(file.path);
  }

  // The session-content index is a plain-text copy of the conversations being deleted, and the
  // seen record names a version this button wipes: both go, or the words stay behind.
  const contentIndex = removeFile(paths.contentIndex ?? join(dataDir, "cache", "content-index.v1.json"));

  const notesSeen = removeFile(paths.notesSeen ?? join(dataDir, "userdata", "notes-seen.v1.json"));

  // Payloads first: the bin's index lives inside trash/, so emptying covers both; the
  // uploaded wallpaper is the user's picture, not a cache.
  const trash = emptyDir(paths.trashDir ?? join(dataDir, "trash"));
  const quarantine = emptyDir(paths.quarantine ?? join(dataDir, "quarantine"));
  const tmp = emptyDir(paths.tmpDir ?? join(dataDir, ".tmp"));
  const wallpaper = emptyDir(join(dataDir, "wallpaper"));

  try {
    await api?.content?.clear?.();
  } catch {
    /* a failed clear must not stop the reset that was asked for */
  }
  // Every list the panel painted is memoised, and the session-content index holds the strings.
  invalidateMemory(api);

  // Put the location back: a fresh document at revision 1 holding only the directory,
  // so every other setting still shows its default.
  if (keptLocation) {
    try {
      await api?.documents?.settings?.mutate?.((draft) => {
        draft.dataDir = { ...(draft.dataDir ?? {}), current: keptLocation };
      });
    } catch {
      /** Losing the record is survivable: the next start falls back to the default. */
      keptLocation = null;
    }
  }

  const freedBytes =
    Object.values(documents).reduce((sum, entry) => sum + entry.bytes, 0) +
    contentIndex.bytes +
    notesSeen.bytes +
    trash.bytes +
    quarantine.bytes +
    tmp.bytes +
    wallpaper.bytes;

  return {
    freedBytes,
    documents,
    contentIndex,
    notesSeen,
    trash,
    quarantine,
    tmp,
    wallpaper,
    keptLocation,
    dataDir,
    tookMs: Date.now() - started,
  };
}
