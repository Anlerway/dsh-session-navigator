/**
 * Cross-workspace move and copy. DSH picks a session's workspace from the cwd in its artifact header, so a move relocates the file and rewrites that cwd *and* swaps the registry accounting — only the second loses the session at next start, only the first leaves a file DSH cannot find.
 * A generating session is refused: its writer would corrupt the tail mid-move. A merely opened one is flushed, detached (the registry prefers a live session's frozen header, so the attach would reject the target), then moved.
 * A copy only reads the source, as a snapshot, dropping the frame the agent is still writing — the panel offers no way to close a session. Trash keeps refusing a running one.
 */

import { chmod, cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { getService } from "../capabilities.js";
import { exists, fileList } from "../fs.js";
import { dshHomeOf } from "./fsutil.js";
import { codedError } from "../store/sidecar.js";
import { isSessionRunning, releaseForMove, releaseWriters, repointSession } from "./live-session.js";
import { enqueue, holdersOf as workspacesHolding } from "./registry.js";
import {
  attachReleasingOwners,
  attachThroughIndex,
  attachOrExplain,
  canonicalWorkspacePath,
  ensureWorkspaceDir,
  registryOf,
  relocateReleasing,
  resolveTarget,
} from "./workspace-target.js";
import { FIXED_NODES } from "../constants.js";
import { patchAnnotation } from "../domain/annotations.js";
import { shortcutTargetsIn } from "../domain/shortcuts.js";
import { readAllHeaders, sessionsDir } from "../sources/heads.js";
import { workspaceDirectory } from "../sources/workspaces.js";
import { forgetMove, pendingMoves, recordMove } from "./move-journal.js";
import {
  encodeArtifact,
  encodeSegment,
  inheritedCutOf,
  isContiguousLog,
  projectKey,
  readArtifact,
  retargetDeliveryMarkers,
  tempPathFor,
} from "../sources/artifact.js";


/**
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
function inside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..");
}




/**
 * Bring the registry's header index up to date for one session: a non-live session is answered from that cache, so a stale entry makes the attach and the host's listings reject what was just moved.
 * @param {any} registry
 * @param {any} header
 */
async function reindex(registry, header) {
  // One entry point: the whole list, with every cwd resolved by the host. The per-session
  // `indexHeader` beside it wants an already-resolved cwd that a header holder cannot build
  // and throws without it — which turned every move into "move-rollback-failed".
  if (typeof registry.replaceHeaderIndex !== "function" || typeof registry.listStoredHeaders !== "function") return;
  const headers = await registry.listStoredHeaders();
  await registry.replaceHeaderIndex([...headers.filter((entry) => entry?.id !== header.id), header]);
}

/**
 * Refold the projection cache for a relocated artifact: the record is bound to its cwd, so a move makes it stop matching and the listing falls back to the folder name.
 * @param {any} ctx
 * @param {any} header
 * @param {any[]} events
 */
async function refoldProjection(ctx, header, events) {
  try {
    const cache = getService(ctx, "sessionProjectionCache");
    if (!cache || typeof cache.coldSnapshot !== "function") return;
    if (!Array.isArray(events) || !isContiguousLog(events)) return;
    const inherited = header?.isSeeded === true ? inheritedCutOf(events) : 0;
    if (inherited === null) return;
    await cache.coldSnapshot(header, inherited, events);
  } catch {
    /* a stale projection is cosmetic; the move already succeeded */
  }
}

/**
 * Write a new header over an existing artifact without touching its events: written beside the target and renamed over it, so a crash cannot leave a clipped log, and `version` is preserved (a v3 artifact must not claim v4).
 * @param {string} filePath
 * @param {any} header
 * @param {string} rest text after the header line, including the final newline
 * @param {boolean} compressed
 */
async function publishHeader(filePath, header, rest, compressed) {
  const bytes = encodeArtifact(header, rest, compressed);
  const temp = tempPathFor(filePath);
  await writeFile(temp, bytes);
  try {
    await replaceLog(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Rename the finished bytes over the log, outlasting a briefly unreplaceable target: Windows answers EPERM/EACCES for a scanner, an indexer or a second DSH process, all of which let go within a second — reporting `io-error: EPERM` there is what told users their move was broken.
 * @param {string} temp
 * @param {string} filePath
 */
async function replaceLog(temp, filePath) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, filePath);
      return;
    } catch (error) {
      const code = /** @type {any} */ (error)?.code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "EACCES";
      if (!busy) throw error;
      if (attempt >= BUSY_RETRY_DELAYS_MS.length) {
        throw codedError(
          "session-busy",
          `${filePath} 仍被占用（${code}）— DSH、杀毒或索引服务正持有这个日志；稍后重试这次操作`,
        );
      }
      if (attempt === 0) await chmod(filePath, 0o666).catch(() => {});
      await sleep(BUSY_RETRY_DELAYS_MS[attempt]);
    }
  }
}


/**
 * Run a compensating step, returning a description of the failure instead of throwing.
 * @param {string} label
 * @param {() => Promise<unknown>} run
 * @returns {Promise<string | null>}
 */
async function bestEffort(label, run) {
  try {
    await run();
    return null;
  } catch (error) {
    return `${label} failed (${messageOf(error)})`;
  }
}

/**
 * @param {any} error
 * @returns {string}
 */
function messageOf(error) {
  return String(error?.message ?? error);
}

/** Backoff for a rename that lost a race with a handle closing. */
const BUSY_RETRY_DELAYS_MS = [40, 80, 160, 320, 640, 1000];

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}


/**
 * Rename, giving a closing handle a moment to let go: "still open" includes a cancelled writer finishing its last append, and its retire outlives `dispose()`. Nothing else is worth retrying.
 * @param {string} from
 * @param {string} to
 */
async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = /** @type {any} */ (error)?.code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "EACCES";
      if (!busy) throw error;
      if (attempt >= BUSY_RETRY_DELAYS_MS.length) {
        throw codedError(
          "session-busy",
          `${from} 仍被占用（${code}）— 还有进程持有其中的文件；稍后重试或先关闭该会话`,
        );
      }
      await sleep(BUSY_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Move one session directory: one rename on the same volume, copy + delete across volumes.
 * @param {string} from
 * @param {string} to
 */
async function relocate(from, to) {
  try {
    await renameWithRetry(from, to);
    return;
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    // Only "different volume" is worth retrying as a copy; EPERM/EACCES mean the move is not
    // permitted at all, and a copy would half-succeed and leave the payload duplicated.
    if (code !== "EXDEV") throw error;
  }
  await cp(from, to, { recursive: true, force: false, errorOnExist: true });
  try {
    await assertCopied(from, to);
  } catch (error) {
    // The copy is incomplete, so the original is the only good copy: undo the partial
    // destination and keep it. Deleting `from` here would destroy the session.
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await rm(from, { recursive: true, force: true });
}

/**
 * Refuse to delete the source of a copy that did not fully arrive: being wrong costs a deleted session, checking two directory walks.
 * @param {string} from
 * @param {string} to
 */
async function assertCopied(from, to) {
  const [source, target] = await Promise.all([fileList(from), fileList(to)]);
  const missing = source.filter((name) => !target.includes(name));
  if (missing.length > 0) {
    throw codedError("move-incomplete", `${to} is missing ${missing.length} file(s) after copying`);
  }
}


/**
 * Shared preamble: locate the artifact, refuse what must not move.
 * @param {any} api
 * @param {string} sessionId
 * @param {string} action what the caller is about to do, for messages
 * @param {{ allowLive?: boolean }} [options] a copy only reads the source, so an open session is a snapshot, not a conflict
 * @returns {Promise<{ home: string, root: string, stored: any, artifact: any, live: boolean }>}
 */
async function prepare(api, sessionId, action, options = {}) {
  const home = dshHomeOf(api);
  const root = sessionsDir(home);
  const headers = await readAllHeaders(home);
  const stored = headers.get(sessionId);
  if (!stored?.logPath) {
    throw codedError("session-not-found", `${sessionId} has no session log on disk`);
  }
  const live = getService(api.ctx, "sessions")?.get?.(sessionId) ?? null;
  if (live && options.allowLive !== true) {
    // Only a *running* agent is a conflict: it holds the writer and would keep appending to the
    // path being taken away. A session merely open writes nothing.
    if (isSessionRunning(api.ctx, sessionId)) {
      throw codedError(
        "session-active",
        `${sessionId} 正在生成回复，无法移动；等这次运行结束（或先停止它）后再移动`,
      );
    }
    // Locks off, row kept (`releaseForMove` explains why); the log is then read as a snapshot,
    // skipping the half-written tail the way export does.
    await releaseForMove(api.ctx, sessionId);
  }

  const artifact = await readArtifact(stored.logPath, { tolerateTail: live !== null });
  return { home, root, stored, artifact, live: live !== null };
}

/**
 * Is this a delegation? Same rule as the listing: a child names its parent and declares `origin: "subagent"` or a depth; a fork names a parent but never follows.
 * @param {any} header
 * @returns {boolean}
 */
function isDelegation(header) {
  const parent = typeof header?.parentSession === "string" ? header.parentSession : "";
  if (!parent) return false;
  return header.origin === "subagent" || (!header.origin && (header.delegationDepth ?? 0) > 0);
}

/**
 * Every delegation below `id`, at any depth: DSH creates a child outside `workspace.sessionIds`, so its own header is the only record. Cycle-guarded, so a hand-edited header cannot hang a move.
 * @param {Map<string, any>} headers
 * @param {string} id
 * @returns {string[]}
 */
function descendantIdsOf(headers, id) {
  /** @type {Map<string, string[]>} */
  const children = new Map();
  for (const header of headers.values()) {
    if (!isDelegation(header)) continue;
    const list = children.get(header.parentSession) ?? [];
    list.push(header.id);
    children.set(header.parentSession, list);
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set([id]);
  const queue = [...(children.get(id) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return out;
}

/**
 * Move a session's delegations after it: each child lives in its own directory. One at a time, and a child that cannot move is reported instead of undoing the rest — a locked child log must not cost the parent its move.
 * @param {any} api
 * @param {string} sessionId
 * @param {any} target
 * @returns {Promise<{ moved: string[], failed: { sessionId: string, code: string, message: string }[] }>}
 */
async function followChildren(api, sessionId, target) {
  let headers = new Map();
  try {
    headers = await readAllHeaders(dshHomeOf(api));
  } catch {
    // No header listing means no way to name the children, and the parent has already moved.
    return { moved: [], failed: [] };
  }
  const ids = descendantIdsOf(headers, sessionId);
  /** @type {string[]} */
  const moved = [];
  /** @type {{ sessionId: string, code: string, message: string }[]} */
  const failed = [];
  for (const id of ids) {
    try {
      const result = await moveOneOnly(api, id, target);
      if (result?.moved !== false) moved.push(id);
    } catch (error) {
      failed.push({
        sessionId: id,
        code: String(/** @type {any} */ (error)?.code ?? "io-error"),
        message: messageOf(error),
      });
    }
  }
  return { moved, failed };
}

/**
 * Move one session to a target workspace, taking its delegations along.
 * @param {any} api
 * @param {string} sessionId
 * @param {any} target
 * @param {{ followChildren?: boolean }} [options] `false` for the recursion below, whose children the first call already walked
 * @returns {Promise<object>}
 */
async function moveOne(api, sessionId, target, options = {}) {
  const result = await moveOneOnly(api, sessionId, target);
  if (options.followChildren === false) return result;
  const children = await followChildren(api, sessionId, target);
  return { ...result, children };
}

/**
 * Move one session directory — and nothing else — to a target workspace.
 * @param {any} api
 * @param {string} sessionId
 * @param {any} target
 * @returns {Promise<object>}
 */
async function moveOneOnly(api, sessionId, target) {
  const registry = registryOf(api.ctx);
  const resolved = await resolveTarget(registry, target);
  // A workspace folder deleted from disk does not delete the workspace; put the directory
  // back so the payload has somewhere to land.
  await ensureWorkspaceDir(resolved.path);
  resolved.path = await canonicalWorkspacePath(resolved);
  const { root, stored, artifact } = await prepare(api, sessionId, "moved");

  const fromWorkspaces = workspacesHolding(registry, sessionId);
  // "Already there" is a claim about the registry *and* the payload: the registry alone would
  // report success while the log sits in another project directory.
  const alreadyHome = inside(join(root, projectKey(resolved.path)), stored.logPath);
  if (fromWorkspaces.length === 1 && fromWorkspaces[0] === resolved.id && alreadyHome) {
    return {
      sessionId,
      moved: false,
      fromWorkspaceIds: fromWorkspaces,
      toWorkspaceId: resolved.id,
      artifactFrom: stored.logPath,
      artifactTo: stored.logPath,
      message: "会话已属于目标工作区",
    };
  }

  const sourceDir = dirname(stored.logPath);
  const directoryName = sourceDir.split(/[\\/]/).pop();
  const targetDir = join(root, projectKey(resolved.path), directoryName);
  if (!inside(root, targetDir)) {
    throw codedError("bad-request", `refusing to move ${sessionId} outside the sessions root`);
  }
  if (targetDir === sourceDir) {
    throw codedError("target-exists", `${targetDir} already holds this session`);
  }
  await mkdir(dirname(targetDir), { recursive: true });
  if (await exists(targetDir)) {
    throw codedError("target-exists", `${targetDir} already exists`);
  }

  // From here the payload and the registry disagree. The journal entry is what a crash in
  // between is read against: destination present means "finish", source present "nothing happened".
  const header = { ...artifact.header, cwd: resolved.path };
  const targetLog = join(targetDir, artifact.fileName);
  if (api.paths?.dataDir) await recordMove(api.paths, {
    sessionId,
    from: sourceDir,
    to: targetDir,
    logName: artifact.fileName,
    workspaceId: resolved.id,
    header,
    startedAt: Date.now(),
  });

  // A client may have reopened the session since `prepare`; a *generating* agent is the corruption
  // case this transaction exists to prevent, a merely reopened one only holds a handle.
  if (isSessionRunning(api.ctx, sessionId)) {
    throw codedError("session-active", `${sessionId} 又被打开了并在生成回复，本次移动已取消`);
  }
  // Re-opening re-opens the writer, so close it again one line from the rename. The session stays
  // open on purpose: `attachSession` prefers a live session's deep-frozen header over the index,
  // and detaching to dodge that emits `session/disposed` and costs every client the row.
  await releaseWriters(api.ctx, sessionId);

  await relocateReleasing(api.ctx, sessionId, relocate, sourceDir, targetDir);

  const newline = artifact.text.indexOf("\n");
  const originalRest = artifact.text.slice(newline + 1);
  const environmentEvent = environmentChangeFor(artifact.events, resolved.environmentId);
  const rest = originalRest + (environmentEvent ? JSON.stringify(environmentEvent) + "\n" : "");
  try {
    await publishHeader(targetLog, header, rest, artifact.compressed);
  } catch (error) {
    // Directory moved but its header still names the old cwd: put it back, where the header holds.
    const problem = await bestEffort("move the directory back", () => relocate(targetDir, sourceDir));
    if (problem) throw codedError("move-rollback-failed", `${messageOf(error)}; rollback also failed: ${problem}`);
    // Back where it started, so nothing for the next start to repair; a failed rollback keeps its entry.
    if (api.paths?.dataDir) await forgetMove(api.paths, sessionId).catch(() => {});
    throw error;
  }

  repointSession(api.ctx, sessionId, header);

  try {
    await reindex(registry, header);
    await enqueue(registry, async () => {
      const targetEntity = registry.list().find((entity) => entity.id === resolved.id);
      if (!targetEntity) throw codedError("workspace-not-found", `workspace ${resolved.id} disappeared during the move`);
      // DSH 0.4 refuses an attach while an old workspace still accounts the session,
      // so release the old owners first and put them back if the attach fails.
      await attachReleasingOwners(registry, targetEntity, sessionId, () =>
        attachThroughIndex(api.ctx, targetEntity, sessionId, resolved.path, header));
    });
  } catch (error) {
    // Directory back first, then its header, so the restored log describes exactly the workspace
    // that still accounts for it. Each failure is reported: a silent half-rollback is how a
    // session ends up at a path no workspace claims.
    const problems = [
      await bestEffort("move the directory back", () => relocate(targetDir, sourceDir)),
      await bestEffort("restore the header", () =>
        publishHeader(stored.logPath, artifact.header, originalRest, artifact.compressed),
      ),
      await bestEffort("restore the header the host holds", () =>
        repointSession(api.ctx, sessionId, artifact.header),
      ),
      await bestEffort("restore the registry index", () => reindex(registry, stored)),
      // The attach/detach pair may have got as far as detaching this session from the workspaces
      // that held it; put those back.
      await bestEffort("restore the workspaces that held it", async () => {
        const live = registry.list();
        for (const id of fromWorkspaces) {
          const entity = live.find((each) => each.id === id);
          if (entity) await entity.attachSession(sessionId);
        }
      }),
    ].filter(Boolean);
    if (problems.length > 0) {
      throw codedError("move-rollback-failed", `${messageOf(error)}; rollback incomplete (${problems.join("; ")})`);
    }
    if (api.paths?.dataDir) await forgetMove(api.paths, sessionId).catch(() => {});
    throw error;
  }

  const events = environmentEvent ? [...artifact.events, environmentEvent] : artifact.events;
  await refoldProjection(api.ctx, header, events).catch(() => {
    /* the session moved; its title projection is cosmetic and rebuilt on read */
  });
  api.reader.invalidate();
  // The registry now describes the payload, so the journal entry has done its job; failing to
  // remove it costs one no-op repair at the next start.
  if (api.paths?.dataDir) await forgetMove(api.paths, sessionId).catch(() => {});
  return {
    sessionId,
    moved: true,
    fromWorkspaceIds: fromWorkspaces,
    toWorkspaceId: resolved.id,
    toWorkspaceTitle: resolved.title,
    artifactFrom: stored.logPath,
    artifactTo: targetLog,
  };
}

/**
 * Copy one session into a target workspace under a fresh id (header + directory), same events, target cwd — the file manager's "duplicate" to DSH's fork. `isSeeded`/`parentSession` stay verbatim, or the log would claim a lineage its events do not describe.
 * @param {any} api
 * @param {string} sessionId
 * @param {any} target
 * @returns {Promise<object>}
 */
async function copyOne(api, sessionId, target) {
  const registry = registryOf(api.ctx);
  const resolved = await resolveTarget(registry, target);
  const { root, stored, artifact } = await prepare(api, sessionId, "copied", { allowLive: true });

  await ensureWorkspaceDir(resolved.path);
  resolved.path = await canonicalWorkspacePath(resolved);

  const newId = `session-${randomId()}`;
  const header = { ...artifact.header, id: newId, cwd: resolved.path };
  const newline = artifact.text.indexOf("\n");
  // Two rows with the same title are indistinguishable, so the duplicate gets a name of its own,
  // written as DSH's own `session/title` event — the plugin never mirrors titles into a sidecar.
  const title = await copyTitleFor(api, sessionId);
  const appended = [];
  const environmentEvent = environmentChangeFor(artifact.events, resolved.environmentId);
  if (environmentEvent) appended.push(environmentEvent);
  const titleEvent = {
    type: "session/title",
    seq: nextSeqOf([...artifact.events, ...appended]),
    time: Date.now(),
    data: { title, messageSeqs: [], source: { kind: "user" } },
  };
  appended.push(titleEvent);
  // One exception to copying events verbatim: a delivery marker naming the source makes the copy
  // unreadable (DSH rejects a log whose current-generation marker points elsewhere). Inherited
  // markers stay as they are.
  const rest =
    retargetDeliveryMarkers(artifact.text.slice(newline + 1), newId, inheritedCutOf(artifact.events) ?? 0) +
    appended.map((event) => JSON.stringify(event) + "\n").join("");
  const events = [...artifact.events, ...appended];
  const targetDir = join(root, projectKey(resolved.path), encodeSegment(newId));
  if (!inside(root, targetDir)) throw codedError("bad-request", "refusing to write outside the sessions root");
  if (await exists(targetDir)) throw codedError("target-exists", `${targetDir} already exists`);

  await mkdir(targetDir, { recursive: true });
  const targetLog = join(targetDir, artifact.fileName);
  try {
    await publishHeader(targetLog, header, rest, artifact.compressed);
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  try {
    await reindex(registry, header);
    await enqueue(registry, async () => {
      const targetEntity = registry.list().find((entity) => entity.id === resolved.id);
      if (!targetEntity) throw codedError("workspace-not-found", `workspace ${resolved.id} disappeared during the copy`);
      await attachOrExplain(targetEntity, newId, resolved.path);
    });
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  await refoldProjection(api.ctx, header, events).catch(() => {
    /* the copy exists; its title projection is cosmetic and rebuilt on read */
  });
  await cloneAnnotations(api, sessionId, newId);
  api.reader.invalidate();
  return {
    sessionId: newId,
    sourceSessionId: sessionId,
    copied: true,
    title,
    toWorkspaceId: resolved.id,
    toWorkspaceTitle: resolved.title,
    artifactFrom: stored.logPath,
    artifactTo: targetLog,
  };
}

/**
 * The title a duplicate gets: the source's displayed name plus the localized copy suffix `SUFFIX` strips, numbered when taken — duplicates would otherwise share a title, timestamp and size. Numbering reads the snapshot's titles, so the first duplicate carries only the suffix.
 * @param {any} api
 * @param {string} sessionId
 * @returns {Promise<string>}
 */
async function copyTitleFor(api, sessionId) {
  const SUFFIX = /（副本(?: \d+)?）$/u;
  let base = null;
  /** @type {Set<string>} */
  const taken = new Set();
  try {
    const snapshot = await api.reader.snapshot({});
    for (const session of snapshot.sessions ?? []) {
      const name = typeof session.displayTitle === "string" ? session.displayTitle : "";
      if (!name) continue;
      if (session.id === sessionId) base = name;
      taken.add(name);
    }
  } catch {
    /* a missing snapshot only costs the numbering, never the copy */
  }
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

/**
 * The seq the next appended event must carry: one past the highest in the log.
 * @param {any[]} events
 * @returns {number}
 */
function nextSeqOf(events) {
  let max = -1;
  for (const event of events ?? []) {
    const seq = Number(event?.seq);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max + 1;
}

/**
 * The `environment/change` a relocated log needs to keep following a directory after DSH 0.4 moved directories
 * out of workspace records. A log that already recorded an environment is pinned to the old one by that last
 * event, so the target environment is appended; a log with no such event adopts its new workspace's default
 * environment at its next turn on its own and is left byte-identical. Appending also leaves every existing
 * event — inherited history and delivery markers included — untouched.
 *
 * @param {any[]} events
 * @param {string} environmentId
 * @returns {any | null}
 */
function environmentChangeFor(events, environmentId) {
  const target = typeof environmentId === "string" ? environmentId : "";
  if (!target || !Array.isArray(events)) return null;
  let current = "";
  for (const event of events) {
    if (event?.type === "environment/change") current = typeof event?.data?.id === "string" ? event.data.id : "";
  }
  if (!current || current === target) return null;
  return { type: "environment/change", seq: nextSeqOf(events), time: Date.now(), data: { id: target } };
}

/**
 * Give the duplicate the source's tags, note and favorite: losing that on a copy is data loss. A favorite is a shortcut, not a flag, so the star becomes a new shortcut on the *copy*. The to-do list is deliberately not copied — that would invent work nobody asked for.
 * @param {any} api
 * @param {string} sourceId
 * @param {string} targetId
 * @returns {Promise<void>}
 */
async function cloneAnnotations(api, sourceId, targetId) {
  try {
    const [document, tree] = await Promise.all([api.documents.annotations.read(), api.documents.tree.read()]);
    const source = document?.sessions?.[sourceId];
    if (source) {
      const patch = {
        tags: source.tags ?? [],
        note: source.note ?? "",
      };
      await api.documents.annotations.mutate((draft) => {
        patchAnnotation(draft, targetId, patch, Date.now());
      });
    }
    if (!shortcutTargetsIn(tree?.shortcuts, FIXED_NODES.favorites).has(sourceId)) return;
    await api.documents.tree.mutate((draft) => {
      const shortcuts = (draft.shortcuts ??= {});
      const id = `s-${randomId()}`;
      shortcuts[id] = {
        id,
        kind: "session",
        targetId,
        parent: FIXED_NODES.favorites,
        order: Object.keys(shortcuts).length,
        label: null,
        createdAt: Date.now(),
      };
    });
  } catch {
    /* the copy exists; its annotations are a convenience, not the payload */
  }
}

/** A random RFC 4122-shaped id body, so a copied session reads like DSH's own. @returns {string} */
function randomId() {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Move or copy a batch of sessions.
 *
 * Sessions are processed one at a time: their workspaces are independent, and
 * stopping at the first failure keeps the reported result truthful instead of
 * implying an all-or-nothing batch.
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
  /** @type {object[]} */
  const results = [];
  // A destination that does not resolve is a bad request, not a per-session
  // failure: refuse it before the first byte moves. Whether its folder can be
  // made, and which spelling the header must carry, is answered per session —
  // there the directory is created and the spelling is settled against the disk.
  await resolveTarget(registryOf(api.ctx), target);
  // One session that cannot move (a locked log, a target directory that already
  // exists) must not discard the ones that did: the caller sent them in one
  // click and needs to know which half landed. A failed entry reports its code
  // and message in place of the result.
  for (const id of ids) {
    try {
      const result = copy ? await copyOne(api, id, target) : await moveOne(api, id, target);
      results.push({ sessionId: id, ok: true, ...result });
    } catch (error) {
      results.push({
        sessionId: id,
        ok: false,
        code: String(/** @type {any} */ (error)?.code ?? "io-error"),
        message: String(/** @type {any} */ (error)?.message ?? error),
      });
    }
  }
  // A batch where nothing moved has no partial result to report: throw the
  // first failure so the caller sees an error instead of a 200 full of
  // `ok: false`. A mixed batch keeps its rows, because the caller needs to know
  // which half landed.
  const first = results.find((row) => !row.ok);
  if (first && results.every((row) => !row.ok)) {
    throw codedError(String(/** @type {any} */ (first).code ?? "io-error"), String(/** @type {any} */ (first).message ?? "move failed"));
  }
  return { results };
}

/**
 * Finish or forget every move that a crash interrupted.
 *
 * Called once at startup. The journal is written before the payload leaves its
 * directory, so an entry that survives a restart describes one of two states:
 *
 *   - the destination directory exists: the payload moved but the registry may
 *     not have heard about it. Index the header and move the membership, which
 *     is the second half of `moveOne` repeated idempotently.
 *   - the destination does not exist: the payload never left. Nothing to repair.
 *
 * A repair that throws is left in the journal rather than dropped: the next
 * start retries it, and the entry is the only record that the session is
 * between homes.
 *
 * @param {any} api
 * @returns {Promise<{ finished: string[], dropped: string[] }>}
 */
export async function reconcileMoves(api) {
  if (!api.paths?.dataDir) return { finished: [], dropped: [] };
  const moves = await pendingMoves(api.paths);
  /** @type {string[]} */
  const finished = [];
  /** @type {string[]} */
  const dropped = [];
  for (const move of moves) {
    const sessionId = String(move?.sessionId ?? "");
    if (!sessionId || typeof move?.to !== "string" || typeof move?.from !== "string") {
      if (sessionId) await forgetMove(api.paths, sessionId).catch(() => {});
      continue;
    }
    if (!(await exists(move.to))) {
      // The payload is still at the source (or nowhere, which no journal entry
      // can fix). Forget the entry; the session is discoverable as it was.
      if (api.paths?.dataDir) await forgetMove(api.paths, sessionId).catch(() => {});
      dropped.push(sessionId);
      continue;
    }
    const registry = registryOf(api.ctx);
    const header = move.header && typeof move.header === "object" ? move.header : null;
    if (header) await reindex(registry, header);
    const workspaceId = String(move.workspaceId ?? "");
    if (workspaceId) {
      await enqueue(registry, async () => {
        const targetEntity = registry.list().find((entity) => entity.id === workspaceId);
        if (!targetEntity) return;
        // The journal already moved the bytes, so a refused attach here is the
        // same mismatch a live move reports — and it must name it the same way.
        await attachReleasingOwners(registry, targetEntity, sessionId, () =>
          attachOrExplain(targetEntity, sessionId, workspaceDirectory(targetEntity, registry.environments)));
      });
    }
    if (api.paths?.dataDir) await forgetMove(api.paths, sessionId).catch(() => {});
    finished.push(sessionId);
  }
  return { finished, dropped };
}
