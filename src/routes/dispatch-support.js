// Guards for dispatch: silent write prefixes, the write broadcast, the same-origin check, error code normalisation.
import { codedError } from "../store/sidecar.js";

/** Writes that no other document needs to hear about: the bus itself (a command refresh echoes back), the downloader, indexer and summarizer (all polled while running), migrations (the page reloads anyway) and the routes that only report state. */
const QUIET_WRITE_PREFIXES = [
  "/bridge/",
  "/component/",
  "/detached/",
  "/datadir/",
  "/search/",
  "/summarize",
  "/cache/",
  "/theme",
  "/update",
  "/about/",
  "/release-notes",
];

/** Tell another document that a write landed: the sender reloads itself, but the other one (a detached window in its own process, or the panel behind the window) cannot see a fetch it did not make, and BroadcastChannel does not cross processes - an event on the host bus is the only thing both can hear. Sent after the response, never for reads.
 * @param {object} api
 * @param {string} path the matched route, not the raw URL
 * @param {string} method
 * @returns {boolean} whether anything was published */
export function announceWrite(api, path, method) {
  if (method === "GET" || method === "HEAD") return false;
  if (QUIET_WRITE_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  try {
    api.bridge.publish("changed", { path, method });
  } catch {
    return false;
  }
  return true;
}

/** Refuse the browser-mandated form of a request another site can issue: the routes share the DSH port and carry no token, so a page on any origin can POST and empty the bin (it cannot read the response, but the write still happens). Two facts the browser enforces close the hole: `Sec-Fetch-Site` is set by the browser and scripts cannot forge it, so cross-site means foreign; `application/json` is not a CORS-simple type, so a cross-site form or a fetch from a script needs a preflight DSH never answers. Raw uploads are the exception - the body is the file, image/* and video/* are not simple types either, and the three kinds a form can send without a preflight are refused; a missing Content-Type is a local tool (curl) and is allowed.
 * @param {import("node:http").IncomingMessage} req
 * @param {boolean} [rawBody] true when the body is a file, not a JSON document */
export function assertSameOrigin(req, rawBody = false) {
  const site = String(req.headers["sec-fetch-site"] ?? "");
  if (site === "cross-site") {
    throw codedError("cross-site", "cross-site writes are refused");
  }
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (rawBody) {
    const formType =
      type.startsWith("text/plain") ||
      type.startsWith("application/x-www-form-urlencoded") ||
      type.startsWith("multipart/form-data");
    if (!formType) return;
    throw codedError("unsupported-media-type", "raw uploads must not be sent as form data");
  }
  if (!type.startsWith("application/json")) {
    throw codedError("unsupported-media-type", "writes must be sent as application/json");
  }
}

/** Which code a thrown value should be reported under. Native DSH errors carry a namespaced `RemoteError.code` (such as `workspace/name-conflict`) and are passed through, so the client can branch on the host vocabulary.
 * @param {any} err
 * @returns {string} */
export function errorCodeOf(err) {
  const code = typeof err?.code === "string" ? err.code : "";
  // An error the engine itself raised (an identifier nobody imported, a call on `undefined`) is our bug: answering 400
  // would tell the client its request was malformed and hide the fault behind a message nobody reads.
  if (code === "") return ENGINE_FAULTS.has(err?.name) ? "internal-error" : "bad-request";
  // A Node errno string is not plugin vocabulary: reporting it as is would call a permissions problem a malformed request, so it is mapped to a code the client knows.
  if (FS_ERROR_CODES.has(code)) return code === "ENOSPC" ? "disk-full" : "io-error";
  return code;
}

/** Fault names only a broken build produces, never a caller. */
const ENGINE_FAULTS = new Set(["ReferenceError", "SyntaxError", "TypeError"]);

/** Errnos that mean the file system said no rather than the request was wrong. */
const FS_ERROR_CODES = new Set([
  "EACCES",
  "EBUSY",
  "EEXIST",
  "EIO",
  "EISDIR",
  "ELOOP",
  "EMFILE",
  "ENAMETOOLONG",
  "ENOENT",
  "ENOSPC",
  "ENOTDIR",
  "ENOTEMPTY",
  "EPERM",
  "EROFS",
  "EXDEV",
]);
