// routes group sessions (13 routes)
import { exportFileName, toJsonl, toMarkdown } from "../domain/export.js";
import { archiveSession, forkSession, pinSession, renameWorkspace, revealPath, revealSessionDir, revealSessionFile, sessionLogPath, unarchiveSession, unpinSession, workspaceDirPath } from "../host/actions.js";
import { log } from "../plugin-runtime.js";
import { assertStandalone, badRequest, knownDirectory } from "../routes/shared.js";
import { readArtifact } from "../sources/artifact.js";
import { codedError } from "../store/sidecar.js";
import { requireText } from "../validate.js";

export const sessionsRoutes = {

  /** Open a verified path in the file manager (the session cwd). Failure code bad-request. */
  "POST /reveal-path": async (api, req) => {
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    if (!path) throw badRequest("path is required");
    // The client sends the cwd it is displaying, and the paths worth opening are exactly the ones the plugin already listed; anything else would make this route [open any path] for every page, and handing `\\host\share` to Explorer leaks credentials.
    if (!(await knownDirectory(api, path))) {
      throw badRequest("path is not a directory this plugin knows about");
    }
    return revealPath(api, path);
  },

  /** Open a workspace directory in the system file manager. Failure codes workspace/not-found, bad-request. */
  "POST /workspaces/:id/reveal": async (api, req) => {
    const workspaceId = String(req.params.id ?? "");
    const snapshot = await api.reader.snapshot({});
    const workspace = snapshot.registry?.workspaces?.get(workspaceId) ?? null;
    if (!workspace) throw codedError("workspace/not-found", `unknown workspace ${workspaceId}`);
    if (!workspace.path) throw codedError("bad-request", "这个工作区没有记录路径");
    return revealPath(api, workspace.path);
  },

  /** Jump to the file: select the log file of the session in the file manager. The client sends an id, not a path, and the host resolves it against the snapshot (live) or the bin index (archived), so only logs the plugin has listed can be opened; that is also why this is separate from `POST /reveal-path`, whose whitelist takes directories only. Failure code bad-request. */
  "POST /sessions/:id/reveal-file": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    if (!sessionId) throw badRequest("id is required");
    return revealSessionFile(api, sessionId);
  },

  /** Copy the file path: hand the path to the client. Read-only, it never touches the OS. The host resolves it for the same reason as the reveal route: only it knows where the log of an archived session went, and the client must not assemble a path that was never listed. Failure code bad-request. */
  "POST /workspaces/:id/path": async (api, req) => {
    const workspaceId = String(req.params.id ?? "");
    if (!workspaceId) throw badRequest("id is required");
    return workspaceDirPath(api, workspaceId);
  },

  "POST /sessions/:id/log-path": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    if (!sessionId) throw badRequest("id is required");
    return sessionLogPath(api, sessionId);
  },

  /** Show in the file manager: open the directory the session belongs to. Same shape as the log route, the client sends an id and the host decides which directory that is (the session cwd, or the log folder when no cwd was ever recorded), so the caller cannot turn it into [open whatever I say]. */
  "POST /sessions/:id/reveal-dir": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    if (!sessionId) throw badRequest("id is required");
    return revealSessionDir(api, sessionId);
  },

  /** Rename a workspace; duplicates are refused by DSH itself. Failure code bad-request. */
  "POST /workspaces/:id/rename": async (api, req) => {
    const workspaceId = String(req.params.id ?? "");
    // The workspace row and the folder row share one rename dialog in the panel, so both field names are accepted.
    const title = requireText(req.body?.title ?? req.body?.name, "title");
    return renameWorkspace(api, workspaceId, title);
  },

  /** Archive a session: it stays in place, keeps its log and only dims in the list (hard rule 3). With a task running it is refused unless `stopActivity` is sent. Failure code subagent-unsupported. */
  "POST /sessions/:id/archive": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    // Archiving is the user's own decision about their own session; a child inherits the archived state of its ancestor (domain/sessions.js), so archiving the child directly would be a second source of truth.
    await assertStandalone(api, sessionId);
    return archiveSession(api, sessionId, { stopActivity: req.body?.stopActivity === true });
  },

  /** Unarchive; idempotent like DSH. */
  "POST /sessions/:id/unarchive": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    await assertStandalone(api, sessionId);
    return unarchiveSession(api, sessionId);
  },

  /** Pin; DSH refuses to pin an archived session. */
  "POST /sessions/:id/pin": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    await assertStandalone(api, sessionId);
    return pinSession(api, sessionId);
  },

  /** Unpin; idempotent like DSH. */
  "POST /sessions/:id/unpin": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    await assertStandalone(api, sessionId);
    return unpinSession(api, sessionId);
  },

  /** Fork a session into a child that continues from `atSeq`; omitting it takes the last complete turn (the same default as the official fork). */
  "POST /sessions/:id/fork": async (api, req) => {
    const sessionId = String(req.params.id ?? "");
    // Forking a delegation would copy a run into a separate session and leave the record of the parent with two branches DSH cannot tell apart.
    await assertStandalone(api, sessionId);
    const atSeq = Number(req.body?.atSeq);
    return forkSession(api, sessionId, Number.isSafeInteger(atSeq) ? atSeq : undefined);
  },

  /** Export the conversation of a session: `?format=md|jsonl`, optional `&download=1`. The response is the file itself with a `Content-Disposition`, not a JSON envelope, because the panel hands it straight to the browser. An archived session is refused: its payload is gone from the DSH tree and only its description is left in the bin. Failure codes bad-request, session/not-found. */
  "GET /export": async (api, req, res, query) => {
    const sessionId = String(query?.get("sessionId") ?? "");
    if (!sessionId) throw badRequest("sessionId is required");
    const wanted = query?.get("format");
    // An unknown format is a client bug, not a request for markdown: falling back would make a broken link look like a successful export.
    const format = wanted === null || wanted === "" || wanted === "md" ? "md" : wanted === "jsonl" ? "jsonl" : null;
    if (!format) throw badRequest(`unknown export format: ${wanted}`);
    const snapshot = await api.reader.snapshot({});
    const session = snapshot.sessions.find((entry) => entry.id === sessionId) ?? null;
    if (!session) throw codedError("session/not-found", `unknown session ${sessionId}`);

    if (!session.logPath) throw codedError("session-not-found", `${sessionId} has no readable log`);
    const artifact = await readArtifact(session.logPath, { tolerateTail: true });
    const body = format === "jsonl" ? toJsonl(artifact) : toMarkdown(artifact, { title: session.displayTitle, includeTools: true });
    const fileName = exportFileName(artifact.header, session.displayTitle ?? session.id, format);
    res.statusCode = 200;
    res.setHeader("Content-Type", format === "jsonl" ? "application/jsonl; charset=utf-8" : "text/markdown; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (query?.get("download") === "1") {
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    }
    res.end(body);
    return undefined;
  },
};
