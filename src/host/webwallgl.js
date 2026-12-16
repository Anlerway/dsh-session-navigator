// The optional WebWallGL runtime for live web and scene wallpapers. Nothing is fetched or written until install() is
// called by the explicit manual switch; status() only looks at the disk. The runtime is a pinned npm artifact: its
// tarball integrity and the extracted script digest are both verified before a byte is published.
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { codedError } from "../store/sidecar.js";

/** The package version and its npm tarball. */
export const WEBWALLGL_VERSION = "3.2.0";
const WEBWALLGL_TARBALL_URL = `https://registry.npmjs.org/webwallgl/-/webwallgl-${WEBWALLGL_VERSION}.tgz`;
const WEBWALLGL_TARBALL_INTEGRITY = "sha512-ix+OMFJmAS1WB4Rzi0MFnN+ip4MgVjNNsOsrpwJv6CsgFfWY2ri1GqrO1MMmAeE30FejUvFO6ATlzc9zKNhj1w==";
const WEBWALLGL_SCRIPT_NAME = "webwallgl.global.min.js";
const WEBWALLGL_SCRIPT_SHA256 = "5b9+n9ZSDHBBJjw/VaKNcWlMLk/k5XQEfBXHtwddhdo=";
const WEBWALLGL_SCRIPT_BYTES = 1132796;

/** The tarball member that becomes the runtime. */
const TAR_ENTRY = `package/${WEBWALLGL_SCRIPT_NAME}`;

/** Refuse a response larger than the real artifact many times over. */
const MAX_TARBALL_BYTES = 8 * 1024 * 1024;

/** Refuse a decompressed archive larger than the real one many times over. */
const MAX_UNPACKED_BYTES = 16 * 1024 * 1024;

/**
 * Where the pinned runtime lives: `<dataDir>/wallpaper/runtime/webwallgl/<version>`, inside the data directory
 * rather than the repository or profile.
 * @param {string} dataDir
 * @returns {string}
 */
export function webwallglDir(dataDir) {
  return join(dataDir, "wallpaper", "runtime", "webwallgl", WEBWALLGL_VERSION);
}

/**
 * Where the pinned runtime script lives under a data directory.
 * @param {string} dataDir
 * @returns {string}
 */
export function webwallglScript(dataDir) {
  return join(webwallglDir(dataDir), WEBWALLGL_SCRIPT_NAME);
}

/**
 * Whether this data directory can hold the runtime.
 * @param {any} dataDir
 * @returns {string}
 */
function usableDir(dataDir) {
  if (typeof dataDir !== "string" || dataDir === "") {
    throw codedError("capability-missing", "这个运行环境没有自己的数据目录，WebWallGL 运行时无处可放");
  }
  return dataDir;
}

/**
 * Compare two digests without leaking where they differ.
 * @param {Buffer} left
 * @param {Buffer} right
 * @returns {boolean}
 */
function sameDigest(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Check a downloaded tarball against the pinned SRI sha512 value.
 * @param {Buffer} bytes
 * @returns {boolean}
 */
function tarballMatches(bytes) {
  return sameDigest(createHash("sha512").update(bytes).digest(), Buffer.from(WEBWALLGL_TARBALL_INTEGRITY.slice(7), "base64"));
}

/**
 * Check the extracted script against its pinned digest and size.
 * @param {Buffer} bytes
 * @returns {boolean}
 */
function scriptMatches(bytes) {
  return bytes.length === WEBWALLGL_SCRIPT_BYTES &&
    sameDigest(createHash("sha256").update(bytes).digest(), Buffer.from(WEBWALLGL_SCRIPT_SHA256, "base64"));
}

/**
 * Read one NUL-terminated UTF-8 string from a tar header.
 * @param {Buffer} block
 * @param {number} start
 * @param {number} length
 * @returns {string}
 */
function field(block, start, length) {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return (end === -1 ? slice : slice.subarray(0, end)).toString("utf8");
}

/**
 * Extract the one script member from a gzip-compressed tar archive. Only regular files are considered; pax and GNU
 * extended headers are skipped through their own size, and no path on disk is ever built from a member name.
 * @param {Buffer} gzip
 * @returns {Buffer}
 */
export function extractRuntimeScript(gzip) {
  const tar = gunzipSync(gzip, { maxOutputLength: MAX_UNPACKED_BYTES });
  let offset = 0;
  let pendingPath = "";
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const rawSize = field(header, 124, 12).trim();
    const size = rawSize === "" ? 0 : parseInt(rawSize, 8);
    if (!Number.isFinite(size) || size < 0) break;
    const type = String.fromCharCode(header[156] || 48);
    const body = offset + 512;
    const full = prefix ? `${prefix}/${name}` : name;
    if (type === "x" || type === "g" || type === "L") {
      if (type !== "x" && type !== "g") pendingPath = tar.subarray(body, body + size).toString("utf8").replace(/\0+$/, "");
      offset = body + Math.ceil(size / 512) * 512;
      continue;
    }
    const member = pendingPath || full;
    pendingPath = "";
    if ((type === "0" || type === "7") && member.replace(/^\.\//, "") === TAR_ENTRY) {
      return Buffer.from(tar.subarray(body, body + size));
    }
    offset = body + Math.ceil(size / 512) * 512;
  }
  throw codedError("webwallgl-invalid", "WebWallGL 运行时压缩包里没有需要的脚本");
}

/**
 * Convert a byte count into a reader-friendly megabyte string for the status line.
 * @param {number} bytes
 * @returns {number}
 */
function tenths(bytes) {
  return Math.round((Number(bytes) / 1048576) * 10) / 10;
}

/**
 * Create one runtime manager. Concurrent installs share one download; only a verified script is published.
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export function createWebwallglRuntime({ fetchImpl = globalThis.fetch, timeoutMs = 60_000 } = {}) {
  /** @type {{ phase: string, received: number, total: number, error: string }} */
  let memory = { phase: "idle", received: 0, total: 0, error: "" };
  /** @type {Promise<any> | null} */
  let inFlight = null;
  /** @type {Promise<any> | null} */
  let removing = null;

  /**
   * The current runtime state for the page. Absent means no script on disk and no download running.
   * @param {string} dataDir
   */
  async function status(dataDir) {
    if (typeof dataDir !== "string" || dataDir === "") {
      return { phase: "unavailable", installed: false, version: WEBWALLGL_VERSION, received: 0, total: 0, error: "" };
    }
    try {
      const script = await readFile(webwallglScript(dataDir));
      if (scriptMatches(script)) {
        return { phase: "installed", installed: true, version: WEBWALLGL_VERSION, bytes: script.length, received: script.length, total: script.length, error: "" };
      }
    } catch {
      // No script yet; memory says whether a download is running or how the last one ended.
    }
    if (memory.phase === "downloading") {
      return { phase: "downloading", installed: false, version: WEBWALLGL_VERSION, received: memory.received, total: memory.total, megabytes: tenths(memory.received), error: "" };
    }
    if (memory.phase === "failed") {
      return { phase: "failed", installed: false, version: WEBWALLGL_VERSION, received: memory.received, total: memory.total, error: memory.error };
    }
    return { phase: "absent", installed: false, version: WEBWALLGL_VERSION, received: 0, total: 0, error: "" };
  }

  /**
   * Download, verify and publish the runtime under this data directory. Calling it while installed is a no-op.
   * @param {string} dataDir
   */
  async function install(dataDir) {
    const dir = usableDir(dataDir);
    if (inFlight) return inFlight;
    while (removing) await removing.catch(() => {});
    const current = await status(dir);
    // Uninstall or another install may have started while the status read was pending.
    if (inFlight) return inFlight;
    if (removing) return install(dir);
    if (current.installed) return current;
    memory = { phase: "downloading", received: 0, total: 0, error: "" };
    inFlight = (async () => {
      const target = webwallglScript(dir);
      const temp = `${target}.download-${process.pid.toString(36)}.tmp`;
      let timer;
      try {
        await mkdir(webwallglDir(dir), { recursive: true });
        // AbortSignal.timeout()'s timer is unref'd on Node 22, so a stalled download can let an otherwise idle
        // event loop exit instead of timing out. Keep a referenced timer so the abort always fires.
        const controller = new AbortController();
        timer = setTimeout(() => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), timeoutMs);
        const response = await fetchImpl(WEBWALLGL_TARBALL_URL, {
          redirect: "follow",
          headers: { accept: "application/octet-stream" },
          signal: controller.signal,
        });
        if (!response.ok) throw codedError("webwallgl-download", `WebWallGL 下载失败：HTTP ${response.status}`);
        const declared = Number(response.headers.get("content-length") ?? 0);
        if (Number.isFinite(declared) && declared > MAX_TARBALL_BYTES) throw codedError("webwallgl-download", "WebWallGL 下载内容异常：文件过大");
        memory.total = Number.isFinite(declared) && declared > 0 ? declared : 0;
        /** @type {Buffer[]} */
        const parts = [];
        let received = 0;
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > MAX_TARBALL_BYTES) {
            await reader.cancel().catch(() => {});
            throw codedError("webwallgl-download", "WebWallGL 下载内容异常：文件过大");
          }
          memory.received = received;
          parts.push(Buffer.from(value));
        }
        memory.received = received;
        const tarball = Buffer.concat(parts, received);
        if (!tarballMatches(tarball)) throw codedError("webwallgl-invalid", "WebWallGL 运行时校验失败：压缩包摘要不匹配");
        const script = extractRuntimeScript(tarball);
        if (!scriptMatches(script)) throw codedError("webwallgl-invalid", "WebWallGL 运行时校验失败：脚本摘要不匹配");
        await writeFile(temp, script);
        await rename(temp, target);
        memory = { phase: "idle", received: script.length, total: script.length, error: "" };
        return { phase: "installed", installed: true, version: WEBWALLGL_VERSION, bytes: script.length, received: script.length, total: script.length, error: "" };
      } catch (failure) {
        await rm(temp, { force: true }).catch(() => {});
        const message = String(failure?.message ?? failure);
        memory = { phase: "failed", received: memory.received, total: memory.total, error: message };
        throw codedError(failure?.code === "webwallgl-invalid" ? "webwallgl-invalid" : "webwallgl-download", message);
      } finally {
        clearTimeout(timer);
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /**
   * Remove this version's runtime under `<dataDir>/wallpaper/runtime/webwallgl`. An absent runtime is a no-op.
   * @param {string} dataDir
   */
  async function uninstall(dataDir) {
    const dir = usableDir(dataDir);
    if (inFlight) throw codedError("bad-request", "WebWallGL 运行时正在下载，暂时不能卸载");
    if (removing) return removing;
    const operation = (async () => {
      try {
        await rm(webwallglDir(dir), { recursive: true, force: true });
        memory = { phase: "idle", received: 0, total: 0, error: "" };
        return await status(dir);
      } finally {
        if (removing === operation) removing = null;
      }
    })();
    removing = operation;
    return operation;
  }

  /**
   * Serve the verified script, or an inert comment when it is not installed.
   * @param {string} dataDir
   * @param {any} res
   */
  async function serveScript(dataDir, res) {
    let body = null;
    try {
      const script = webwallglScript(usableDir(dataDir));
      const bytes = await readFile(script);
      if (scriptMatches(bytes)) body = bytes;
    } catch {
      body = null;
    }
    const output = body ?? Buffer.from(`/* WebWallGL ${WEBWALLGL_VERSION} runtime is not installed */\n`);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Content-Length", String(output.byteLength));
    res.setHeader("Cache-Control", "no-store");
    res.end(output);
  }

  return { status, install, uninstall, serveScript };
}

/** The machine-wide runtime manager. */
export const defaultWebwallglRuntime = createWebwallglRuntime();
