/**
 * Seen-marker for update notes: one JSON line in the data directory, not
 * localStorage — DSH picks a new port each start, so origin-scoped storage
 * cannot see it and the dialog reopens. Machine-wide: a lost write is cheap.
 */

import { readFile, rename, writeFile } from "node:fs/promises";

/** Wide enough for any semver, narrow enough that a bad file stays a bad file. */
const MAX_VERSION = 64;

/**
 * Version that already received the update notes; any read failure counts as
 * "not yet shown" so it can never block startup.
 *
 * @param {string} file absolute path
 * @returns {Promise<string>} `""` when nothing is recorded
 */
export async function readNotesSeen(file) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    const version = typeof parsed?.version === "string" ? parsed.version.trim() : "";
    return version.slice(0, MAX_VERSION);
  } catch {
    return "";
  }
}

/**
 * Record one delivered version: write a temp file, then rename, so a crash
 * leaves the old record rather than half a file. An empty version is a no-op —
 * storing `""` would make the next start announce a version never shown.
 *
 * @param {string} file absolute path
 * @param {unknown} version
 * @returns {Promise<string>}
 */
export async function writeNotesSeen(file, version) {
  const value = typeof version === "string" ? version.trim().slice(0, MAX_VERSION) : "";
  if (value === "") return "";
  const staging = `${file}.tmp`;
  await writeFile(staging, `${JSON.stringify({ version: value, at: new Date().toISOString() })}\n`, "utf8");
  await rename(staging, file);
  return value;
}
