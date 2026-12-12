/**
 * Intent journal for a cross-workspace move: the payload and the registry cannot
 * be written in one step, and a crash between them strands the session in neither
 * workspace. Reconciled at startup (`reconcileMoves`), written temp + rename.
 */

import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** File name inside the plugin data directory. */
const MOVE_JOURNAL_FILE = "move-journal.v1.json";

/**
 * @param {{ dataDir: string }} paths
 * @returns {string}
 */
export function journalPath(paths) {
  return join(paths.dataDir, MOVE_JOURNAL_FILE);
}

/**
 * @param {{ dataDir: string }} paths
 * @returns {Promise<any[]>}
 */
async function readJournal(paths) {
  try {
    const text = await readFile(journalPath(paths), "utf8");
    const parsed = JSON.parse(text);
    return Array.isArray(parsed?.moves) ? parsed.moves.filter((move) => move && typeof move === "object") : [];
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "ENOENT") return [];
    // An unreadable journal is not fatal: the move is either finished or never
    // started, and the filesystem shows which. Losing the entry costs the repair.
    return [];
  }
}

/**
 * @param {{ dataDir: string }} paths
 * @param {any[]} moves
 */
async function writeJournal(paths, moves) {
  const target = journalPath(paths);
  if (moves.length === 0) {
    await rm(target, { force: true }).catch(() => {});
    return;
  }
  const temp = target + ".tmp";
  await writeFile(temp, JSON.stringify({ version: 1, moves }, null, 2), "utf8");
  await rename(temp, target);
}

/**
 * Remember that a move is about to start; written before the payload leaves, so
 * every crash point after it is repairable.
 *
 * @param {{ dataDir: string }} paths
 * @param {any} entry
 */
export async function recordMove(paths, entry) {
  const moves = (await readJournal(paths)).filter((move) => move.sessionId !== entry.sessionId);
  moves.push(entry);
  await writeJournal(paths, moves);
}

/**
 * Forget a move that has finished (or whose rollback put everything back).
 *
 * @param {{ dataDir: string }} paths
 * @param {string} sessionId
 */
export async function forgetMove(paths, sessionId) {
  const moves = (await readJournal(paths)).filter((move) => move.sessionId !== sessionId);
  await writeJournal(paths, moves);
}

/**
 * Every move that was started and not finished.
 *
 * @param {{ dataDir: string }} paths
 * @returns {Promise<any[]>}
 */
export async function pendingMoves(paths) {
  return readJournal(paths);
}
