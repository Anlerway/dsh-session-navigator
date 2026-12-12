/** dsh-session-navigator - verify and install an extracted runtime. Two properties matter more than speed: never publish an unverified runtime (the SHA-256 is checked over the whole zip before extraction), and never let a failed install destroy a working one (extraction goes into `runtime.staging` and only after the marker is written is staging renamed into place, so a crash leaves nothing but staging). */

import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { exists } from "../fs.js";
import { COMPONENT_VERSION, DEFAULT_APP_ENTRY, ELECTRON_VERSION } from "./layout.js";
import { abortError } from "./downloader.js";

/** The app Electron runs for the window, written into the published runtime. The two-file app under `resources/app` replaces the `default_app.asar` of the official zip: Electron prefers it, and it is an ordinary file that can be deleted on uninstall. The entry is named by an environment variable rather than hard-coded, so moving or upgrading the plugin never makes the runtime on disk stale.
 * @type {{ manifest: object, index: string }} */
const HELPER_APP = {
  manifest: {
    name: "dsh-session-navigator-runtime",
    version: "0.0.0",
    private: true,
    main: "index.js",
  },
  index: [
    "/**",
    " * The app Electron starts for the session-navigator window.",
    " *",
    " * Written by the plugin (see `installHelperApp`) instead of shipping",
    " * Electron's `default_app.asar`, which Windows will not let go of while DSH",
    " * runs. `DSH_SE_HELPER_MAIN` points at the plugin's own `main.cjs`.",
    " */",
    'const main = process.env.DSH_SE_HELPER_MAIN;',
    "if (!main) throw new Error(\"DSH_SE_HELPER_MAIN is not set\");",
    "require(main);",
    "",
  ].join("\n"),
};

/** Write (or refresh) the app in the directory the caller names. Split out of `installHelperApp` because the app does not always live inside the runtime: when the runtime is borrowed from another plugin (see `src/component/borrow.js`) nothing may be written into that tree, so the app goes under this plugin's own data directory and is handed to Electron as a path argument. Idempotent and cheap, so it runs on every start.
 * @param {string} dir the app directory
 * @returns {Promise<string>} the same directory */
export async function writeHelperApp(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), `${JSON.stringify(HELPER_APP.manifest, null, 2)}\n`, "utf8");
  await writeFile(join(dir, "index.js"), HELPER_APP.index, "utf8");
  return dir;
}

/** Write the app directory into the runtime this plugin installed itself. Started without a path argument, Electron looks for `<runtime>/resources/app`, so an own runtime needs the app exactly there.
 * @param {string} runtime the runtime directory
 * @returns {Promise<string>} the app directory */
export async function installHelperApp(runtime) {
  return writeHelperApp(join(runtime, "resources", "app"));
}

/** Delete the entries this build does not want. It goes through `cmd` rather than `node:fs` on purpose: the asar layer of Electron intercepts any path ending in `.asar`, and `rm` would read it and cache the handle until the process exits - exactly the leak this avoids; a child process has no asar layer.
 * @param {string} dest */
async function dropExcluded(dest) {
  for (const relative of [DEFAULT_APP_ENTRY]) {
    const target = join(dest, relative);
    if (!(await exists(target))) continue;
    if (process.platform === "win32") {
      await spawnChecked(process.env.ComSpec || "cmd.exe", ["/c", "del", "/f", "/q", target]).catch(() => {});
    } else {
      await rm(target, { force: true }).catch(() => {});
    }
  }
}

// Re-exported so the manager and the settings page have a single import point.
export { exists };

/** SHA-256 of a file, streamed so a 110MB zip never has to fit in memory.
 * @param {string} file
 * @returns {Promise<string>} */
export async function sha256File(file) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const input = createReadStream(file);
    input.on("error", reject);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("end", resolve);
  });
  return hash.digest("hex");
}

/** Compare two hex digests without leaking through timing where they start to differ.
 * @param {string} actual
 * @param {string} expected
 * @returns {boolean} */
export function sameDigest(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < actual.length; index += 1) {
    diff |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return diff === 0;
}

/** Verify a downloaded zip against the pinned digest.
 * @param {string} zip
 * @param {string} expected
 * @returns {Promise<string>} the actual digest, for the manifest */
export async function verifyZip(zip, expected) {
  const actual = await sha256File(zip);
  if (!sameDigest(actual, expected)) {
    const error = new Error(`sha256 mismatch: expected ${expected}, got ${actual}`);
    error.code = "component-checksum";
    throw error;
  }
  return actual;
}

/** The extractors to try, in order. Split out of {@link extractZip} so both Windows branches can be asserted: a machine with `tar.exe` never reaches the PowerShell fallback, and a fallback no test can enter is a fallback nobody knows still works.
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv, zip: string, dest: string }} options
 * @returns {Array<{ command: string, args: string[] }>} */
export function extractAttempts({ platform = process.platform, env = process.env, zip, dest }) {
  if (platform !== "win32") {
    return [{ command: platform === "darwin" ? "/usr/bin/unzip" : "unzip", args: ["-q", "-o", zip, "-d", dest, "-x", DEFAULT_APP_ENTRY] }];
  }
  // SystemRoot is set by the operating system itself; C:\\Windows covers a stripped environment, the only case where it is missing.
  const systemRoot = env?.SystemRoot || "C:\\Windows";
  return [
    {
      command: join(systemRoot, "System32", "tar.exe"),
      // default_app.asar is not extracted at all: it is the fallback app of Electron (this plugin starts from resources/app) and on Windows it is the file that cannot be deleted once anything has looked at it. Skipping it here costs sub-second time and saves that lock later.
      args: ["-xf", zip, "-C", dest, "--exclude", DEFAULT_APP_ENTRY],
    },
    {
      command: "powershell.exe",
      // Expand-Archive has no exclude switch, so this branch unpacks everything and `dropExcluded` deletes it afterwards. Single quotes are doubled, the only escape inside a PowerShell quoted string.
      args: ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zip.replaceAll("'", "''")}' -DestinationPath '${dest.replaceAll("'", "''")}' -Force`],
    },
  ];
}

/**
 * Extract the zip into `dest`. Windows uses the absolute
 * `%SystemRoot%\System32\tar.exe` (the tar on PATH is often the bsdtar of Git and
 * does not know zip) with a PowerShell fallback; POSIX uses `unzip`, because a
 * pure JS unpacker would drag in a zip parser and zero dependencies is worth more.
 * Both paths skip `default_app.asar` (see `DEFAULT_APP_ENTRY`).
 *
 * @param {string} zip
 * @param {string} dest
 * @param {(count: { files: number }) => void} [onProgress] fires once when done
 * @param {{ signal?: AbortSignal }} [options] `signal` kills the extractor, so a
 *   long unpack can be cancelled from the caller's dialog.
 */
export async function extractZip(zip, dest, onProgress, options = {}) {
  const signal = options.signal;
  if (signal?.aborted) throw abortError();
  await mkdir(dest, { recursive: true });
  const attempts = extractAttempts({ zip, dest });

  /** @type {Error | null} */
  let lastError = null;
  for (const attempt of attempts) {
    try {
      await spawnChecked(attempt.command, attempt.args, { signal });
      // Belt and braces: Expand-Archive has no exclude switch and a future extractor may ignore ours. Deleting it here means no install can publish a runtime that cannot be deleted.
      await dropExcluded(dest);
      onProgress?.({ files: 1 });
      return;
    } catch (error) {
      lastError = error;
      // A half-finished extraction left by a failed attempt must not be published.
      await removeTree(dest).catch(() => {});
      await mkdir(dest, { recursive: true });
    }
  }
  const wrapped = new Error(`extraction failed: ${lastError?.message ?? "no extractor worked"}`);
  wrapped.code = "component-extract-failed";
  wrapped.cause = lastError;
  throw wrapped;
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<void>}
 */
function spawnChecked(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
    const onAbort = () => {
      // kill() is best effort: the extractor may already be gone.
      try {
        child.kill("SIGKILL");
      } catch {
        /* already exited */
      }
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("exit", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code ?? "unknown"}`));
    });
  });
}

/** Publish the extracted staging as the live runtime. Move the old runtime aside first and delete it afterwards: renaming over a non-empty directory is not portable, and deleting first would leave the user with nothing if the rename then failed.
 * @param {string} staging
 * @param {string} runtime
 * @param {string} marker */
export async function publishRuntime(staging, runtime, marker) {
  const backup = `${runtime}.old-${Date.now().toString(36)}`;
  await chmod(staging, 0o755).catch(() => {});
  await mkdir(join(marker, ".."), { recursive: true }).catch(() => {});
  if (!(await exists(marker))) {
    // The marker belongs to the published directory: write it before the rename, so no reader ever sees an unmarked runtime.
    await writeFile(marker.replace(runtime, staging), `${ELECTRON_VERSION}\n`, "utf8").catch(() => {});
  }
  const hadRuntime = await exists(runtime);
  if (hadRuntime) await rename(runtime, backup);
  try {
    await rename(staging, runtime);
  } catch (error) {
    if (hadRuntime) await rename(backup, runtime).catch(() => {});
    throw error;
  }
  // A leftover backup is harmless and may be briefly locked: a failure here must not fail an install that succeeded.
  if (hadRuntime) await removeTree(backup).catch(() => {});
}

/** Delete a directory, tolerating the files Windows will not let go of. The two kinds of blocking get different answers: transient (`EBUSY`/`EPERM`/`EACCES`/`ENOTEMPTY`: Defender, the indexer, a helper that has not exited) clears after a few retries; self-inflicted (any `.asar`, whose handle the Electron asar layer caches until the process exits, and one `stat` is enough) is not deleted in this process on Windows but handed to `rmdir` in a child process. Everything else is best effort: whatever is still held is reported rather than thrown and the caller decides - a 111KB leftover is not worth making someone download 150MB again.
 * @param {string} dir
 * @param {{ attempts?: number, delayMs?: number }} [options]
 * @returns {Promise<{ removed: boolean, leftover: string[] }>} */
export async function removeTree(dir, options = {}) {
  const attempts = options.attempts ?? 4;
  const delayMs = options.delayMs ?? 120;

  // Windows: the retry goes through rmdir, never through node:fs.
  if (process.platform === "win32") {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (!(await exists(dir))) return { removed: true, leftover: [] };
      await removeTreeWithRmdir(dir);
      if (!(await exists(dir))) return { removed: true, leftover: [] };
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1) + Math.floor(Math.random() * 60)));
    }
    return { removed: false, leftover: await listSurvivors(dir) };
  }

  /** @type {any} */
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 0 });
      return { removed: true, leftover: [] };
    } catch (error) {
      lastError = error;
      const code = /** @type {any} */ (error)?.code;
      const transient = code === "EBUSY" || code === "EPERM" || code === "EACCES" || code === "ENOTEMPTY";
      if (!transient) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1) + Math.floor(Math.random() * 60)));
    }
  }

  // Still blocked: delete what can be deleted, then report the rest, which turns uninstall failed with EBUSY into uninstall left one 111KB file behind.
  const leftover = await removeChildren(dir);
  if (leftover.length === 0) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    return { removed: !(await exists(dir)), leftover: [] };
  }
  return { removed: false, leftover };
}

/** Run `rmdir /s /q` in a child process, where there is no asar layer; a path containing a quote or a newline is refused outright - handing that to a shell is a mistake never worth making.
 * @param {string} dir
 * @returns {Promise<boolean>} whether the child reported success */
function removeTreeWithRmdir(dir) {
  return new Promise((resolve) => {
    if (dir.includes('"') || dir.includes("\n") || dir.includes("\r")) {
      resolve(false);
      return;
    }
    // Arguments are passed separately instead of joined into one command string: Node quotes each one for the parser of cmd, which is what keeps a path with spaces alive.
    // Joined into a single /c string they leave nested quotes, and cmd exits 123 (syntax is incorrect) for every path.
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "rmdir", "/s", "/q", dir], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
  });
}

/** The paths still on disk under `dir`, none of them opened: a `stat` on `.asar` is the leak being avoided, so this answers from directory listings only.
 * @param {string} dir
 * @returns {Promise<string[]>} */
async function listSurvivors(dir) {
  /** @type {string[]} */
  const survivors = [];
  /** @type {string[]} */
  const pending = [dir];
  while (pending.length > 0) {
    const current = pending.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) pending.push(child);
      else survivors.push(child);
    }
  }
  return survivors;
}

/** Delete every entry in `dir` that can be deleted. POSIX only: on Windows `listSurvivors` reports instead, and `.asar` is never opened here.
 * @param {string} dir
 * @returns {Promise<string[]>} absolute paths that survived */
async function removeChildren(dir) {
  /** @type {string[]} */
  const survivors = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return survivors;
  }
  for (const entry of entries) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await removeTree(child, { attempts: 2, delayMs: 100 });
      if (!nested.removed) survivors.push(...nested.leftover);
      continue;
    }
    try {
      await rm(child, { force: true });
    } catch {
      survivors.push(child);
    }
  }
  return survivors;
}

/** The manifest written after a successful install.
 * @param {{ source: string, digest: string, sizeBytes: number }} input */
export function manifestOf(input) {
  return {
    version: COMPONENT_VERSION,
    electronVersion: ELECTRON_VERSION,
    sha256: input.digest,
    sizeBytes: input.sizeBytes,
    source: input.source,
    installedAt: Date.now(),
  };
}

/** Size of the tree, for the 370 MB line on the settings page. Best effort: an entry that cannot be read is skipped rather than failing the whole digest.
 * @param {string} dir
 * @returns {Promise<number>} */
export async function directorySize(dir) {
  /** @type {string[]} */
  const pending = [dir];
  let total = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(child);
      } else if (/\.asar$/i.test(entry.name)) {
        // Recorded as 0 instead of measured: a stat on .asar goes through the asar layer of Electron, opens the file and keeps the handle until this process exits, so a single status read can make the runtime undeletable. Current installs contain no such file; an old install under-counts by 111KB here, which is the price of not touching it.
        continue;
      } else {
        try {
          total += (await stat(child)).size;
        } catch {
          /** files that vanish halfway contribute nothing */
        }
      }
    }
  }
  return total;
}

/** Free bytes on the volume holding `dir`. `statfs` exists since Node 18.15; when it is missing (or the fs does not report it) the answer is `null` and the caller skips the preflight instead of refusing a download it cannot size up.
 * @param {string} dir
 * @returns {Promise<number | null>} */
export async function freeBytes(dir) {
  try {
    const fs = await import("node:fs/promises");
    if (typeof fs.statfs !== "function") return null;
    const info = await fs.statfs(dir);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}
