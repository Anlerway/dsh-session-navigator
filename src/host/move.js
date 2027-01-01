/**
 * Cross-workspace move and copy through DSH 0.4 public contracts.
 * Membership is independent of cwd and logs: moves change Workspace accounting;
 * copies fork then transfer membership, without touching logs or registries.
 */

import { codedError } from "../store/sidecar.js";
import { FIXED_NODES } from "../constants.js";
import { patchAnnotation } from "../domain/annotations.js";
import { shortcutTargetsIn } from "../domain/shortcuts.js";
import { forkSession, renameSession } from "./actions.js";
import { holdersOf } from "./registry.js";
import { attachReleasingOwners, registryOf, resolveTarget } from "./workspace-target.js";

/** @param {any} api */
function refresh(api) {
  try { api.reader.invalidate(); } catch { /* no cached listing to drop */ }
}

/** Transfer an existing session's membership to another Workspace. */
async function moveOne(api, registry, targetEntity, target, sessionId) {
  const from = holdersOf(registry, sessionId);
  await attachReleasingOwners(registry, targetEntity, sessionId);
  refresh(api);
  return {
    sessionId,
    moved: true,
    fromWorkspaceIds: from,
    toWorkspaceId: target.id,
    toWorkspaceTitle: target.title,
  };
}

/** Duplicate through SessionController.fork, then give the child the target membership. */
async function copyOne(api, registry, targetEntity, target, sessionId) {
  const from = holdersOf(registry, sessionId);
  const title = await copyTitleFor(api, sessionId);
  const forked = await forkSession(api, sessionId);
  const newId = forked.sessionId;
  if (newId === sessionId) throw codedError("fork-failed", "the host returned the source session id for a fork");
  try {
    // Renaming is a presentation detail; the public fork already made the copy.
    await renameSession(api, newId, title).catch(() => {});
    await attachReleasingOwners(registry, targetEntity, newId);
  } catch (error) {
    // The host has no public delete-by-id; put the child back with its source if possible.
    const source = registry.list().find((entity) => from.includes(entity.id));
    if (source) await attachReleasingOwners(registry, source, newId).catch(() => {});
    throw error;
  }
  await cloneAnnotations(api, sessionId, newId);
  refresh(api);
  return {
    sessionId: newId,
    parentSessionId: sessionId,
    copied: true,
    fromWorkspaceIds: from,
    toWorkspaceId: target.id,
    toWorkspaceTitle: target.title,
  };
}

/**
 * Move or copy a batch of sessions, one at a time, reporting each outcome.
 * A mixed batch returns successful and failed rows; when every row fails the
 * first error is thrown.
 *
 * @param {any} api
 * @param {{ ids?: string[], target?: any, copy?: boolean }} body
 * @returns {Promise<{ results: object[] }>}
 */
export async function moveSessions(api, body) {
  const ids = Array.isArray(body?.ids) ? body.ids.map(String).filter(Boolean) : [];
  if (ids.length === 0) throw codedError("bad-request", "ids must be a non-empty array");
  const copy = body?.copy === true;
  const target = body?.target ?? { workspaceId: body?.targetWorkspaceId };
  const registry = registryOf(api.ctx);
  const resolved = await resolveTarget(registry, target);
  const results = [];
  for (const id of ids) {
    try {
      const result = copy
        ? await copyOne(api, registry, resolved.entity, resolved, id)
        : await moveOne(api, registry, resolved.entity, resolved, id);
      results.push({ sessionId: id, ok: true, ...result });
    } catch (error) {
      results.push({ sessionId: id, ok: false, code: String(error?.code ?? "io-error"), message: String(error?.message ?? error) });
    }
  }
  const first = results.find((row) => !row.ok);
  if (first && results.every((row) => !row.ok)) throw codedError(String(first.code ?? "io-error"), String(first.message ?? "move failed"));
  return { results };
}

/** The source display name plus a numbered localized copy suffix. */
async function copyTitleFor(api, sessionId) {
  const SUFFIX = /（副本(?: \d+)?）$/u;
  let base = null;
  const taken = new Set();
  try {
    const snapshot = await api.reader.snapshot({});
    for (const session of snapshot.sessions ?? []) {
      const name = typeof session.displayTitle === "string" ? session.displayTitle : "";
      if (!name) continue;
      if (session.id === sessionId) base = name;
      taken.add(name);
    }
  } catch { /* numbering is cosmetic */ }
  const stem = (base ?? "").replace(SUFFIX, "");
  if (!stem) return "副本";
  let candidate = stem + "（副本）";
  if (!taken.has(candidate)) return candidate;
  for (let index = 2; index < 1000; index += 1) {
    candidate = stem + "（副本 " + index + "）";
    if (!taken.has(candidate)) return candidate;
  }
  return stem + "（副本 " + Date.now() + "）";
}

/** Copy the source's plugin-owned tags, note and favorites shortcut to the child. */
async function cloneAnnotations(api, sourceId, targetId) {
  try {
    const [document, tree] = await Promise.all([api.documents.annotations.read(), api.documents.tree.read()]);
    const source = document?.sessions?.[sourceId];
    if (source) {
      const patch = { tags: source.tags ?? [], note: source.note ?? "" };
      await api.documents.annotations.mutate((draft) => { patchAnnotation(draft, targetId, patch, Date.now()); });
    }
    if (!shortcutTargetsIn(tree?.shortcuts, FIXED_NODES.favorites).has(sourceId)) return;
    await api.documents.tree.mutate((draft) => {
      const shortcuts = (draft.shortcuts ??= {});
      const id = `s-${randomId()}`;
      shortcuts[id] = { id, kind: "session", targetId, parent: FIXED_NODES.favorites, order: Object.keys(shortcuts).length, label: null, createdAt: Date.now() };
    });
  } catch { /* annotations are not part of the copied session payload */ }
}

/** @returns {string} */
function randomId() {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
