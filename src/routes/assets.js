// Static assets for the detached window: the plugin's own files; all paths are constants.
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { codedError } from "../store/sidecar.js";

/** The plugin directory. `import.meta.dirname` needs Node 21+, and the URL fallback keeps the module loading on older runtimes; both are only used to read files, never compared. */
const HERE = import.meta.dirname ?? new URL(".", import.meta.url).pathname;
const PLUGIN_ROOT = join(HERE, "..");

/** The files of the detached window. Every path is a constant, never a request parameter: nothing in the request decides which file is read, so there is nothing to traverse. The window loads the panel's own module (`lib/client.js`) instead of a second UI - see assets/detached/shim.js. */
export const UI_ASSETS = Object.freeze({
  page: join(PLUGIN_ROOT, "..", "assets", "detached", "index.html"),
  stylesheet: join(PLUGIN_ROOT, "..", "assets", "detached", "window.css"),
  shim: join(PLUGIN_ROOT, "..", "assets", "detached", "shim.js"),
  // The image layer script of the detached window.
  wallpaper: join(PLUGIN_ROOT, "..", "assets", "detached", "wallpaper.js"),
  // The optional live layer: its own frame loads WebWallGL, and its page script talks only to /wallpaper/live routes.
  wallpaperLivePage: join(PLUGIN_ROOT, "..", "assets", "detached", "wallpaper-live.html"),
  wallpaperLive: join(PLUGIN_ROOT, "..", "assets", "detached", "wallpaper-live.js"),
  // The only file under lib/: the bundle the build assembles from src/client.
  module: join(PLUGIN_ROOT, "..", "lib", "client.js"),
  react: join(PLUGIN_ROOT, "..", "assets", "vendor", "react.production.min.js"),
  reactDom: join(PLUGIN_ROOT, "..", "assets", "vendor", "react-dom.production.min.js"),
  // The tab and taskbar icon of the window, from the same folder mark as the plugin's own icon in package.json.
  icon: join(PLUGIN_ROOT, "..", "assets", "icon.png"),
  // Floating ball styles; one fixed file per emoji, and the URL is assembled by the client from the five stems in the settings, never from a request.
  ballFolder: join(PLUGIN_ROOT, "..", "assets", "ball", "folder.png"),
  ballDeepseek: join(PLUGIN_ROOT, "..", "assets", "ball", "deepseek.png"),
  ballChatgpt: join(PLUGIN_ROOT, "..", "assets", "ball", "chatgpt.png"),
  ballClaude: join(PLUGIN_ROOT, "..", "assets", "ball", "claude.png"),
  ballGrok: join(PLUGIN_ROOT, "..", "assets", "ball", "grok.png"),
});

/** The stamp that identifies this client module: size + mtime, base36. Computing it per request is cheaper than caching it wrong - the point of a stamp is that it changes when the file does. */
export function clientBuild() {
  try {
    const stat = statSync(UI_ASSETS.module);
    return `${stat.size.toString(36)}${Math.floor(stat.mtimeMs).toString(36)}`;
  } catch {
    return "0";
  }
}

/** The last stamped client module, cached by build stamp: the module is 679KB and is wanted every time the panel opens, so it is read and stamped once per build rather than once per request; a rebuilt file misses naturally, and that is exactly the moment a running panel finds out it is stale. */
let clientModuleCache = { stamp: "", body: "" };

/** Serve the client module with the build stamp baked in. The stamp has to travel inside the module: only the copy that is running knows its own version, so a panel that survives an update can compare it with the host answer and notice. Failure code ui-asset-missing. */
export async function serveClientModule(res) {
  const stamp = clientBuild();
  let stamped = stamp !== "0" && clientModuleCache.stamp === stamp ? clientModuleCache.body : "";
  if (!stamped) {
    let body;
    try {
      body = await readFile(UI_ASSETS.module, "utf8");
    } catch {
      throw codedError("ui-asset-missing", `缺少独立窗口需要的文件：${UI_ASSETS.module}`);
    }
    stamped = `globalThis.__SE_BUILD__ = ${JSON.stringify(stamp)};\n${body}`;
    clientModuleCache = { stamp, body: stamped };
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/javascript; charset=utf-8");
  res.setHeader("Content-Length", String(Buffer.byteLength(stamped)));
  res.setHeader("Cache-Control", "no-store");
  res.end(stamped);
}

/** Send one plugin file verbatim. `no-store` is deliberate: the panel and the window must run the same code, and a cached old copy after an update is the drift this whole arrangement removes. Failure code ui-asset-missing.
 * @param {import("node:http").ServerResponse} res
 * @param {string} file absolute path, from UI_ASSETS only
 * @param {string} type content type
 * @returns {Promise<void>} */
export async function serveAsset(res, file, type) {
  let body;
  try {
    body = await readFile(file);
  } catch {
    throw codedError("ui-asset-missing", `缺少独立窗口需要的文件：${file}`);
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", String(body.byteLength));
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}
