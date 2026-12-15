// Live wallpaper routes: the optional WebWallGL runtime and the read-only project files it needs. Everything is
// resolved from an opaque engine id through the same scanner the picker uses; no request path ever reaches the disk
// without an inside-the-project check, and symlinks that leave the project are refused.
import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

import { defaultWebwallglRuntime } from "../host/webwallgl.js";
import { codedError } from "../store/sidecar.js";
import { defaultWallpaperEngine, sendMedia } from "./wallpaper.js";

/** Known extension -> Content-Type for loose projects and packaged pages. */
const TYPES = Object.freeze({
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  cjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  wasm: "application/wasm",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  flac: "audio/flac",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  pkg: "application/octet-stream",
  bin: "application/octet-stream",
  glsl: "text/plain; charset=utf-8",
  vert: "text/plain; charset=utf-8",
  frag: "text/plain; charset=utf-8",
});

/** The runtime manager for this request. */
function runtimeOf(api) {
  return api.wallpaperRuntime ?? defaultWebwallglRuntime;
}

/**
 * The project a live id names, or a 404-shaped coded error.
 * @param {any} api
 * @param {string} id
 */
async function liveTarget(api, id) {
  const target = await (api.wallpaperEngine ?? defaultWallpaperEngine).resolveLive(id);
  if (!target) throw codedError("wallpaper-not-found", "这个 Wallpaper Engine 壁纸没有可动态渲染的网页或场景");
  return target;
}

/**
 * Split a project-relative path into safe segments. Backslashes count as separators on Windows, and absolute paths,
 * drive prefixes, empty names and parent steps never become a path on disk.
 * @param {unknown} value
 * @returns {string[]}
 */
function segmentsOf(value) {
  const raw = typeof value === "string" ? value : "";
  if (raw === "" || raw.includes("\0")) throw codedError("bad-request", "壁纸资源路径无效");
  const parts = raw.replaceAll("\\", "/").split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === ".." || part.includes(":"))) {
    throw codedError("bad-request", "壁纸资源路径无效");
  }
  return parts;
}

/**
 * Resolve one regular file inside the project and refuse symlink escapes.
 * @param {string} dir
 * @param {string[]} parts
 * @returns {Promise<{ path: string, size: number, mtimeMs: number }>}
 */
async function fileInside(dir, parts) {
  let root;
  try {
    root = await realpath(dir);
  } catch {
    throw codedError("wallpaper-not-found", "这个 Wallpaper Engine 壁纸已不在本机");
  }
  const candidate = resolve(root, ...parts);
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw codedError("wallpaper-not-found", "壁纸资源不在项目目录内");
  let real;
  let info;
  try {
    real = await realpath(candidate);
    info = await stat(real);
  } catch {
    throw codedError("wallpaper-not-found", "壁纸资源不存在");
  }
  const inside = relative(root, real);
  if (inside === "" || inside.startsWith("..") || inside.includes(sep + "..") || isAbsolute(inside)) {
    throw codedError("wallpaper-not-found", "壁纸资源不在项目目录内");
  }
  if (!info.isFile()) throw codedError("wallpaper-not-found", "壁纸资源不存在");
  return { path: real, size: info.size, mtimeMs: info.mtimeMs };
}

/** The live renderer routes; the detached window's frame is static, the files and runtime are data-driven. */
export const wallpaperLiveRoutes = {
  /** The optional runtime state: absent until a manual install, installed once verified on disk. */
  "GET /wallpaper/runtime": async (api) => runtimeOf(api).status(api.dataDir),

  /** The manual switch's action: download, verify and publish WebWallGL now. No-op when already installed. */
  "POST /wallpaper/runtime/install": async (api) => runtimeOf(api).install(api.dataDir),
  "DELETE /wallpaper/runtime": async (api) => runtimeOf(api).uninstall(api.dataDir),

  /** The pinned runtime script for the live frame; an empty stub before installation keeps the route a raw asset. */
  "GET /ui/webwallgl.js": async (api, req, res) => runtimeOf(api).serveScript(api.dataDir, res),

  /** The sanitized project document; type comes from the scanner, never from a request. */
  "GET /wallpaper/live/:id/project.json": async (api, req) => {
    const target = await liveTarget(api, req?.params?.id);
    const file = segmentsOf(target.file).join("/");
    return { ...target.project, type: target.kind, file };
  },

  /** One project file with Range support: the page entry, loose scene shaders and textures, or the scene.pkg container. */
  "GET /wallpaper/live/:id/*": async (api, req, res) => {
    const target = await liveTarget(api, req?.params?.id);
    const info = await fileInside(target.dir, segmentsOf(req?.params?.["*"]));
    const type = TYPES[extname(info.path).slice(1).toLowerCase()] ?? "application/octet-stream";
    // The wrapper and the webpage's own subresources both use this route. It never asks any HTTP cache to keep
    // raw project files; only WebWallGL's own renderer cache survives between live frames.
    await sendMedia(req, res, { path: info.path, bytes: info.size, type });
  },
};
