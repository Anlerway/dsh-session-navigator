/**
 * Session log readers. Project directory keys follow the persistence backend's encoder, replicated from
 * `@deepseek-ai/dsh-session-persistence-jsonl` because listings do not reveal the write path.
 * Reads decode whole zstd frames; only export opts into tolerating a trailing frame still being written.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { zstdDecompressSync } from "node:zlib";

import { codedError } from "../store/sidecar.js";
import { scanZstdFrames } from "../dsh/zstd.js";

/** The session format generation this build writes. */
export const SESSION_FORMAT_VERSION = 4;

/** The session log's file name inside its own directory. */
export const SESSION_LOG_FILE = `session.v${SESSION_FORMAT_VERSION}.jsonl.zstd`;

/**
 * Encode a project cwd into a readable directory key: separators and the drive colon collapse into one `-` and unsafe code
 * units use `~XXXX` escapes, with the result capped at 251 units so even a deep cwd fits one filesystem
 * component. Throws `bad-request` for an empty path.
 *
 * @param {string} cwd
 * @returns {string}
 */
export function projectKey(cwd) {
  const text = String(cwd ?? "");
  if (text.length === 0) throw codedError("bad-request", "cannot encode an empty project path");
  let readable = "";
  let separatorRun = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;
}

/**
 * Read a session artifact and return the logical JSONL text: whole frames are decoded and concatenated, and a truncated
 * trailing frame is refused rather than silently dropped (appending a truncated log to a whole one is exactly how a
 * conversation loses its last turn). Throws `session-corrupt`.
 *
 * @param {string} filePath
 * @param {{ tolerateTail?: boolean }} [options] `tolerateTail` drops the frame or line still being written instead of
 *   refusing the whole file; only a reader that may not rewrite the file (export) may ask for it, since a rewrite must
 *   keep every byte it cannot explain.
 * @returns {Promise<{ header: any, events: any[], text: string, fileName: string, compressed: boolean }>}
 */
export async function readArtifact(filePath, options = {}) {
  const tolerateTail = options.tolerateTail === true;
  const bytes = await readFile(filePath);
  const compressed = filePath.endsWith(".zstd");
  let text;
  if (!compressed) {
    text = bytes.toString("utf8");
  } else {
    const scan = scanZstdFrames(bytes);
    if (scan.frames.length === 0) {
      throw codedError("session-corrupt", `${filePath} holds no complete zstd frame`);
    }
    if (scan.tornStart !== null && !tolerateTail) {
      throw codedError(
        "session-corrupt",
        `${filePath} ends with a truncated zstd frame (${scan.tornReason ?? "unknown"}); refusing to rewrite it`,
      );
    }
    // Under tolerateTail a truncated frame is not read: it is the frame the agent is still appending, and the whole frames
    // before it are what the export wants.
    const parts = [];
    for (const frame of scan.frames) {
      parts.push(zstdDecompressSync(bytes.subarray(frame.start, frame.end)));
    }
    text = Buffer.concat(parts).toString("utf8");
  }

  if (!text.endsWith("\n")) {
    if (!tolerateTail) throw codedError("session-corrupt", `${filePath} does not end with a complete JSONL line`);
    // Drop the line still being written; the last complete line is the last one exported.
    const lastBreak = text.lastIndexOf("\n");
    text = lastBreak === -1 ? "" : text.slice(0, lastBreak + 1);
  }
  const newline = text.indexOf("\n");
  if (newline <= 0) throw codedError("session-corrupt", `${filePath} has no header line`);
  let header;
  try {
    header = JSON.parse(text.slice(0, newline));
  } catch {
    throw codedError("session-corrupt", `${filePath} header line is not valid JSON`);
  }
  const events = [];
  for (const line of text.slice(newline + 1).split("\n")) {
    if (line === "") continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      if (tolerateTail) break;
      throw codedError("session-corrupt", `${filePath} contains an event line that is not valid JSON`);
    }
  }
  return { header, events, text, fileName: basename(filePath), compressed };
}

/**
 * Seed the inheritance cut a new session was created with, derived from its own log: the last `session/end-seed` whose
 * `data.inherited === true`. DSH keeps the cut in persisted state rather than the header, so re-folding the projection
 * cache can only recover it from events; `null` means "not provable", and the caller must skip the re-fold rather than
 * guess — a wrong cut poisons the cache.
 *
 * @param {any[]} events
 * @returns {number | null}
 */
export function inheritedCutOf(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "session/end-seed" && event?.data?.inherited === true) {
      return Number.isFinite(event.seq) ? event.seq + 1 : index + 1;
    }
  }
  return null;
}

/**
 * Whether the event table is a contiguous logical log starting at seq 0. A compaction line or a gap means it cannot be
 * handed to a projection re-fold.
 *
 * @param {any[]} events
 * @returns {boolean}
 */
export function isContiguousLog(events) {
  return events.every((event, index) => event && typeof event === "object" && event.seq === index);
}
