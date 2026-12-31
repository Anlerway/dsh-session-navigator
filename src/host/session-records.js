/**
 * The records this plugin keeps about a session: annotations, summaries, tree
 * placements and shortcuts. Permanent delete knows which ids
 * are gone, Clear cache treats every other key as an orphan; both go through `prune`.
 */

import { dropShortcutsTo } from "../domain/shortcuts.js";

/**
 * @param {any} ids
 * @returns {Set<string>} the ids usable as document keys
 */
function idSet(ids) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id === "string" && id !== "") out.add(id);
  }
  return out;
}

/** Delete every record whose session id `shouldDrop` accepts; a document is written only when it holds something to drop, since every write wakes the revision watcher.
 * @param {any} api
 * @param {(id: string) => boolean} shouldDrop
 * @returns {Promise<{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }>}
 */
async function prune(api, shouldDrop) {
  /** @type {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} */
  const removed = { annotations: [], summaries: [], placements: [], shortcuts: [] };

  const annotations = await api.documents.annotations.read();
  const staleAnnotations = Object.keys(annotations?.sessions ?? {}).filter((id) => shouldDrop(id));
  if (staleAnnotations.length > 0) {
    await api.documents.annotations.mutate((draft) => {
      for (const id of staleAnnotations) delete draft.sessions[id];
    });
    removed.annotations = staleAnnotations;
  }

  const summaries = await api.documents.summaries.read();
  const staleSummaries = Object.keys(summaries?.sessions ?? {}).filter((id) => shouldDrop(id));
  if (staleSummaries.length > 0) {
    await api.documents.summaries.mutate((draft) => {
      for (const id of staleSummaries) delete draft.sessions[id];
    });
    removed.summaries = staleSummaries;
  }

  const tree = await api.documents.tree.read();
  const stalePlacements = Object.keys(tree?.sessionPlacement ?? {}).filter((id) => shouldDrop(id));
  const staleShortcuts = Object.entries(tree?.shortcuts ?? {})
    .filter(([, entry]) => entry?.kind === "session" && typeof entry.targetId === "string" && shouldDrop(entry.targetId))
    .map(([id]) => id);
  if (stalePlacements.length > 0 || staleShortcuts.length > 0) {
    await api.documents.tree.mutate((draft) => {
      for (const id of stalePlacements) delete draft.sessionPlacement[id];
      // `dropShortcutsTo` is the one place that knows a shortcut's shape; the
      // ids were collected above so the draft is written only once.
      for (const id of new Set(staleShortcuts.map((shortcutId) => tree.shortcuts[shortcutId]?.targetId))) {
        if (typeof id === "string") dropShortcutsTo(draft, "session", id);
      }
    });
    removed.placements = stalePlacements;
    removed.shortcuts = staleShortcuts;
  }

  return removed;
}

/**
 * Forget everything this plugin stored about these sessions, called the moment
 * their payload is deleted permanently. Failures are not swallowed: purge reports
 * them per id, so the bin is never declared empty while a record remains.
 *
 * @param {any} api
 * @param {string[]} ids
 * @returns {Promise<{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }>}
 */
export async function forgetSessionRecords(api, ids) {
  const wanted = idSet(ids);
  if (wanted.size === 0) return { annotations: [], summaries: [], placements: [], shortcuts: [] };
  const removed = await prune(api, (id) => wanted.has(id));
  return removed;
}

/**
 * Forget every record whose session no longer exists. `known` is the answer to
 * "which sessions exist right now": live ones and the bin, whose annotations keep
 * its rows readable.
 *
 * @param {any} api
 * @param {Iterable<string>} known
 * @returns {Promise<{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }>}
 */
export async function sweepOrphanSessionRecords(api, known) {
  const keep = known instanceof Set ? known : new Set(known);
  return prune(api, (id) => !keep.has(id));
}

/**
 * How many records a `prune` result found, for a report line.
 *
 * @param {{ annotations: string[], summaries: string[], placements: string[], shortcuts: string[] }} removed
 * @returns {number}
 */
export function recordCount(removed) {
  return (
    removed.annotations.length +
    removed.summaries.length +
    removed.placements.length +
    removed.shortcuts.length
  );
}
