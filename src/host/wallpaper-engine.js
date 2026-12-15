/**
 * Read-only view of the wallpapers installed by the Wallpaper Engine desktop application (Steam app 431960).
 * The application keeps its library in `workshop/content/431960` and `projects/`, and its active selection in
 * `config.json`; nothing here changes those files or talks to the running application.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** The one shape an engine wallpaper id may take: an opaque hash of its project directory. */
const ENGINE_ID = /^we-[0-9a-f]{16}$/;

/** Preview image extensions Wallpaper Engine projects use, mapped to the Content-Type the browser needs. */
const PREVIEW_TYPES = Object.freeze({
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
});

/** Video extensions a detached window can play directly as the moving wallpaper. */
const VIDEO_TYPES = Object.freeze({
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
});

/** How long a scanned library is reused; the active selection is re-read on every snapshot regardless. */
const DEFAULT_TTL_MS = 30000;

/** How long an install-path lookup is trusted; the application is installed once, not twice a minute. */
const LOCATE_TTL_MS = 30000;

/**
 * @param {string} value
 * @returns {string} a value safe to show as a title: no control characters, bounded length
 */
function cleanTitle(value, fallback) {
  const raw = typeof value === "string" ? value : "";
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || fallback || "Wallpaper").slice(0, 180);
}

/**
 * A project.json names its preview and video by bare file name; directory parts, drive prefixes and dot names are refused.
 * @param {unknown} value
 * @returns {string} bare file name or ""
 */
function bareName(value) {
  if (typeof value !== "string" || /[\\/:]/.test(value)) return "";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned === "." || cleaned === ".." ? "" : cleaned;
}

/** @param {string} path @returns {Promise<any>} parsed JSON, or null when unreadable */
async function readJson(path) {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/** Resolve a regular file under a project, refusing absolute names and symlinks that lead outside it.
 * @param {string} root @param {string} name
 * @returns {Promise<{ path: string, name: string, info: any } | null>} */
async function projectFile(root, name) {
  if (!name) return null;
  try {
    const base = await realpath(root);
    const actual = await realpath(resolve(base, name));
    const info = await stat(actual);
    if (!info.isFile()) return null;
    const rel = relative(base, actual);
    const inside = process.platform === "win32" ? rel.toLowerCase() : rel;
    if (!rel || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return null;
    return { path: actual, name: rel.replaceAll("\\", "/"), info };
  } catch {
    return null;
  }
}

/** @param {string} path @returns {Promise<boolean>} */
async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** @param {string} root @returns {Promise<boolean>} whether this looks like a Wallpaper Engine install directory */
async function looksLikeRoot(root) {
  if (!root) return false;
  if (await isFile(join(root, "config.json"))) return true;
  try {
    return (await stat(join(root, "projects"))).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Ask one registry value; `reg query` is present on every supported Windows and needs no dependency.
 * @param {string} key @param {string} name @returns {Promise<string>}
 */
async function registryValue(key, name) {
  try {
    const { stdout } = await exec("reg.exe", ["query", key, "/v", name], { windowsHide: true, timeout: 3000 });
    const match = new RegExp("^\\s*" + name + "\\s+REG_\\w+\\s+(.+?)\\s*$", "mi").exec(String(stdout));
    return match ? match[1].replace(/^"|"$/g, "").trim() : "";
  } catch {
    return "";
  }
}

/**
 * Find the application through the places its installer and Steam record it.
 * @returns {Promise<string>} install root, or "" when Wallpaper Engine is not installed
 */
async function findInstallRoot() {
  const candidates = [];
  const enginePath = await registryValue("HKCU\\Software\\WallpaperEngine", "installPath");
  if (enginePath) candidates.push(enginePath, dirname(enginePath));
  for (const key of [
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App 431960",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App 431960",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App 431960",
  ]) {
    const location = await registryValue(key, "InstallLocation");
    if (location) candidates.push(location);
  }
  for (const candidate of candidates) {
    if (await looksLikeRoot(candidate)) return resolve(candidate);
  }
  return "";
}

/**
 * Every possible Steam workshop directory for the app: the library the application sits in, plus the libraries
 * listed in Steam's libraryfolders.vdf (the installation and the subscriptions can live on different drives).
 * @param {string} root @returns {Promise<string[]>}
 */
async function workshopDirectories(root) {
  const steamApps = resolve(root, "..", "..");
  const libraries = [steamApps];
  try {
    const vdf = await readFile(join(steamApps, "libraryfolders.vdf"), "utf8");
    for (const match of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
      const unescaped = match[1].replace(/\\\\/g, "\\");
      if (unescaped) libraries.push(join(unescaped, "steamapps"));
    }
  } catch {
    // A portable install has no library list: the application's own library is still scanned.
  }
  const directories = [];
  const seen = new Set();
  for (const library of libraries) {
    const directory = resolve(library, "workshop", "content", "431960");
    const key = process.platform === "win32" ? directory.toLowerCase() : directory;
    if (seen.has(key)) continue;
    seen.add(key);
    directories.push(directory);
  }
  return directories;
}

/**
 * @param {string} path
 * @param {any} info stat result
 * @returns {{ path: string, type: string, bytes: number, modified: number }}
 */
function fileRecord(path, info) {
  return { path, type: "", bytes: info.size, modified: Math.round(info.mtimeMs) };
}

/**
 * Turn one project directory into an item, or null when it has no picture the window could draw.
 * @param {string} dir @param {string} folder @param {"workshop" | "builtin" | "local"} source
 * @returns {Promise<any>}
 */
async function scanProject(dir, folder, source) {
  const project = await readJson(join(dir, "project.json"));
  if (!project || typeof project !== "object") return null;
  const previewName = bareName(project.preview);
  const previewExt = extname(previewName).toLowerCase();
  const previewMime = PREVIEW_TYPES[previewExt];
  if (!previewName || !previewMime) return null;
  const previewFile = await projectFile(dir, previewName);
  if (!previewFile) return null;
  const kind = typeof project.type === "string" ? project.type.trim().toLowerCase() : "scene";
  const poster = { ...fileRecord(previewFile.path, previewFile.info), type: previewMime };
  let video = null;
  if (kind === "video") {
    const videoName = bareName(project.file);
    const videoExt = extname(videoName).toLowerCase();
    const videoMime = VIDEO_TYPES[videoExt];
    if (videoName && videoMime) {
      try {
        const videoFile = await projectFile(dir, videoName);
        if (videoFile) video = { ...fileRecord(videoFile.path, videoFile.info), type: videoMime };
      } catch {
        // The poster is still a usable still of the clip.
      }
    }
  }
  const key = process.platform === "win32" ? resolve(dir).toLowerCase() : resolve(dir);
  const id = "we-" + createHash("sha256").update(key).digest("hex").slice(0, 16);
  const entry = typeof project.file === "string" ? project.file.trim() : "";
  return { id, title: cleanTitle(project.title, folder), kind, source, dir: resolve(dir), entry, project, poster, video };
}

/**
 * @param {string} root @returns {Promise<{ items: any[], byId: Map<string, any>, byDir: Map<string, any> }>}
 */
async function scanLibrary(root) {
  const groups = [];
  for (const directory of await workshopDirectories(root)) groups.push([directory, "workshop"]);
  groups.push([join(root, "projects", "myprojects"), "local"]);
  groups.push([join(root, "projects", "defaultprojects"), "builtin"]);
  /** @type {any[]} */
  const items = [];
  const seen = new Set();
  for (const [directory, source] of groups) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const item = await scanProject(join(directory, entry.name), entry.name, source);
      if (!item) continue;
      const dirKey = process.platform === "win32" ? item.dir.toLowerCase() : item.dir;
      if (seen.has(dirKey)) continue;
      seen.add(dirKey);
      items.push(item);
    }
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const byDir = new Map(items.map((item) => [process.platform === "win32" ? item.dir.toLowerCase() : item.dir, item]));
  return { items, byId, byDir };
}

/**
 * The file of the first selected monitor in the application's config, or "".
 * @param {any} config parsed config.json
 * @returns {string}
 */
function selectedFile(config) {
  if (!config || typeof config !== "object") return "";
  for (const [name, value] of Object.entries(config)) {
    if (name === "?installdirectory" || !value || typeof value !== "object") continue;
    const selected = value.general?.wallpaperconfig?.selectedwallpapers;
    if (!selected || typeof selected !== "object") continue;
    const monitors = Object.keys(selected).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const monitor of monitors) {
      const file = selected[monitor]?.file;
      if (typeof file === "string" && file.trim() !== "") return file.trim();
    }
  }
  return "";
}

/**
 * Create one engine reader. The application is discovered once (or pinned by `root`), its library is cached for
 * `ttlMs`, and the active wallpaper is read from config.json on every snapshot so a change in Wallpaper Engine
 * reaches the detached window on its next poll.
 * @param {{ root?: string, ttlMs?: number }} [options]
 */
export function createWallpaperEngine(options = {}) {
  const fixedRoot = typeof options.root === "string" ? options.root : "";
  const ttlMs = Number.isFinite(options.ttlMs) ? Math.max(0, Number(options.ttlMs)) : DEFAULT_TTL_MS;
  let located = "";
  let locatedAt = 0;
  let locatedOnce = false;
  let library = null;
  let libraryAt = 0;
  let scanning = null;

  /** @returns {Promise<string>} */
  async function locate() {
    if (fixedRoot) return (await looksLikeRoot(fixedRoot)) ? resolve(fixedRoot) : "";
    const now = Date.now();
    if (locatedOnce && now - locatedAt < LOCATE_TTL_MS) return located;
    located = await findInstallRoot();
    locatedAt = now;
    locatedOnce = true;
    return located;
  }

  /** @param {string} root */
  async function libraryFor(root) {
    const now = Date.now();
    if (library && now - libraryAt < ttlMs) return library;
    if (scanning) return scanning;
    scanning = scanLibrary(root)
      .then((next) => {
        library = next;
        libraryAt = Date.now();
        return next;
      })
      .finally(() => {
        scanning = null;
      });
    return scanning;
  }

  return {
    /** @returns {Promise<{ available: boolean, items: { id: string, title: string, type: "video" | "image", kind: string, source: string, modified: number, posterModified: number }[], activeId: string }>} */
    async snapshot() {
      const root = await locate();
      if (!root) return { available: false, items: [], activeId: "" };
      try {
        const record = await libraryFor(root);
        const config = await readJson(join(root, "config.json"));
        const file = selectedFile(config);
        let activeId = "";
        if (file) {
          let dir = dirname(resolve(file));
          if (process.platform === "win32") dir = dir.toLowerCase();
          activeId = record.byDir.get(dir)?.id ?? "";
        }
        const items = record.items.map((item) => ({
          id: item.id,
          title: item.title,
          type: item.video ? "video" : "image",
          kind: item.kind,
          source: item.source,
          modified: Math.round((item.video ?? item.poster).modified),
          posterModified: item.poster.modified,
        }));
        return { available: true, items, activeId };
      } catch {
        return { available: false, items: [], activeId: "" };
      }
    },

    /**
     * Resolve one opaque id to the files it may be drawn from.
     * @param {string} id
     * @returns {Promise<{ poster: { path: string, type: string, bytes: number, modified: number }, media: { path: string, type: string, bytes: number, modified: number }, type: "video" | "image" } | null>}
     */
    async resolve(id) {
      if (typeof id !== "string" || !ENGINE_ID.test(id)) return null;
      const root = await locate();
      if (!root) return null;
      try {
        const item = (await libraryFor(root)).byId.get(id);
        if (!item) return null;
        return { poster: item.poster, media: item.video ?? item.poster, type: item.video ? "video" : "image" };
      } catch {
        return null;
      }
    },

    /**
     * Resolve one opaque id to the live project WebWallGL can render: only web pages and scenes, never arbitrary files.
     * The directory is the project's own folder; callers must refuse anything outside it.
     * @param {string} id
     * @returns {Promise<{ id: string, kind: "web" | "scene", dir: string, file: string, project: Record<string, any> } | null>}
     */
    async resolveLive(id) {
      if (typeof id !== "string" || !ENGINE_ID.test(id)) return null;
      const root = await locate();
      if (!root) return null;
      try {
        const item = (await libraryFor(root)).byId.get(id);
        if (!item || (item.kind !== "web" && item.kind !== "scene")) return null;
        const requested = item.entry || (item.kind === "web" ? "index.html" : "scene.pkg");
        // The authoring source named in project.json is often missing from installed scenes, which ship the pack instead.
        const loose = item.kind === "scene" && /\.json$/i.test(requested) ? await projectFile(item.dir, requested) : null;
        const entry = loose ?? await projectFile(item.dir, item.kind === "scene" && /\.json$/i.test(requested) ? "scene.pkg" : requested);
        if (!entry) return null;
        return { id: item.id, kind: item.kind, dir: item.dir, file: entry.name, project: item.project };
      } catch {
        return null;
      }
    },
  };
}
