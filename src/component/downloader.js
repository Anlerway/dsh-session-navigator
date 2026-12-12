/** dsh-session-navigator - streaming download with resume, mirrors and progress. The transfer uses **curl**, not `fetch`: inside the DSH host process `fetch` fails for these release URLs (the same URL works from a plain Node script); curl also brings resume (`-C -`), redirects, per-mirror timeouts and a speed floor for free. Progress comes from polling the size of the `.part` file rather than parsing the curl progress line: the file is the fact. */

import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * @typedef {object} DownloadResult
 * @property {number} receivedBytes
 * @property {number} totalBytes
 * @property {string} url the mirror that finished
 * @property {boolean} switched whether a previous mirror failed first
 */

/** How often, in milliseconds, the size of `.part` is sampled as progress. */
const PROGRESS_INTERVAL_MS = 400;

/** The largest asset this plugin downloads. The Electron zip is about 110MB and 1GiB is an order of magnitude of slack, while it also bounds how much disk a hijacked mirror (or a DNS answer pointing at a huge file) can fill before the digest check refuses it. */
const MAX_ASSET_BYTES = 1024 * 1024 * 1024;

/** The safety and robustness flags shared by every curl call: `--proto "=https"` pins real mirrors to TLS, and loopback URLs are the exception so a test can feed a sample.
 * @param {string} [url]
 * @returns {string[]} */
function curlFlags(url = "") {
  const loopback = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
  return [
    "-f",
    "-L",
    "-sS",
    ...(loopback ? [] : ["--proto", "=https", "--proto-redir", "=https"]),
    // schannel on Windows aborts when the revocation check cannot finish (common behind a corporate proxy); the archive gets its digest checked anyway.
    ...(process.platform === "win32" ? ["--ssl-no-revoke"] : []),
  ];
}

/** Read the resume metadata of a partial download.
 * @param {string} file
 * @returns {Promise<{ url?: string, etag?: string, received?: number, totalBytes?: number } | null>} */
async function readPartMeta(file) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Write the resume metadata (temporary file, then rename).
 * @param {string} file
 * @param {object} meta */
async function writePartMeta(file, meta) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  await rename(temp, file);
}

/** How many bytes the `.part` file already has.
 * @param {string} file
 * @returns {Promise<number>} */
export async function partSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

/** Run a command to completion and keep the tail of it for the error message.
 * @param {string} command
 * @param {string[]} args
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      signal: options.signal,
    });
    const out = [];
    const err = [];
    child.stdout?.on("data", (chunk) => out.push(chunk));
    child.stderr?.on("data", (chunk) => {
      err.push(chunk);
      // The tail has to be bounded: a failing mirror can be loud.
      if (err.length > 40) err.shift();
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8").trim(),
      });
    });
  });
}

/** Ask how large the asset is on the mirror, so the progress bar can show a percentage; unknown is 0, because an uncertain bar is better than refusing to download since HEAD was rejected.
 * @param {string} url
 * @returns {Promise<number>} 0 when unknown */
async function probeTotal(url) {
  try {
    const { code, stdout } = await run("curl", [...curlFlags(url), "-I", "-m", "15", url]);
    if (code !== 0) return 0;
    // Following redirects produces several header blocks and the last one wins.
    const matches = [...stdout.matchAll(/^content-length:\s*(\d+)\s*$/gim)];
    const last = matches.at(-1);
    return last ? Number(last[1]) : 0;
  } catch {
    return 0;
  }
}

/** Download one asset with curl, progress taken from the size of the file.
 * @param {object} options
 * @param {string} url
 * @param {string} part destination for the body
 * @param {number} totalBytes 0 when unknown
 * @param {boolean} resumable
 * @param {(progress: { receivedBytes: number, totalBytes: number }) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.maxBytes] refuse a body larger than this
 * @returns {Promise<number>} bytes written */
async function curlDownload({ url, part, totalBytes, resumable, onProgress, signal, maxBytes }) {
  await mkdir(dirname(part), { recursive: true });
  const args = [
    ...curlFlags(url),
    "--retry",
    "2",
    "--retry-delay",
    "1",
    "--connect-timeout",
    "10",
    // A mirror that answers with something much larger than the asset asked for would fill the disk before the digest check refuses it.
    ...(Number.isFinite(maxBytes) && maxBytes > 0 ? ["--max-filesize", String(maxBytes)] : []),
    // A mirror that stalls is abandoned instead of hanging the install.
    "--speed-limit",
    "20000",
    "--speed-time",
    "30",
    "-o",
    part,
    ...(resumable ? ["-C", "-"] : []),
    url,
  ];

  const child = spawn("curl", args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, signal });
  const stderrChunks = [];
  child.stderr?.on("data", (chunk) => {
    stderrChunks.push(chunk);
    if (stderrChunks.length > 20) stderrChunks.shift();
  });
  const stderr = () => Buffer.concat(stderrChunks).toString("utf8").trim();
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    const size = await partSize(part);
    onProgress?.({ receivedBytes: size, totalBytes });
  };
  const timer = setInterval(() => {
    void tick();
  }, PROGRESS_INTERVAL_MS);
  timer.unref?.();

  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (value) => resolve(value ?? -1));
  }).finally(() => {
    stopped = true;
    clearInterval(timer);
  });

  const written = await partSize(part);
  onProgress?.({ receivedBytes: written, totalBytes });

  if (code !== 0) {
    const error = new Error(`curl exited with ${code}: ${stderr().slice(-300) || "no output"}`);
    error.code = "component-download-failed";
    error.exitCode = code;
    throw error;
  }
  return written;
}

/** Fetch the next asset; a partial file for the same URL is resumed.
 * @param {object} options
 * @param {string[]} options.urls mirrors in preference order
 * @param {string} options.part destination for the body
 * @param {string} options.partMeta metadata sidecar
 * @param {(progress: { receivedBytes: number, totalBytes: number, url: string }) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.maxBytes] refuse an asset larger than this
 * @returns {Promise<DownloadResult>} */
export async function downloadAsset({ urls, part, partMeta, onProgress, signal, maxBytes = MAX_ASSET_BYTES }) {
  await mkdir(dirname(part), { recursive: true });
  const previous = await readPartMeta(partMeta);
  let switched = false;
  let lastError = null;

  for (let index = 0; index < urls.length; index += 1) {
    const url = urls[index];
    if (signal?.aborted) throw abortError();
    // Only a partial file from the same mirror can be resumed, and the sidecar has to describe it: bytes from another mirror are another stream, and appending them is how a resume produces a broken archive.
    const sameMirror = previous?.url === url;
    const existing = sameMirror ? await partSize(part) : 0;
    const resumable = sameMirror && existing > 0;
    if (!sameMirror && existing > 0) await rm(part, { force: true });
    const totalBytes = await probeTotal(url);
    if (Number.isFinite(maxBytes) && totalBytes > maxBytes) {
      // Refused before the first byte is written: a mirror that answered with the wrong asset should get no chance to fill the disk first.
      const error = new Error(`${url} announces ${totalBytes} bytes, over the ${maxBytes} byte limit`);
      error.code = "component-download-too-large";
      throw error;
    }

    try {
      let written;
      try {
        written = await curlDownload({
          url,
          part,
          totalBytes,
          resumable,
          signal,
          maxBytes,
          onProgress: (progress) => onProgress?.({ ...progress, url }),
        });
      } catch (error) {
        if (signal?.aborted) throw abortError();
        if (!resumable) throw error;
        // Not resumable means the mirror answered a range request with the whole file, or the partial file is gone: this mirror starts over.
        await rm(part, { force: true });
        written = await curlDownload({
          url,
          part,
          totalBytes,
          resumable: false,
          signal,
          maxBytes,
          onProgress: (progress) => onProgress?.({ ...progress, url }),
        });
      }

      if (Number.isFinite(maxBytes) && written > maxBytes) {
        const error = new Error(`${url} served ${written} bytes, over the ${maxBytes} byte limit`);
        error.code = "component-download-too-large";
        throw error;
      }
      await writePartMeta(partMeta, { url, received: written, totalBytes });
      return { receivedBytes: written, totalBytes, url, switched };
    } catch (error) {
      lastError = error;
      switched = index < urls.length - 1;
      if (!switched) break;
    }
  }

  const error = new Error(`download failed: ${lastError?.message ?? "no mirror answered"}`);
  error.code = typeof lastError?.code === "string" ? lastError.code : "component-download-failed";
  error.cause = lastError;
  throw error;
}

/**
 * @returns {Error & { code: string }}
 */
export function abortError() {
  const error = new Error("download cancelled");
  error.code = "component-cancelled";
  return error;
}
