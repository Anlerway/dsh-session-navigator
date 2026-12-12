/**
 * Session log path: `<dshHome>/sessions/<projectKey(cwd)>/<encodeSegment(id)>/session.v<gen>.jsonl.zstd`; both segments
 * come from the persistence backend's encoders, replicated from `@deepseek-ai/dsh-session-persistence-jsonl` since no walk
 * reveals a write path. Editing the JSON header frame means decode, swap, re-encode — event bytes stay as they were.
 */

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

import { codedError } from "../store/sidecar.js";
import { scanZstdFrames } from "../dsh/zstd.js";

/** The session format generation this build writes. */
export const SESSION_FORMAT_VERSION = 4;

/** The session log's file name inside its own directory. */
export const SESSION_LOG_FILE = `session.v${SESSION_FORMAT_VERSION}.jsonl.zstd`;

/**
 * Encode a path segment the way the DSH persistence backend does: `A-Za-z0-9._-` (not `~`) verbatim, everything else as
 * `~XXXX` (four upper-case hex digits per UTF-16 code unit); `.` and `..` are escaped too, so a session id cannot traverse.
 * Throws `bad-request` for an empty segment.
 *
 * @param {string} raw
 * @returns {string}
 */
export function encodeSegment(raw) {
  const text = String(raw ?? "");
  if (text.length === 0) throw codedError("bad-request", "cannot encode an empty path segment");
  if (text === ".") return "~002E";
  if (text === "..") return "~002E~002E";
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

/**
 * Encode a project cwd into a readable directory key: separators and the drive colon collapse into one `-` and unsafe code
 * units use {@link encodeSegment}'s escapes, with the result capped at 251 units so even a deep cwd fits one filesystem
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
 * Physical layout of header and event body written back to an artifact: the header gets a frame of its own (an L2 reader
 * decodes one frame), the events another; a plain-text artifact stays plain text.
 *
 * @param {any} header
 * @param {string} rest text after the header line, including the final newline
 * @param {boolean} compressed
 * @returns {Buffer}
 */
export function encodeArtifact(header, rest, compressed) {
  const headerLine = `${JSON.stringify(header)}\n`;
  if (!compressed) return Buffer.from(headerLine + rest, "utf8");
  const headerFrame = zstdCompressSync(Buffer.from(headerLine, "utf8"));
  if (rest === "") return headerFrame;
  return Buffer.concat([headerFrame, zstdCompressSync(Buffer.from(rest, "utf8"))]);
}

/**
 * A temporary path beside the final target: same directory, so publishing is one rename and never crosses a volume.
 *
 * @param {string} finalPath
 * @returns {string}
 */
export function tempPathFor(finalPath) {
  return `${finalPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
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

/** The event DSH writes when a model delivery is accepted; `data.sessionId` names the owner and a v4 reader verifies
  * it, so a current-generation marker pointing at another session means the log is corrupt. */
const DELIVERY_MARKER = "session-log-deepseek/delivery-accepted";

/**
 * Point this generation's delivery markers at `sessionId`. A copy reuses the source's events byte for byte, so the markers
 * all point at the source and DSH refuses it; the new id is therefore the only thing a copy must rewrite, and only in its
 * own generation — everything below `cut` is inherited from the parent and has to keep pointing at it, which is exactly
 * the shape DSH exempts. Anything unrecognized (a ragged line, another event, a marker already pointing at the target) is
 * passed through unchanged.
 *
 * @param {string} rest the text after the header line, including its final newline
 * @param {string} sessionId the id the copy is written under
 * @param {number} [cut] the first seq of the current generation
 * @returns {string}
 */
export function retargetDeliveryMarkers(rest, sessionId, cut = 0) {
  const floor = Number.isFinite(cut) ? cut : 0;
  if (typeof rest !== "string" || !rest.includes(DELIVERY_MARKER)) return rest;
  const lines = rest.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.includes(DELIVERY_MARKER)) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type !== DELIVERY_MARKER) continue;
    const data = event.data;
    if (!data || typeof data.sessionId !== "string" || data.sessionId === sessionId) continue;
    if (Number.isFinite(event.seq) && event.seq < floor) continue;
    lines[index] = JSON.stringify({ ...event, data: { ...data, sessionId } });
  }
  return lines.join("\n");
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
