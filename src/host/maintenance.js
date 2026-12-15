/**
 * What Clear cache may delete: in-memory answers (by invalidation), `.tmp/`, component downloads
 * and staging, the manifest, the session-content index, the detached Chromium profile and orphaned
 * records; never `quarantine/`, DSH's projection cache, a live helper profile or the store.
 */

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { componentPaths } from "../component/layout.js";
import { cleanTmp } from "../paths.js";
import { clearLogFacts } from "../sources/logfacts.js";
import { recordCount, sweepOrphanSessionRecords } from "./session-records.js";

/** Phases in which the component owns its download directory. */
const COMPONENT_BUSY = new Set(["downloading", "verifying", "extracting"]);

/**
 * Bytes under a directory, without following anything clever; a failed stat is not a failed clean, since the walk only reports space.
 * @param {string} dir
 * @returns {number}
 */
export function sizeOf(dir) {
  if (!dir || !existsSync(dir)) return 0;
  // A single file is a legitimate subject too — Clear data measures the four
  // sidecars before deleting them, and a walk over a file finds nothing.
  try {
    const stat = statSync(dir);
    if (stat.isFile()) return stat.size;
  } catch {
    return 0;
  }
  /** @type {string[]} */
  const stack = [dir];
  let total = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      try {
        if (entry.isDirectory()) {
          stack.push(path);
        } else if (entry.isFile()) {
          total += statSync(path).size;
        }
      } catch {
        /* a file that vanished mid-walk contributes nothing */
      }
    }
  }
  return total;
}

/**
 * Empty one directory, keeping the directory itself.
 * @param {string} dir
 * @returns {{ removed: number, bytes: number }}
 */
export function emptyDir(dir) {
  const bytes = sizeOf(dir);
  let removed = 0;
  if (!dir || !existsSync(dir)) return { removed, bytes: 0 };
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { removed, bytes: 0 };
  }
  for (const entry of entries) {
    try {
      rmSync(join(dir, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch {
      /* a scanner or an indexer still holds it; the next clear retries */
    }
  }
  return { removed, bytes };
}

/**
 * Drop the plugin's in-memory caches; a clear that only deleted files would leave every list answering from memory.
 * @param {any} api
 * @returns {string[]} the caches that were dropped
 */
export function invalidateMemory(api) {
  const dropped = [];
  try {
    if (typeof api?.reader?.invalidate === "function") {
      api.reader.invalidate();
      dropped.push("sessions");
    }
  } catch {
    /* a broken reader still has to leave the rest working */
  }
  try {
    clearLogFacts();
    dropped.push("log-facts");
  } catch {
    /* ditto */
  }
  const documents = api?.documents ?? {};
  for (const name of Object.keys(documents)) {
    const document = documents[name];
    if (document && typeof document.invalidate === "function") {
      try {
        document.invalidate();
        dropped.push(name);
      } catch {
        /* ditto */
      }
    }
  }
  return dropped;
}

/**
 * Clear every cache this plugin owns.
 *
 * @param {any} api
 * @param {{ closeWindow?: boolean }} [options] end the detached helper first, then remove its profile too
 * @returns {Promise<{ freedBytes: number, caches: string[], tmp: { removed: number, bytes: number }, downloads: { removed: number, bytes: number }, staging: { removed: number, bytes: number }, manifest: { removed: number, bytes: number }, profile: { removed: number, bytes: number }, orphans: { annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }, skipped: string[], tookMs: number }>}
 */
export async function clearCaches(api, options = {}) {
  const started = Date.now();
  const dataDir = typeof api?.dataDir === "string" ? api.dataDir : "";
  const caches = invalidateMemory(api);

  // Atomic-write leftovers: `cleanTmp` knows which names are ours and rescues
  // `.corrupt-*` into `quarantine/` rather than deleting them.
  const tmpDir = api?.paths?.tmpDir ?? join(dataDir, ".tmp");
  const tmpBefore = sizeOf(tmpDir);
  const tmpRemoved = cleanTmp(dataDir);
  const tmp = { removed: tmpRemoved, bytes: Math.max(0, tmpBefore - sizeOf(tmpDir)) };

  /** @type {string[]} */
  const skipped = [];
  let downloads = { removed: 0, bytes: 0 };
  let staging = { removed: 0, bytes: 0 };

  /** @type {{ downloadDir: string, staging: string } | null} */
  let component = null;
  try {
    component = componentPaths(dataDir);
  } catch {
    component = null;
  }

  if (component) {
    let phase = "";
    try {
      const status = await api?.component?.status?.();
      phase = typeof status?.phase === "string" ? status.phase : "";
    } catch {
      // An unreadable component record is treated as busy: the files may be in use.
      phase = "extracting";
    }
    if (COMPONENT_BUSY.has(phase)) {
      skipped.push("component-busy");
    } else {
      // A `.part` is a resumable download: clearing it means the next install
      // starts over, which is why it only happens when the user asks.
      downloads = emptyDir(component.downloadDir);
      const stagingBytes = sizeOf(component.staging);
      const stagingExisted = existsSync(component.staging);
      try {
        rmSync(component.staging, { recursive: true, force: true });
        if (stagingExisted) staging = { removed: 1, bytes: stagingBytes };
      } catch {
        skipped.push("staging-in-use");
      }
    }
  }

  // The session-content index cache, derived from the logs like everything else here;
  // Delete index cache frees that one file without the rest; the next search rebuilds it.
  let content = { freedBytes: 0 };
  try {
    if (typeof api?.content?.clear === "function") {
      content = await api.content.clear();
      if (content.freedBytes > 0) caches.push("content-index");
    }
  } catch {
    /* an index that cannot be dropped still answers from memory */
  }

  // The session manifest: re-derivable from the logs, and the biggest thing the plugin writes;
  // deleting it trades one full scan later for the bytes back now.
  let manifest = { removed: 0, bytes: 0 };
  const manifestPath = typeof api?.paths?.manifest === "string" ? api.paths.manifest : "";
  const manifestBytes = sizeOf(manifestPath);
  if (manifestBytes > 0) {
    // The mirror has to let go first, or an armed quiet-window write puts the file back.
    try {
      api?.reader?.forgetManifest?.();
    } catch {
      /* a reader that cannot forget still has a file this clear can delete */
    }
    try {
      rmSync(manifestPath, { force: true });
      manifest = { removed: 1, bytes: manifestBytes };
      caches.push("sessions-manifest");
    } catch {
      skipped.push("manifest-in-use");
    }
  }

  // the detached window's Chromium profile: a browser cache under another name, tens of
  // megabytes, rebuilt on the next launch; window geometry lives in window.json.
  let profile = { removed: 0, bytes: 0 };
  const profileRoot = dataDir ? join(dataDir, "detached", "chromium") : "";
  if (profileRoot && existsSync(profileRoot)) {
    // A running Chromium holds its profile open, so an open window makes this item wait unless the caller explicitly
    // asked to end it. A pending warmup owns or is about to own the profile too. The questions go to the booleans,
    // since building the controller binds a socket.
    let windowOpen = false;
    try {
      windowOpen = api?.detachedOpen === true || api?.detachedPending === true;
      if (windowOpen && options.closeWindow === true) windowOpen = !(await api.detached.close());
    } catch {
      /** Unreadable state cannot prove the window is closed, so it waits too. */
      windowOpen = true;
    }
    if (windowOpen) {
      skipped.push("window-open");
    } else {
      const profileBytes = sizeOf(profileRoot);
      try {
        rmSync(profileRoot, { recursive: true, force: true });
        profile = { removed: 1, bytes: profileBytes };
        caches.push("detached-profile");
      } catch {
        skipped.push("profile-in-use");
      }
    }
  }

  // Orphan records: annotations / summaries / placements / shortcuts whose session is gone.
  // No bytes come back — they are swept because a leftover row is invisible until it is
  // wrong; "exists" means live *or* in the bin. The session-content index has its own sync.
  /** @type {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} */
  let orphans = { annotations: [], summaries: [], placements: [], shortcuts: [] };
  try {
    if (api?.documents && typeof api?.reader?.snapshot === "function") {
      const [snapshot, trash] = await Promise.all([api.reader.snapshot({}), api.documents.trash.read()]);
      /** @type {Set<string>} */
      const known = new Set();
      for (const session of snapshot?.sessions ?? []) {
        if (typeof session?.id === "string") known.add(session.id);
      }
      for (const session of snapshot?.view?.sessions ?? []) {
        if (typeof session?.id === "string") known.add(session.id);
      }
      for (const id of Object.keys(trash?.entries ?? {})) known.add(id);
      orphans = await sweepOrphanSessionRecords(api, known);
      if (recordCount(orphans) > 0) caches.push("orphan-records");
    }
  } catch {
    // A sidecar that cannot be rewritten must not fail the whole clear; retried next press.
    skipped.push("orphan-records");
  }

  return {
    freedBytes: tmp.bytes + downloads.bytes + staging.bytes + content.freedBytes + manifest.bytes + profile.bytes,
    caches,
    tmp,
    downloads,
    staging,
    manifest,
    profile,
    orphans,
    skipped,
    tookMs: Date.now() - started,
  };
}
