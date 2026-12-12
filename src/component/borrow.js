/** dsh-session-navigator - borrow the Electron runtime another plugin has already installed: DSH has no notion of a shared browser runtime, and two plugins each carrying the same 150MB download is 300MB of identical bytes. Three rules: read-only (nothing in the borrowed tree is created, changed or deleted, so it looks the same after opening a window and after uninstalling), bounded (walk from the DSH home with a depth limit and skip large directories such as sessions), verifiable. */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { binaryPath } from "./layout.js";

/** How deep to walk under the DSH home. Both real layouts on disk are inside the bound: `~/.dsh/electron` (1 level) and `~/.dsh/<plugin>/electron-runtime` (2 levels); 3 leaves one level of slack without walking all of `~/.dsh`.
 * @type {number} */
const BORROW_SCAN_DEPTH = 3;

/** Directory names not worth entering: the bulk data and dependency trees of DSH, from a few MB to several GB, none of them a runtime install. `node_modules` is skipped too - the dependencies of a plugin are not a runtime this plugin can launch.
 * @type {ReadonlySet<string>} */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "sessions",
  "storages",
  "cache",
  "profiles",
  "attachments",
  "skills",
  "agents-anywhere",
  "channel-pack",
  "dsh-runtimes",
]);

/** The file the official zip writes its release version into. */
const VERSION_FILES = ["version", "version.json"];

/** The paths of a runtime this plugin did not install. Only `binary` is ever executed; the rest exist so the settings page can say what was found without opening anything (`.asar` is never stat-ed - see `DEFAULT_APP_ENTRY`).
 * @param {string} root the borrowed runtime directory
 * @param {string} [platform] */
export function borrowedPaths(root, platform = process.platform) {
  return {
    root,
    binary: binaryPath(root, platform),
    resources: join(root, "resources"),
    defaultApp: join(root, "resources", "default_app.asar"),
    versionFile: join(root, VERSION_FILES[0]),
  };
}

/** Name of the Electron executable for a platform, as it sits inside the directory.
 * @param {string} platform
 * @returns {string} */
function executableEntryName(platform) {
  if (platform === "win32") return "electron.exe";
  if (platform === "darwin") return "Electron.app";
  return "electron";
}

/** A `readdir` that answers `null` instead of throwing: permission errors, vanishing paths and symlink cycles are normal events during a scan.
 * @param {string} dir
 * @returns {Promise<import("node:fs").Dirent[] | null>} */
async function list(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

/** The Electron version recorded in the runtime directory: the official zip carries a plain text `version`, a repack writes `version.json`, and neither is `null`.
 * @param {string} root
 * @returns {Promise<string | null>} */
async function readVersion(root) {
  for (const name of VERSION_FILES) {
    let text;
    try {
      text = await readFile(join(root, name), "utf8");
    } catch {
      continue;
    }
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed?.version === "string" && parsed.version.trim()) return parsed.version.trim();
      } catch {
        /* fall through to the loose match below */
      }
    }
    const match = trimmed.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/);
    if (match) return match[0];
  }
  return null;
}

/** Whether `root` is a usable Electron runtime. The executable must be a regular file (a directory on macOS) and the version file must yield a version - that pair is what separates a runtime from a folder that happens to be called electron. default_app.asar is only reported, never required: this plugin passes its own app path on the command line, so a runtime with the bundled app stripped still opens a window.
 * @param {string} root
 * @param {string} [platform]
 * @returns {Promise<{ root: string, binary: string, electronVersion: string, hasDefaultApp: boolean, hasApp: boolean } | null>} */
export async function inspectBorrowed(root, platform = process.platform) {
  if (typeof root !== "string" || root.trim() === "") return null;
  const dir = root.trim();
  const entries = await list(dir);
  if (!entries) return null;
  const named = executableEntryName(platform);
  const executable = entries.find((entry) => entry.name === named);
  if (!executable) return null;
  if (platform === "darwin" ? !executable.isDirectory() : !executable.isFile()) return null;

  const resources = entries.find((entry) => entry.name === "resources" && entry.isDirectory());
  if (!resources) return null;
  const inner = await list(join(dir, "resources"));
  const version = await readVersion(dir);
  if (!version) return null;

  return {
    root: dir,
    binary: borrowedPaths(dir, platform).binary,
    electronVersion: version,
    hasDefaultApp: Boolean(inner?.some((entry) => entry.name === "default_app.asar")),
    hasApp: Boolean(inner?.some((entry) => entry.name === "app" && entry.isDirectory())),
  };
}

/** The key for whether two directories are the same, ignoring case and separators; a scan must also not walk into this plugin's own tree (its runtime belongs to the installer).
 * @param {string} dir
 * @returns {string} */
function keyOf(dir) {
  const unified = String(dir).replace(/\\/g, "/");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

/** Every Electron runtime under the DSH home that can be borrowed. The walk stops at the first directory that looks like a runtime: entering an extracted Electron tree lists tens of thousands of files for no gain.
 * @param {{ home?: string, platform?: string, depth?: number, skip?: string[] }} [options]
 * @returns {Promise<Array<{ root: string, binary: string, electronVersion: string, hasDefaultApp: boolean, hasApp: boolean }>>} */
export async function scanBorrowedRuntimes(options = {}) {
  const home = options.home;
  if (typeof home !== "string" || home.trim() === "") return [];
  const platform = options.platform ?? process.platform;
  const depth = Number.isInteger(options.depth) && options.depth >= 0 ? options.depth : BORROW_SCAN_DEPTH;
  const skip = new Set((options.skip ?? []).filter((dir) => typeof dir === "string" && dir).map(keyOf));

  /** @type {Array<{ root: string, binary: string, electronVersion: string, hasDefaultApp: boolean, hasApp: boolean }>} */
  const found = [];
  const seen = new Set();
  /** @type {Array<{ dir: string, level: number }>} */
  const queue = [{ dir: home, level: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    const key = keyOf(current.dir);
    if (seen.has(key) || skip.has(key)) continue;
    seen.add(key);

    const probe = await inspectBorrowed(current.dir, platform);
    if (probe) {
      found.push(probe);
      continue;
    }
    if (current.level >= depth) continue;

    const entries = await list(current.dir);
    if (!entries) continue;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      queue.push({ dir: join(current.dir, entry.name), level: current.level + 1 });
    }
  }

  // Newest first: the runtime closest to the pinned version is the best one to borrow.
  return found.sort((a, b) => {
    if (a.electronVersion !== b.electronVersion) return a.electronVersion < b.electronVersion ? 1 : -1;
    return a.root.localeCompare(b.root);
  });
}
