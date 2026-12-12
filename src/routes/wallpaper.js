// routes group wallpaper (4 routes): one image or one video, laid under the panel of the detached window. The file belongs to the plugin and is not in the cache - cleaning the cache will not take it away, and changing the data directory moves it along.
// Uploads use the raw body instead of JSON: a 4K image or a ten-second video is 1.34 times bigger in base64 and does not fit the 8 MB JSON limit (see the RAW_BODY_ROUTES exception in the dispatch of src/index.js).
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import { extname, join } from "node:path";

import { CUSTOM_FILE, normalizeSettings } from "../domain/settings.js";
import { expectedRevision } from "../routes/shared.js";
import { codedError } from "../store/sidecar.js";

export const RESERVE_BYTES = 256 * 1024 * 1024;

/** There is no fixed upload limit, the disk itself is the boundary: at least this much has to remain after the write, otherwise 507 disk-full. */
const CHECK_EVERY_BYTES = 32 * 1024 * 1024;

/** Watch the disk while writing: ask for the free space again every this many bytes. */
const TYPES = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
});

/** Known extension -> Content-Type. Anything else is refused, because the window only draws things of these kinds. */
const BY_TYPE = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/ogg": "ogv",
});

/** The reverse table: Content-Type -> extension, a fallback for uploads without a file name (or with a name that has no extension). */
const KEPT_EXTENSIONS = Object.keys(TYPES);

/** These extensions all count as old wallpaper in the directory and are cleared together on a change. */
function wallpaperDir(api) {
  if (typeof api?.dataDir !== "string" || api.dataDir === "") {
    throw codedError("capability-missing", "这个运行环境没有自己的数据目录，壁纸无处可放");
  }
  return join(api.dataDir, "wallpaper");
}

/** The wallpaper directory, `<dataDir>/wallpaper/`; computed every time, because `api.dataDir` changes when the data directory does.
 * @param {any} api
 * @returns {string} */
function displayName(value) {
  const raw = typeof value === "string" ? value : "";
  // The part of a file name that may stay: basename only, control characters removed, cut at 120 characters - it is a name, not a path.
  // @param {unknown} value
  // @returns {string}
  const tail = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = tail.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, 120);
}

/** A backslash counts as a separator too: on Windows `input.files[0].name` only hands back fragments like `a\\b.png`. */
function extensionFor(name, type) {
  const ext = extname(name).slice(1).toLowerCase();
  if (KEPT_EXTENSIONS.includes(ext)) return ext;
  const bare = String(type ?? "").split(";")[0].trim().toLowerCase();
  return BY_TYPE[bare] ?? "";
}

/** Take the extension from the file name first, then from the Content-Type; an empty string when neither is known.
 * @param {string} name
 * @param {string} type
 * @returns {string} */
async function freeBytes(dir) {
  try {
    const stats = await statfs(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** How many bytes are left on this volume, or null when it cannot be asked - an optional capability, which is steadier than pretending the disk is full on an old runtime.
 * @param {string} dir
 * @returns {Promise<number | null>} */
async function assertRoom(dir, need) {
  const free = await freeBytes(dir);
  if (free === null) return;
  if (need + RESERVE_BYTES > free) {
    const mb = Math.ceil(RESERVE_BYTES / 1024 / 1024);
    throw codedError("disk-full", `磁盘剩余空间不够：写入之后要留 ${mb} MB 余量`);
  }
}

/** Whether these bytes fit: at least RESERVE_BYTES has to remain after the write.
 * @param {string} dir
 * @param {number} need the bytes still to write */
async function receive(req, path, dir) {
  if (typeof req?.[Symbol.asyncIterator] !== "function") {
    throw codedError("bad-request", "上传的内容为空");
  }
  // Write the body to disk byte by byte and delete the half-written file if it fails midway.
  // @param {any} req @param {string} path
  // @param {string} dir the target directory, used to ask for the free space
  // @returns {Promise<number>} the number of bytes written
  // byte lands. Chunked uploads have no such header, hence the loop below.
  const declared = Number(req?.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > 0) await assertRoom(dir, declared);
  const handle = await open(path, "w");
  let size = 0;
  let nextCheck = CHECK_EVERY_BYTES;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size >= nextCheck) {
        nextCheck = size + CHECK_EVERY_BYTES;
        const free = await freeBytes(dir);
        if (free !== null && free < RESERVE_BYTES) {
          throw codedError("disk-full", "磁盘空间不够，壁纸写入没有完成");
        }
      }
      await handle.write(chunk);
    }
    await handle.close();
  } catch (failure) {
    await handle.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw failure;
  }
  if (size === 0) {
    await rm(path, { force: true }).catch(() => {});
    throw codedError("bad-request", "上传的内容为空");
  }
  return size;
}

/** The actual state of the current wallpaper, or null: trust the setting but stat once more, because a deleted file has to show up as no wallpaper.
 * @param {any} api
 * @returns {Promise<{ file: string, name: string, bytes: number, type: string, modified: number, path: string } | null>} */
async function currentFile(api) {
  const settings = normalizeSettings(await api.documents.settings.read());
  const file = settings.wallpaper.custom;
  if (!file || !CUSTOM_FILE.test(file)) return null;
  const dir = wallpaperDir(api);
  const path = join(dir, file);
  let info;
  try {
    info = await stat(path);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  const ext = extname(file).slice(1).toLowerCase();
  return {
    file,
    name: settings.wallpaper.customName || file,
    bytes: info.size,
    type: TYPES[ext] ?? "application/octet-stream",
    modified: Math.round(info.mtimeMs),
    path,
  };
}

/** Delete every old wallpaper in the directory, including the temporary files of a previous run.
 * @param {string} dir */
async function clearDir(dir) {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

/** Parse the Range header. Video needs it for a 206: without 206 Chromium downloads the whole file before it can seek, and a thirty-second looping video would be fetched again every time the window opens.
 * @param {string | undefined} header
 * @param {number} total
 * @returns {{ start: number, end: number } | null} null serves the whole file */
function parseRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;
  let start;
  let end;
  if (rawStart === "") {
    // `bytes=-500`: the last 500 bytes.
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? total - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null;
  return { start, end: Math.min(end, total - 1) };
}

/** Stream one range of the file into the response and wait for it to finish.
 * @param {string} path
 * @param {any} res
 * @param {{ start?: number, end?: number }} [range] */
function streamFile(path, res, range) {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(path, range ? { start: range.start, end: range.end } : undefined);
    stream.on("error", reject);
    res.on("close", resolve);
    res.on("finish", resolve);
    stream.pipe(res);
  });
}

export const wallpaperRoutes = {
  /** What the wallpaper looks like now; the window asks every four seconds, which is more direct than the version number of `/settings`. */
  "GET /wallpaper": async (api) => {
    const file = await currentFile(api);
    return { file: file ? { file: file.file, name: file.name, bytes: file.bytes, type: file.type, modified: file.modified } : null };
  },

  /** Upload one image or one video (raw bytes as the body). The query string `name` is the file name the user sees, and the extension comes from it or from the Content-Type; failure codes bad-request, disk-full (507). */
  "POST /wallpaper/custom": async (api, req, res, query) => {
    const name = displayName(query?.get?.("name"));
    const ext = extensionFor(name, req.headers?.["content-type"]);
    if (!ext) {
      throw codedError("bad-request", "只支持图片（png / jpg / webp / gif / avif / bmp）或视频（mp4 / webm / mov / ogv）");
    }
    const dir = wallpaperDir(api);
    await mkdir(dir, { recursive: true });
    const temp = join(dir, `.upload-${Date.now().toString(36)}.tmp`);
    const bytes = await receive(req, temp, dir);
    // A new wallpaper does not stack: the directory keeps one, so the old one is cleared before the new one lands.
    for (const kept of KEPT_EXTENSIONS) await rm(join(dir, `wallpaper.${kept}`), { force: true }).catch(() => {});
    const file = `wallpaper.${ext}`;
    await rename(temp, join(dir, file));
    const document = await api.documents.settings.mutate(
      (draft) => {
        draft.wallpaper = { ...(draft.wallpaper && typeof draft.wallpaper === "object" ? draft.wallpaper : {}), custom: file, customName: name || file };
      },
      expectedRevision(req, api),
    );
    return {
      file: { file, name: name || file, bytes, type: TYPES[ext], modified: Date.now() },
      settings: normalizeSettings(document),
      revision: document.revision,
    };
  },

  /** The bytes of this wallpaper, Range supported: unlike the assets under `/ui/*` this is a file the user uploaded and it may be a video, so 206 is the condition for playing at all. Failure code wallpaper-not-found. */
  "GET /wallpaper/media": async (api, req, res) => {
    const info = await currentFile(api);
    if (!info) throw codedError("wallpaper-not-found", "还没有设置自定义壁纸");
    const range = parseRange(req.headers?.range, info.bytes);
    res.setHeader("Content-Type", info.type);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "no-store");
    if (!range) {
      res.statusCode = 200;
      res.setHeader("Content-Length", String(info.bytes));
      await streamFile(info.path, res);
      return;
    }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${info.bytes}`);
    res.setHeader("Content-Length", String(range.end - range.start + 1));
    await streamFile(info.path, res, range);
  },

  /** Delete the custom wallpaper and let the window follow the wallpaper plugin again. */
  "DELETE /wallpaper/custom": async (api, req) => {
    await clearDir(wallpaperDir(api));
    const document = await api.documents.settings.mutate(
      (draft) => {
        draft.wallpaper = { ...(draft.wallpaper && typeof draft.wallpaper === "object" ? draft.wallpaper : {}), custom: "", customName: "" };
      },
      expectedRevision(req, api),
    );
    return { settings: normalizeSettings(document), revision: document.revision };
  },
};
