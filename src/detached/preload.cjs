// session-navigator detached — preload: the page is the plugin's own module and shares the Host's origin, so
// a plain `fetch` is enough; this file only adds the one thing the page cannot do itself — drive the window.
// `se.window(action)` (minimize|maximize|close|focus; `state` only queries) returns { maximized }, and
// `se.detached` is true. No API proxying, and the Host token never crosses into the page.
const { contextBridge, ipcRenderer } = require("electron");

let onBattery = null;
let powerListener = null;
ipcRenderer.on("se:power", (_event, value) => {
  onBattery = value === true;
  if (powerListener) powerListener(onBattery);
});

contextBridge.exposeInMainWorld("se", {
  window: (action) => ipcRenderer.invoke("se:window", action),
  // One-way hint from the wallpaper layer: its first frame is rendered, so a hidden startup warmup may rest.
  warm: () => ipcRenderer.send("se:warm"),
  // Reports battery power now (if known) and on every plug/unplug while the page lives.
  power: (listener) => {
    if (typeof listener !== "function") return;
    powerListener = listener;
    if (onBattery !== null) listener(onBattery);
  },
  detached: true,
});
