// Renders one Wallpaper Engine web page or scene with WebWallGL. Project files are read through the host API;
// baked textures stay in WebWallGL's instance memory. Failure reports to the parent, which keeps the still preview visible.
(function () {
  "use strict";

  var API = "/session-navigator/api";
  var MAX_CACHED_BYTES = 128 * 1024 * 1024;
  var params = new URLSearchParams(window.location.search || "");
  var id = params.get("id") || "";
  var kind = params.get("kind") === "web" ? "web" : "scene";
  var fps = frameRate(params.get("fps"));
  var host = document.getElementById("host");
  var instance = null;
  var failed = false;
  var ready = false;
  var paused = false;
  var batteryPaused = false;
  var announced = { ready: false, error: false };
  document.documentElement.setAttribute("data-state", "warming");

  function frameRate(value) {
    if (value === null || value.trim() === "") return 20;
    var n = Number(value);
    return Number.isFinite(n) ? Math.min(60, Math.max(5, Math.round(n))) : 20;
  }

  function announce(status) {
    if (announced[status]) return;
    announced[status] = true;
    try { window.parent.postMessage({ source: "se-wallpaper-live", status: status, id: id }, window.location.origin); } catch (ignored) {}
  }

  function fail(reason) {
    if (failed) return;
    failed = true;
    ready = false;
    document.documentElement.setAttribute("data-state", "error");
    if (instance) instance.destroy();
    instance = null;
    paused = false;
    if (host) host.replaceChildren();
    announce("error");
  }

  window.addEventListener("error", function (event) {
    fail(event && (event.error || event.message));
  });
  window.addEventListener("unhandledrejection", function (event) {
    fail(event && event.reason);
  });
  window.addEventListener("pagehide", function () {
    failed = true;
    if (instance) instance.destroy();
    instance = null;
    paused = false;
  });

  // Keep the warmed instance and stop advancing it while hidden or asked to pause for battery power.
  // Both reasons have to clear before it resumes.
  function shouldPause() {
    return document.visibilityState === "hidden" || batteryPaused;
  }

  function syncPlayback() {
    if (failed || !instance || !ready) return;
    if (shouldPause()) {
      if (paused) return;
      try {
        instance.pause();
        paused = true;
      } catch (ignored) {
        // Pausing is only a power-saving hint.
      }
      return;
    }
    if (!paused) return;
    paused = false;
    try {
      instance.resume();
    } catch (error) {
      fail(error);
    }
  }

  document.addEventListener("visibilitychange", syncPlayback);
  window.addEventListener("message", function (event) {
    if (!event || event.origin !== window.location.origin || event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== "se-wallpaper-host" || data.id !== id) return;
    if (data.status === "pause") batteryPaused = true;
    else if (data.status === "resume") batteryPaused = false;
    else return;
    syncPlayback();
  });

  function encodePath(value) {
    return String(value)
      .replaceAll("\\", "/")
      .split("/")
      .filter(function (part) {
        return part !== "" && part !== "." && part !== "..";
      })
      .map(encodeURIComponent)
      .join("/");
  }

  function base() {
    return API + "/wallpaper/live/" + encodeURIComponent(id);
  }

  // WebWallGL persists baked textures to Cache Storage when available; hiding it keeps them in the instance's memory.
  Object.defineProperty(window, "caches", { value: undefined });

  // A renderer may report its first frame before createScene returns, so settling waits for the instance.
  function settleReady() {
    if (failed || !ready || !instance) return;
    instance.setVolume(0);
    syncPlayback();
  }

  function onReady() {
    if (failed || ready) return;
    ready = true;
    document.documentElement.setAttribute("data-state", "ready");
    announce("ready");
    settleReady();
  }

  function start() {
    var engine = window.WebWallGL;
    if (!id || !engine || !host) {
      fail(new Error("WebWallGL runtime is not available"));
      return;
    }
    var root = base();
    var projectPromise = null;

    function project() {
      if (!projectPromise) {
        projectPromise = fetch(root + "/project.json", { cache: "no-store" }).then(function (response) {
          if (!response.ok) throw new Error("project.json HTTP " + response.status);
          return response.json();
        }).then(function (raw) {
          if (!raw || raw.ok !== true || !raw.result || typeof raw.result !== "object") throw new Error("project.json → malformed response");
          var value = Object.assign({}, raw.result);
          value.type = kind;
          if (typeof value.file !== "string" || value.file.trim() === "") value.file = kind === "web" ? "index.html" : "scene.pkg";
          return value;
        });
      }
      return projectPromise;
    }

    function entryOf(value) {
      var file = encodePath(value.file || (kind === "web" ? "index.html" : "scene.pkg"));
      if (!file || value.file.indexOf("..") !== -1) throw new Error("wallpaper entry is invalid");
      return file;
    }

    function fetchRaw(path, signal) {
      return fetch(root + "/" + path, { cache: "no-store", signal: signal });
    }

    function fetchBytes(path, signal) {
      return fetchRaw(path, signal).then(function (response) {
        if (!response.ok) throw new Error("wallpaper file HTTP " + response.status);
        return response.arrayBuffer();
      });
    }

    var source = {
      // Also the fallback base URL, so it must be the live API rather than this page's /ui/ path.
      key: root,
      project: function () {
        return project().catch(function (failure) {
          if (kind === "web") return { type: "web", file: "index.html" };
          throw failure;
        });
      },
      webEntry: function () {
        return project().then(function (value) {
          return { url: root + "/" + entryOf(value) };
        });
      },
      scenePkg: function (signal) {
        return project().then(function (value) {
          return fetchBytes(entryOf(value), signal);
        });
      },
      sceneDir: function (signal) {
        if (kind !== "scene") return Promise.resolve(null);
        return project().then(function (value) {
          var file = value.file || "";
          if (!/\.json$/i.test(file)) return null;
          var entry = entryOf(value);
          var names = new Map();
          var cache = new Map();
          var bytes = 0;
          function remember(name, data) {
            cache.set(name, data);
            bytes += data.byteLength;
            while (bytes > MAX_CACHED_BYTES && cache.size > 1) {
              var oldest = cache.keys().next().value;
              bytes -= cache.get(oldest).byteLength;
              cache.delete(oldest);
            }
          }
          return fetchRaw(entry, signal).then(function (response) {
            if (!response.ok) return null;
            return response.arrayBuffer().then(function (buffer) {
              var data = new Uint8Array(buffer);
              names.set(entry, entry);
              names.set(entry.toLowerCase(), entry);
              remember(entry, data);
              return {
                entry: entry,
                bytes: function () {
                  return bytes;
                },
                read: function (name, readSignal) {
                  var cleaned = encodePath(name);
                  if (!cleaned) return Promise.resolve(null);
                  var known = names.get(cleaned) || names.get(cleaned.toLowerCase()) || cleaned;
                  if (cache.has(known)) return Promise.resolve(cache.get(known));
                  return fetchRaw(cleaned, readSignal).then(function (response) {
                    if (response.status === 404) return null;
                    if (!response.ok) throw new Error("wallpaper asset HTTP " + response.status);
                    return response.arrayBuffer().then(function (buffer) {
                      var data = new Uint8Array(buffer);
                      remember(known, data);
                      return data;
                    });
                  });
                },
              };
            });
          });
        });
      },
    };

    try {
      instance = engine.createScene(host, {
        fit: "cover",
        fps: fps,
        volume: 0,
        renderDpr: 0,
        // Host refuses `Origin: null`; legacy sandbox keeps live files on the host origin.
        webSandbox: "legacy",
        onError: function (error) {
          fail(error);
        },
        onReady: onReady,
      });
      if (!instance) throw new Error("WebWallGL returned no scene instance");
      if (failed) {
        instance.destroy();
        instance = null;
        return;
      }
      instance.on("error", fail);
      // A synchronous onReady callback ran before the instance existed.
      settleReady();
      // onReady, not load(), owns the reveal.
      instance.load(source).catch(fail);
    } catch (failure) {
      fail(failure);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
