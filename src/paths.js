/**
 * dsh-session-navigator — data-directory resolution.
 *
 * The plugin keeps every piece of its own state (virtual tree, annotations,
 * settings, trash index, trash payloads) under a directory that is a **sibling**
 * of `~/.dsh`, not a child of it:
 *
 *   C:\Users\<user>\.dsh                 <- owned by DSH
 *   C:\Users\<user>\.dsh-session-navigator <- owned by this plugin
 *
 * Two reasons. First, the trash holds whole session directories (hundreds of MB),
 * and stuffing those into `~/.dsh` would pollute DSH's own data tree and make
 * backup/migration/cleanup ambiguous. Second, an env override lets the self-test
 * suite point at a throwaway directory, so tests never touch real user data.
 *
 * `DSH_SE_DATA_DIR` overrides the location. It is validated: a value that
 * resolves to a filesystem root (`/` or `C:\\`) is rejected, because a purge
 * of "the trash" under such a root would be catastrophic. Rejected values fall
 * back to the default and log a warning; the plugin never silently honours them.
 *
 * `os.homedir()` is used directly rather than DSH's `dshHomePath()` helper: that
 * helper only exists inside `cordis.yml` `!!js` expressions and is not
 * guaranteed to be reachable from plugin runtime.
 */

import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";

/** Env var that overrides the data directory (mainly for tests). */
const DATA_DIR_ENV = "DSH_SE_DATA_DIR";

/** Default directory name under the user's home. */
export const DATA_DIR_NAME = ".dsh-session-navigator";

/**
 * Directory name an earlier release kept the plugin's data under.
 *
 * An existing install still holds its folders, annotations and trash there.
 * `defaultDataDir()` adopts such a directory by renaming it, so an upgrade
 * keeps the user's data and no directory keeps the old name.
 */
export const LEGACY_DATA_DIR_NAME = ".dsh-session-explorer";

/** Sub-directories that must exist before the plugin serves anything. */
const DATA_SUBDIRS = ["userdata", "cache", "trash", ".tmp", "quarantine"];

/** Folder name (under the data directory) holding the documents a user would miss. */
const USERDATA_DIR_NAME = "userdata";

/** Folder name (under the data directory) holding derived files; losing one costs a rebuild. */
const CACHE_DIR_NAME = "cache";

/** Documents that live in `userdata/`. */
const USERDATA_DOCUMENTS = [
  "tree.v1.json",
  "annotations.v1.json",
  "settings.v1.json",
  "summaries.v1.json",
  "notes-seen.v1.json",
];

/** Derived documents that live in `cache/`. */
const CACHE_DOCUMENTS = ["content-index.v1.json", "sessions-manifest.v1.json"];

/** Directory name (under the data directory) holding documents set aside as unreadable. */
const QUARANTINE_DIR_NAME = "quarantine";

/**
 * The user's home directory as the rest of this file understands it.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function homeOf(env = process.env) {
  return env?.HOME || env?.USERPROFILE || homedir();
}

/**
 * DSH's own data root (`~/.dsh`), the one directory this plugin must never own.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function dshRoot(env = process.env) {
  const configured = env?.DSH_HOME;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured.trim());
  return join(homeOf(env), ".dsh");
}

/**
 * Is `child` strictly inside `parent`? Both are resolved first, so `..` in the
 * input cannot pretend otherwise.
 *
 * @param {string} child
 * @param {string} parent
 * @returns {boolean}
 */
export function isInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Compare two absolute paths the way the platform does.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function samePath(a, b) {
  const left = resolve(a);
  const right = resolve(b);
  if (process.platform === "win32") return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

/**
 * Whether a path may be the plugin's data directory.
 *
 * Three refusals, all of them about blast radius rather than tidiness: a
 * filesystem root, DSH's own `~/.dsh` tree, and any *ancestor* of `~/.dsh` (the
 * home directory is the usual accident). Emptying the trash deletes the
 * payloads under the data directory recursively, so a data directory that
 * contains DSH's data turns "empty the trash" into "delete DSH".
 *
 * Every entry point that can *set* the location goes through this: the env
 * override, the recorded `dataDir.current`, a request body, and the migration
 * target.
 *
 * @param {string} dir
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isUsableDataDir(dir, env = process.env) {
  if (typeof dir !== "string" || dir.trim() === "") return false;
  const abs = resolve(dir.trim());
  const parsed = parse(abs);
  if (abs === parsed.root || parsed.base === "") return false;
  const dsh = dshRoot(env);
  if (samePath(abs, dsh)) return false;
  return !isInside(abs, dsh) && !isInside(dsh, abs);
}

/**
 * Resolve the plugin data directory.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} Absolute path to the data directory (never a filesystem root).
 */
function pluginDataDir(env = process.env) {
  const fallback = join(homeOf(env), DATA_DIR_NAME);
  const raw = env?.[DATA_DIR_ENV];
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  const abs = resolve(raw.trim());
  if (!isUsableDataDir(abs, env)) {
    console.warn(`[session-navigator] ${DATA_DIR_ENV} is not a usable data directory, ignoring:`, abs);
    return fallback;
  }
  return abs;
}

/** @param {string} dir @param {string[]} subdirs */
function ensureDirs(dir, subdirs) {
  for (const sub of subdirs) {
    mkdirSync(join(dir, ...sub.split("/")), { recursive: true });
  }
}

/**
 * Move the documents an earlier build kept at the root of the data directory
 * into `userdata/` and `cache/`.
 *
 * Only the seven documents move. The trash, wallpaper, quarantine, `.tmp/`,
 * the move journal and the runtime directories keep their places, so emptying
 * the trash or wiping a cache still names the paths it always named; the two
 * new folders only separate "back this up" from "this can be rebuilt".
 *
 * Safe on every start and safe to interrupt: a file moves only when the
 * destination does not exist yet, an existing destination is never overwritten,
 * and a file another process still holds open is left in place and retried on
 * the next start. Nothing is deleted, so a half-finished migration only leaves
 * a file in its old spot.
 *
 * @param {string} dir
 * @returns {string[]} the documents that moved in this call
 */
export function migrateDocumentsLayout(dir) {
  const moved = [];
  const halves = [
    [USERDATA_DIR_NAME, USERDATA_DOCUMENTS],
    [CACHE_DIR_NAME, CACHE_DOCUMENTS],
  ];
  for (const [sub, names] of halves) {
    for (const name of names) {
      const from = join(dir, name);
      const to = join(dir, sub, name);
      if (!existsSync(from) || existsSync(to)) continue;
      try {
        mkdirSync(join(dir, sub), { recursive: true });
        renameSync(from, to);
        moved.push(to);
      } catch (error) {
        console.warn(
          `[session-navigator] could not move ${name} into ${sub}/, keeping it in place:`,
          error?.message ?? error,
        );
      }
    }
  }
  if (moved.length > 0) {
    console.info(`[session-navigator] data layout migrated: ${moved.length} document(s) moved into ${USERDATA_DIR_NAME}/ and ${CACHE_DIR_NAME}/`);
  }
  return moved;
}

/**
 * Create the data directory (and its sub-directories) if missing, migrate the
 * documents into their folders, and clear leftover atomic-write temp files.
 * Safe to call on every start.
 *
 * @param {string} [dir] Defaults to {@link pluginDataDir}.
 * @returns {{ dir: string, created: boolean, subdirs: string[], moved: string[] }}
 */
export function ensureDataDir(dir = pluginDataDir()) {
  const existed = existsSync(dir);
  mkdirSync(dir, { recursive: true });
  const moved = migrateDocumentsLayout(dir);
  ensureDirs(dir, DATA_SUBDIRS);
  cleanTmp(dir);
  return { dir, created: !existed, subdirs: [...DATA_SUBDIRS], moved };
}

/**
 * Clear leftover atomic-write temp files, and rescue anything a previous build
 * parked next to them.
 *
 * Only `*.tmp` files are atomic-write leftovers: their names carry the target
 * basename, the pid and random hex (`tree.v1.json.1234.abcd.tmp`), so a plain
 * `rm` of everything in `.tmp` is what deleted the quarantined documents this
 * plugin had deliberately set aside. Those (`*.corrupt-*`) are moved into
 * `quarantine/` instead, where nothing sweeps them.
 *
 * @param {string} dir
 * @returns {number} number of removed entries
 */
export function cleanTmp(dir) {
  const tmp = join(dir, ".tmp");
  if (!existsSync(tmp)) return 0;
  const quarantine = join(dir, QUARANTINE_DIR_NAME);
  let removed = 0;
  let entries;
  try {
    entries = readdirSync(tmp, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const from = join(tmp, entry.name);
    if (entry.name.includes(".corrupt-")) {
      try {
        mkdirSync(quarantine, { recursive: true });
        renameSync(from, join(quarantine, entry.name));
      } catch {
        /* left in place; retried on the next start */
      }
      continue;
    }
    if (!entry.name.endsWith(".tmp")) continue;
    try {
      rmSync(from, { recursive: true, force: true });
      removed += 1;
    } catch {
      /* a live process may still hold it; retried on the next start */
    }
  }
  return removed;
}

/** Name of the pointer file a moved-away directory carries. */
export const LOCATION_FILE = ".location";

/**
 * The location this plugin uses when nothing overrides it.
 *
 * `os.homedir()` is only the last resort: tests pass a fake environment, and on
 * Windows `USERPROFILE` is what actually decides where the home directory is.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function defaultDataDir(env = process.env) {
  const home = homeOf(env);
  const current = join(home, DATA_DIR_NAME);
  const legacy = join(home, LEGACY_DATA_DIR_NAME);
  if (!existsSync(current) && existsSync(legacy)) {
    // Adopt the pre-rename directory. A rename is the cheapest possible
    // migration: no copy, no half-written tree, and it fails atomically when
    // another DSH process still has the directory open — in which case the
    // old location keeps working and the next start tries again.
    try {
      renameSync(legacy, current);
      console.info(`[session-navigator] adopted data directory`, legacy, "->", current);
      return current;
    } catch (error) {
      console.warn(`[session-navigator] could not rename`, legacy, "->", current, error?.message ?? error);
      return legacy;
    }
  }
  return current;
}

/**
 * Follow `<dir>/.location` to the directory this one was migrated to.
 *
 * A directory that has been moved away is kept (mode `copy`) or deleted (mode
 * `move`). In the copy case the old tree is still on disk and a later start
 * would happily read the stale copy, so the migration leaves a pointer behind
 * and this function follows it. A chain is followed up to a small bound so a
 * hand-edited loop cannot hang the start-up.
 *
 * @param {string} dir
 * @returns {string} the directory to actually use
 */
function followLocation(dir) {
  let current = dir;
  for (let hop = 0; hop < 8; hop += 1) {
    const next = readMovedTo(current);
    if (!next || next === current) return current;
    current = next;
  }
  return current;
}

/**
 * @param {string} dir
 * @returns {string | null}
 */
function readMovedTo(dir) {
  try {
    const text = readFileSync(join(dir, LOCATION_FILE), "utf8");
    const parsed = JSON.parse(text);
    const movedTo = parsed?.movedTo;
    if (typeof movedTo !== "string" || movedTo.trim() === "") return null;
    return resolve(movedTo.trim());
  } catch {
    return null;
  }
}

/**
 * The `dataDir.current` recorded in a directory's own settings document.
 *
 * This is the third level of the resolution order: the settings file is what a
 * migration rewrites, so reading it is how a later start finds the new home
 * even when the old directory has been deleted.
 *
 * @param {string} dir
 * @returns {string | null}
 */
function readStoredLocation(dir) {
  // Two candidates: the document's current home, then the root where a build
  // before the userdata/ split left it. The fallback is what lets a start after
  // an upgrade still find the recorded `dataDir.current`.
  const candidates = [join(dir, USERDATA_DIR_NAME, "settings.v1.json"), join(dir, "settings.v1.json")];
  for (const file of candidates) {
    try {
      const text = readFileSync(file, "utf8");
      const current = JSON.parse(text)?.dataDir?.current;
      if (typeof current !== "string" || current.trim() === "") continue;
      return resolve(current.trim());
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * Resolve the data directory, honouring the three-level fallback:
 *
 *   1. `DSH_SE_DATA_DIR`            (tests, and an explicit override)
 *   2. `<default>/settings.v1.json` `dataDir.current`  (a completed migration)
 *   3. `<default>`                  (first run)
 *
 * The default directory's `.location` pointer is followed as well, so a
 * `copy` migration that left the old tree behind is not read twice.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveDataDir(env = process.env) {
  const fallback = defaultDataDir(env);
  const fromEnv = env?.[DATA_DIR_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return pluginDataDir(env);

  const stored = readStoredLocation(fallback);
  if (stored) {
    // A recorded location is honoured only if it is still a place this plugin
    // may own: the settings file is plain JSON on disk, and a hand edit (or a
    // stale pointer from another machine) must not relocate the trash onto a
    // root or into DSH's own tree.
    if (isUsableDataDir(stored, env)) return stored;
    console.warn(`[session-navigator] recorded data directory is not usable, falling back:`, stored);
  }

  return followLocation(fallback);
}

/**
 * Path helpers for everything under the data directory.
 *
 * @param {string} [dir]
 */
export function dataPaths(dir = pluginDataDir()) {
  return {
    root: dir,
    // The directory itself, for files that are not documents of their own — the
    // move journal writes `<dataDir>/move-journal.v1.json` beside the folders.
    dataDir: dir,
    // The documents are split in two: `userdata/` is the part a user would miss
    // after a reinstall, `cache/` the part that can be rebuilt. Everything else
    // (trash, wallpaper, quarantine, `.tmp`, component/, detached/, the move
    // journal) stays at the root, so a purge or a cache wipe names the same
    // paths it always named.
    userdata: join(dir, USERDATA_DIR_NAME),
    cache: join(dir, CACHE_DIR_NAME),
    tree: join(dir, USERDATA_DIR_NAME, "tree.v1.json"),
    annotations: join(dir, USERDATA_DIR_NAME, "annotations.v1.json"),
    settings: join(dir, USERDATA_DIR_NAME, "settings.v1.json"),
    trashIndex: join(dir, "trash", "index.v1.json"),
    trashDir: join(dir, "trash"),
    // The 会话内容 index cache (src/sources/content.js). A derived file, not a
    // document: losing it costs one rebuild, so it is deleted rather than
    // migrated, and 清理缓存 / 清除数据 both take it.
    //
    // The `.v1` in this name is a slot, not the schema version — the payload
    // carries that (CACHE_VERSION), and a payload this build does not know is
    // ignored and overwritten in place. Keeping one stable name is deliberate:
    // renaming it would orphan the old file instead of replacing it.
    contentIndex: join(dir, CACHE_DIR_NAME, "content-index.v1.json"),
    // The sessions manifest (src/sources/manifest.js): headers and projection
    // facts keyed by the version of the file they came from, so a start can stat
    // its way out of decoding every log. A derived file like the index above —
    // losing it costs one full scan and never a session — and its `.v1` is a
    // slot, not the schema version.
    manifest: join(dir, CACHE_DIR_NAME, "sessions-manifest.v1.json"),
    // AI 字段: one stored record per session, plus the cumulative
    // token ledger. A document, not a cache — the text cost money to produce
    // and cannot be reproduced, so it is written and kept like annotations are.
    summaries: join(dir, USERDATA_DIR_NAME, "summaries.v1.json"),
    // 更新说明 delivery record: which version's notes this install has already
    // shown (src/host/notes-seen.js). On the host rather than in localStorage
    // because the web GUI changes port — and therefore origin — every launch.
    notesSeen: join(dir, USERDATA_DIR_NAME, "notes-seen.v1.json"),
    tmpDir: join(dir, ".tmp"),
    quarantine: join(dir, QUARANTINE_DIR_NAME),
  };
}
