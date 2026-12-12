/** dsh-session-navigator - the Electron component. The detached window needs a runtime the host does not hand out (the DSH desktop main process refuses `window.open`), so the plugin ships an optional runtime of its own: the user downloads it explicitly, or borrows the one another plugin installed, read-only (borrow.js). layout owns paths and sizes, state records the lifecycle, downloader resumes, install verifies, extracts and activates, manager is the state machine. Hard rules: the component never downloads implicitly, `ready` only means the thing to launch is really there, every change shares one lock, and a failure never deletes the old install. */

import { join } from "node:path";

export const COMPONENT_VERSION = 1;

/** The Electron version this build installs and reuses. */
export const ELECTRON_VERSION = "44.0.0";

/** The SHA-256 of the official zip, per platform and architecture, taken from `SHASUMS256.txt` of Electron 44.0.0. A mismatch aborts before extraction, so a truncated or tampered download can never execute. */
export const PINNED_SHA256 = Object.freeze({
  "electron-v44.0.0-darwin-arm64.zip": "076d79742986e1b100b69ebecc691cb07368045e54c9087cef631b8622b76a80",
  "electron-v44.0.0-darwin-x64.zip": "28429e700ad68d9624aaa90b6543ffe891a48c14121fd904cd294e5edcee63ff",
  "electron-v44.0.0-linux-arm64.zip": "74b6f18bc29c0d52cf8e963c45d476800419097c6f3d53b27c5df335207e52bb",
  "electron-v44.0.0-linux-x64.zip": "d65286d812719f2b4c1a1b806a80f288a1058c89c7b058dae1e03ab25e499446",
  "electron-v44.0.0-win32-arm64.zip": "984c8f3b9ffaf3c0a3f3501c96277effc05a9f0df5a5d920b2610c09ebaf4368",
  "electron-v44.0.0-win32-x64.zip": "e61aa3bcea8152bc0730abd015e47c032d778a0ef10e2a1c78ba3c4ea47942f9",
});

/** Download mirrors, tried in order. The three Chinese mirrors come before GitHub (GitHub is unreliable from the mainland) and all of them serve the same official zip; the fixed SHA-256 is still checked, so a mirror cannot swap the bytes. mirror / backup (Huawei Cloud) / npmreg / github.
 * @type {ReadonlyArray<{ id: string, label: string, prefix: string }>} */
export const MIRRORS = Object.freeze([
  {
    id: "mirror",
    label: "npmmirror",
    prefix: `https://cdn.npmmirror.com/binaries/electron/v${ELECTRON_VERSION}/`,
  },
  {
    id: "backup",
    label: "华为云镜像",
    prefix: `https://mirrors.huaweicloud.com/electron/${ELECTRON_VERSION}/`,
  },
  {
    id: "npmreg",
    label: "npmmirror registry",
    prefix: `https://registry.npmmirror.com/-/binary/electron/v${ELECTRON_VERSION}/`,
  },
  {
    id: "github",
    label: "GitHub",
    prefix: `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/`,
  },
]);

/** Measured size of one install (win32-x64, Electron 44.0.0). The user is shown this before downloading, so it is measured rather than estimated: 157MB to download, 383MB on disk. */
export const RUNTIME_SIZE_APPROX = {
  downloadBytes: 157_455_369,
  diskBytes: 383_650_096,
};

/** The zip file name for a platform and architecture, matching the release assets of Electron.
 * @param {string} [platform]
 * @param {string} [arch]
 * @returns {string} */
export function assetName(platform = process.platform, arch = process.arch) {
  return `electron-v${ELECTRON_VERSION}-${platform}-${arch}.zip`;
}

/** Path of the executable inside the extracted runtime directory.
 * @param {string} dir
 * @param {string} [platform]
 * @returns {string} */
export function binaryPath(dir, platform = process.platform) {
  if (platform === "win32") return `${dir}\\electron.exe`;
  if (platform === "darwin") return `${dir}/Electron.app/Contents/MacOS/Electron`;
  return `${dir}/electron`;
}

/** The file every official zip carries and this plugin has no use for: `resources/default_app.asar` (the fallback app of Electron). On Windows it is also the one file in the runtime that DSH cannot delete while it is alive - the asar shim caches handles and even `stat` triggers it (see `removeTree`), so `extractZip` skips it and the helper starts from `resources/app`. */
export const DEFAULT_APP_ENTRY = "resources/default_app.asar";

/** Every path the component manager touches, all under the plugin data directory, which a P3 migration moves along: `component/state.v1.json`, `manifest.v1.json`, `download/<asset>.part(.json)`, `runtime-<stamp>/` (one immutable directory per install, and `.complete-44.0.0` inside it means ready). Runtime directories are named by version because Windows refuses rename and delete (EPERM/EBUSY) while any file inside is open: overwriting a fixed path fails at random and cannot be recovered, a fresh path always succeeds and the old one is left for a later sweep.
 * @param {string} dataDir the plugin data directory
 * @param {string} [platform]
 * @param {string} [stamp] runtime directory suffix; defaults to the stable name
 * @returns {Record<string, string>} */
export function componentPaths(dataDir, platform = process.platform, stamp) {
  const root = join(dataDir, "component");
  const asset = assetName(platform);
  const runtimeName = stamp ? `runtime-${stamp}` : "runtime";
  const runtime = join(root, runtimeName);
  return {
    root,
    state: join(root, "state.v1.json"),
    manifest: join(root, "manifest.v1.json"),
    // Paths that could not be deleted on uninstall (DSH had them open); swept on the next start when the handles are gone.
    pending: join(root, "pending-cleanup.v1.json"),
    downloadDir: join(root, "download"),
    part: join(root, "download", `${asset}.part`),
    partMeta: join(root, "download", `${asset}.part.json`),
    runtime,
    runtimeName,
    // staging sits outside `component/` on purpose: a half-extracted tree inside it would make delete component fail, and the user has no way to delete something they are told is a directory.
    staging: join(dataDir, ".component-staging"),
    // Where the app of this plugin lives when the runtime belongs to someone else (see borrow.js): writing into a borrowed tree would modify another install, so the app stays here and is handed to Electron as a path argument.
    helperApp: join(dataDir, "detached", "helper-app"),
    marker: join(runtime, `.complete-${ELECTRON_VERSION}`),
    binary: binaryPath(runtime, platform),
    // Where Electron looks for an app when it starts without a path argument. This directory belongs to this build (two files, written by installHelperApp); the default_app.asar next to it is stripped at install time, or the runtime could never be deleted. Electron prefers resources/app, so a runtime published by an older build still runs.
    app: join(runtime, "resources", "app"),
    defaultApp: join(runtime, DEFAULT_APP_ENTRY),
    assetName: asset,
  };
}

/** Path of any runtime directory under the component root: the manager uses it to read the runtime published by the last install (its stamp is in the state) and to sweep old ones.
 * @param {string} dataDir
 * @param {string} runtimeName e.g. `runtime-k3f9`
 * @param {string} [platform] */
export function runtimePaths(dataDir, runtimeName, platform = process.platform) {
  const paths = componentPaths(dataDir, platform);
  const runtime = join(paths.root, runtimeName);
  return {
    ...paths,
    runtime,
    runtimeName,
    marker: join(runtime, `.complete-${ELECTRON_VERSION}`),
    binary: binaryPath(runtime, platform),
    app: join(runtime, "resources", "app"),
    defaultApp: join(runtime, DEFAULT_APP_ENTRY),
  };
}
