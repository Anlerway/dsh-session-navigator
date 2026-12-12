/**
 * Release notes: one markdown file per language in `docs/changelog/`, shipped in the
 * package, read per open and memoised by size + mtime. A language without its
 * own file falls back to English, then Chinese.
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NOTES_MAX_BYTES, parseNotes } from "../domain/notes.js";
import { normalizeLang } from "../lang.js";
import { codedError } from "../store/sidecar.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The shipped notes directory: one markdown file per language code. */
export const NOTES_DIR = join(PACKAGE_ROOT, "docs", "changelog");

/** The language used when a requested one has no file yet. */
const NOTES_FALLBACK = ["en", "zh"];

/**
 * The files tried for one language, best first. A code this plugin cannot draw
 * (`tlh`, `xx-YY`) names no dictionary, so the fallbacks answer.
 *
 * @param {unknown} language
 * @returns {string[]} absolute paths, in the order they win
 */
export function noteFiles(language) {
  const first = normalizeLang(language);
  const codes = first ? [first, ...NOTES_FALLBACK.filter((code) => code !== first)] : NOTES_FALLBACK;
  return codes.map((code) => join(NOTES_DIR, `${code}.md`));
}

/**
 * Which file the notes should come from: the `lang` the page is drawing in,
 * else the saved UI language; "" lets `readNotes` fall back.
 *
 * @param {unknown} requested the `lang` query value
 * @param {any} [settings] the settings document, when one was read
 * @returns {string} one of `LANGS`, or "" when nothing names a file
 */
export function notesLanguage(requested, settings) {
  return normalizeLang(requested) || normalizeLang(settings?.ui?.lang) || "";
}

/** @type {{ key: string, notes: null | { title: string, blocks: any[], bytes: number, updatedAt: number } }} */
let memo = { key: "", notes: null };

/**
 * The release notes, parsed into blocks.
 *
 * @param {{ files?: string[], language?: string }} [options] `files` points
 *   tests at fixtures; the route passes a language instead.
 * @returns {Promise<{ title: string, blocks: any[], bytes: number, updatedAt: number }>}
 */
export async function readNotes({ files, language } = {}) {
  const candidates = Array.isArray(files) && files.length ? files : noteFiles(language);
  for (const file of candidates) {
    let info = null;
    try {
      info = await stat(file);
    } catch {
      continue; // absent is the normal case for the fallbacks
    }
    if (!info.isFile() || info.size === 0) continue;
    if (info.size > NOTES_MAX_BYTES) {
      throw codedError("too-large", `更新说明 超过 ${NOTES_MAX_BYTES} 字节：${file}`);
    }
    const key = `${file}:${info.size}:${info.mtimeMs}`;
    if (memo.key === key) return memo.notes;
    const text = await readFile(file, "utf8");
    const parsed = parseNotes(text);
    const notes = { ...parsed, bytes: Buffer.byteLength(text, "utf8"), updatedAt: Math.round(info.mtimeMs) };
    memo = { key, notes };
    return notes;
  }
  throw codedError("not-found", `找不到更新说明文件（${candidates[0] ?? NOTES_DIR}）`);
}
