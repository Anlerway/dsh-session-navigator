/**
 * The image layer under the panel in a detached window: the picture the user uploaded in "Settings › detached window"
 * wins, else a mirror of the wallpaper DSH shows (drawn by `dsh-plugin-wallpaper-engine`), else none at all. It lives
 * in another document, so it comes over same-origin HTTP; glass and parallax are not mirrored — a copy would drift.
 */
(function () {
  "use strict";

  /** This plugin's own API prefix, the one the panel uses too. */
  const API = "/session-navigator/api";

  /** The settings document: enabled switch, blur, frost, dim, whether to follow, and which custom image. */
  const OWN_SETTINGS_URL = API + "/settings";

  /** The uploaded file's name, size and timestamp. Read only when a custom image is set: the cache-busting key has to
   * change with the bytes, and a same-name replacement is exactly what the URL cannot show. */
  const OWN_WALLPAPER_URL = API + "/wallpaper";

  /** The uploaded bytes themselves, streamed by the host (Range requests supported). */
  const OWN_MEDIA_URL = API + "/wallpaper/media";

  /** The wallpaper plugin's two read-only routes. The whole settings document rather than one namespace: the plugin
   * splits it into `core` (selected id, objectFit, flip) and `appearance` (brightness, contrast, blur, opacity), the
   * window needs both halves, and one request reads the same snapshot the plugin's own page reads. */
  const SETTINGS_URL = "/wallpaper-engine/settings";
  const INVENTORY_URL = "/wallpaper-engine/inventory";

  /** How often the selected wallpaper is re-read: a small JSON, not a stream. */
  const POLL_MS = 4000;

  /** The frame budget for video wallpapers: a wallpaper is motion, not a game, so 30 fps already reads as video, and
   * drawing at that rate spares a 60/120 fps clip from demanding every decoder frame through a whole-window composite. */
  const VIDEO_FPS = 30;
  const VIDEO_FRAME_MS = 1000 / VIDEO_FPS;

  /** The highest DPR worth copying: past 2× the extra pixels are invisible. */
  const VIDEO_DPR_MAX = 2;

  /** The manifest is a whole-directory scan, so it is reused for this long. */
  const INVENTORY_TTL_MS = 30000;

  const LAYER_ID = "se-wallpaper";

  /** Blur, frost and dim are percentages; see MAX_WALLPAPER_PERCENT in settings.js. */
  const MAX_PERCENT = 100;

  /** The image's own blur stays in pixels: the percentage maps onto the largest radius the settings slider reaches. */
  const MAX_RADIUS = 40;

  /** window.css reads it: the alpha of html[data-se-wallpaper] .se-shell comes from here. */
  const GLASS_PROPERTY = "--se-wallpaper-alpha";

  /** window.css reads it: the black veil over the image. */
  const DIM_PROPERTY = "--se-wallpaper-dim";

  /** `?wallpaper=0` on the window URL turns the mirror off and leaves a plain window. */
  const disabled = new URLSearchParams(location.search).get("wallpaper") === "0";

  /** The image is painted into this container: the first child, behind the panel. */
  const layer = document.createElement("div");
  layer.id = LAYER_ID;
  layer.setAttribute("aria-hidden", "true");

  /** The wallpaper key currently shown here, so the poll can skip the DOM. */
  let shown = "";

  /** The cached manifest: { at, byId }. */
  let inventory = { at: 0, byId: null };

  /** The last look, computed from the settings, so a repaint keeps its crop and filters. */
  let appearance = null;

  /** Stop the previous video's frame pump and release its decoder. */
  let stopFrames = null;

  function stopVideoFrames() {
    const stop = stopFrames;
    stopFrames = null;
    if (typeof stop !== "function") return;
    try {
      stop();
    } catch {
      /* a decoder that is already gone has nothing to release */
    }
  }

  function number(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  async function readJson(url) {
    const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error(url + " → " + response.status);
    return response.json();
  }

  /** Unwrap the envelope: host routes answer inside `{ ok, result }`, the neighbouring wallpaper plugin with a bare
   * object — skip that and every switch reads as unset, so "beautify off" becomes "keep mirroring".
   * @param {string} url
   * @returns {Promise<any>} */
  async function readResult(url) {
    const data = await readJson(url);
    return data && data.ok === true && data.result && typeof data.result === "object" ? data.result : data;
  }

  /** The plugin's wallpaper entries, indexed by id. An unreadable answer yields an empty one: a wallpaper that will not
   * parse should not be drawn, and hanging the previous image under a new id looks like our bug. */
  async function entries() {
    const now = Date.now();
    if (inventory.byId && now - inventory.at < INVENTORY_TTL_MS) return inventory.byId;
    const data = await readJson(INVENTORY_URL);
    const byId = new Map();
    for (const entry of Array.isArray(data.wallpapers) ? data.wallpapers : []) {
      if (entry && typeof entry.id === "string") byId.set(entry.id, entry);
    }
    inventory = { at: now, byId };
    return byId;
  }

  /** A stored percentage, whatever the document says. */
  function percent(value, fallback) {
    const n = number(value, fallback);
    return Math.min(MAX_PERCENT, Math.max(0, Math.round(n)));
  }

  /** The window's look, from the three numbers the settings page shows, each exactly the percentage the slider shows
   * with no curve in between (or the window disagrees with the number on screen): blur is the image's own softness
   * (0–40px), frost the tint the panel leaves in front of it, dim the black veil over it. None of it from the plugin. */
  function lookOf(wallpaper) {
    return {
      blur: percent(wallpaper.blur, 0),
      frost: percent(wallpaper.frost, 60),
      dim: percent(wallpaper.dim, 10),
    };
  }

  const radiusFor = (look) => (look.blur / MAX_PERCENT) * MAX_RADIUS;

  /** The filter list, or "none". `blur(0px)` is not a no-op to the compositor: it still adds one offscreen pass to this
   * layer, re-run whenever the canvas below changes — the wallpaper engine avoids a permanent blur(0px) for that. */
  function filterOf(radius, brightness, contrast, saturate) {
    const parts = [];
    if (radius > 0) parts.push("blur(" + radius + "px)");
    if (brightness !== 100) parts.push("brightness(" + brightness + "%)");
    if (contrast !== 100) parts.push("contrast(" + contrast + "%)");
    if (saturate !== 100) parts.push("saturate(" + saturate + "%)");
    return parts.length > 0 ? parts.join(" ") : "none";
  }

  function styleFor(settings, look) {
    const brightness = number(settings.backgroundBrightness, 100);
    const contrast = number(settings.backgroundContrast, 100);
    const saturate = number(settings.backgroundSaturate, 100);
    const hidden = number(settings.wallpaperOpacity, 0);
    return {
      fit: settings.objectFit === "contain" ? "contain" : "cover",
      flip: settings.flip === true,
      filter: filterOf(radiusFor(look), brightness, contrast, saturate),
      // The plugin's key is how *transparent* the wallpaper is (0–90), inverted
      // against its own opacity variable the same way its stylesheet does.
      opacity: Math.max(0, Math.min(1, (100 - hidden) / 100)),
      glass: look.frost,
      dim: look.dim,
    };
  }

  /** No plugin stands behind an uploaded image, so it gets a look of its own: full strength, cover crop, only the blur
   * the user asked for. */
  function ownStyleFor(look) {
    return {
      fit: "cover",
      flip: false,
      filter: filterOf(radiusFor(look), 100, 100, 100),
      opacity: 1,
      glass: look.frost,
      dim: look.dim,
    };
  }

  function applyAppearance() {
    if (!appearance) return;
    layer.style.filter = appearance.filter;
    layer.style.opacity = String(appearance.opacity);
    const root = document.documentElement;
    if (root && root.style && typeof root.style.setProperty === "function") {
      root.style.setProperty(GLASS_PROPERTY, appearance.glass + "%");
      root.style.setProperty(DIM_PROPERTY, String(appearance.dim / 100));
    }
    const media = layer.querySelector(".se-wallpaper-media");
    if (media) {
      media.style.objectFit = appearance.fit;
      media.style.transform = appearance.flip ? "scaleX(-1)" : "";
    }
  }

  /** Video is painted into the canvas (VIDEO_FPS), anything else is a still. The video element stays in the layer as an
   * invisible source: a detached element still decodes, and this keeps every engine alike while the canvas gets frames.
   * Scene and web wallpapers deliberately show a still — a live Scene needs WebGL, which this window does not run with. */
  function videoFor(entry) {
    const video = document.createElement("video");
    video.className = "se-wallpaper-source";
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute("preload", "auto");
    video.setAttribute("disablepictureinpicture", "");
    video.setAttribute("disableremoteplayback", "");

    const canvas = document.createElement("canvas");
    canvas.className = "se-wallpaper-media";
    canvas.width = 16;
    canvas.height = 9;
    const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!context) {
      // A window without a 2D canvas can still show the clip, just unthrottled: then the media element is the video.
      stopFrames = () => {
        try {
          video.pause();
        } catch {
          /* nothing to stop */
        }
      };
      video.className = "se-wallpaper-media";
      video.setAttribute("src", entry.media);
      const played = typeof video.play === "function" ? video.play() : null;
      if (played && typeof played.catch === "function") played.catch(() => {});
      return video;
    }

    let frameHandle = null;
    let frameKind = "";
    let running = false;
    let stopped = false;
    let lastPaintAt = 0;
    let resizeObserver = null;

    const clock = () => {
      const perf = globalThis.performance;
      return perf && typeof perf.now === "function" ? perf.now() : Date.now();
    };
    const deviceScale = () => {
      const value = Number(globalThis.devicePixelRatio);
      return Number.isFinite(value) && value > 1 ? Math.min(value, VIDEO_DPR_MAX) : 1;
    };

    /** The canvas bitmap takes the window's pixels, not the clip's: a 4K clip in a 1080p window copied 8.3M pixels
     * thirty times a second, and limiting it to the shown size (and 2× DPR) is a quarter of that. Before layout exists
     * (a hidden window, a test DOM) the intrinsic size is the only honest answer. */
    function sizeCanvas() {
      const vw = Number(video.videoWidth) || 0;
      const vh = Number(video.videoHeight) || 0;
      if (!vw || !vh) return false;
      const shownWidth = Number(canvas.clientWidth) || 0;
      const shownHeight = Number(canvas.clientHeight) || 0;
      const scale = deviceScale();
      let cw = vw;
      let ch = vh;
      if (shownWidth > 0 && shownHeight > 0) {
        cw = Math.max(1, Math.min(vw, Math.round(shownWidth * scale)));
        ch = Math.max(1, Math.min(vh, Math.round(shownHeight * scale)));
      } else if (shownWidth > 0) {
        cw = Math.max(1, Math.min(vw, Math.round(shownWidth * scale)));
        ch = Math.max(1, Math.round((cw * vh) / vw));
      } else if (shownHeight > 0) {
        ch = Math.max(1, Math.min(vh, Math.round(shownHeight * scale)));
        cw = Math.max(1, Math.round((ch * vw) / vh));
      }
      if (canvas.width === cw && canvas.height === ch) return false;
      canvas.width = cw;
      canvas.height = ch;
      return true;
    }

    function paint() {
      if (stopped) return;
      const vw = Number(video.videoWidth) || 0;
      const vh = Number(video.videoHeight) || 0;
      if (video.readyState < 2 || !vw || !vh) return;
      sizeCanvas();
      const cw = canvas.width;
      const ch = canvas.height;
      // object-fit happens here: the bitmap already has the window's aspect ratio, so CSS object-fit has nothing to crop.
      const fit = appearance && appearance.fit === "contain" ? "contain" : "cover";
      const scale = fit === "contain" ? Math.min(cw / vw, ch / vh) : Math.max(cw / vw, ch / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const dx = (cw - dw) / 2;
      const dy = (ch - dh) / 2;
      try {
        if (typeof context.clearRect === "function") context.clearRect(0, 0, cw, ch);
        context.drawImage(video, 0, 0, vw, vh, dx, dy, dw, dh);
      } catch {
        // The next frame may still decode: one bad frame is no reason to stop the pump.
      }
    }

    function stopPump() {
      running = false;
      if (frameKind === "rvfc" && typeof video.cancelVideoFrameCallback === "function") {
        try {
          video.cancelVideoFrameCallback(frameHandle);
        } catch {
          /* a callback that already ran cannot be cancelled */
        }
      } else if (frameKind === "raf" && typeof globalThis.cancelAnimationFrame === "function") {
        try {
          globalThis.cancelAnimationFrame(frameHandle);
        } catch {
          /* ignore */
        }
      } else if (frameKind === "timer") {
        clearInterval(frameHandle);
      }
      frameHandle = null;
      frameKind = "";
    }

    /** Draw once per video frame, capped at VIDEO_FPS. requestVideoFrameCallback is the crucial half: a paused, hidden or
     * finished clip produces no callback and the window does nothing at all, so rAF and setInterval are only the fallback
     * for engines that lack it. */
    function tick(now) {
      if (!running || stopped) return;
      const at = Number(now);
      const stamp = Number.isFinite(at) ? at : clock();
      if (frameKind === "timer" || lastPaintAt === 0 || stamp - lastPaintAt >= VIDEO_FRAME_MS - 1) {
        // setInterval is its own budget; the other two schedulers tick at display or decode rate and drop frames themselves.
        lastPaintAt = stamp;
        paint();
      }
      if (frameKind !== "timer") schedule();
    }

    function schedule() {
      if (!running || stopped) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        frameKind = "rvfc";
        frameHandle = video.requestVideoFrameCallback(tick);
        return;
      }
      if (typeof globalThis.requestAnimationFrame === "function") {
        frameKind = "raf";
        frameHandle = globalThis.requestAnimationFrame(tick);
        return;
      }
      frameKind = "timer";
      frameHandle = setInterval(() => tick(clock()), VIDEO_FRAME_MS);
    }

    function start() {
      if (running || stopped || document.hidden) return;
      running = true;
      lastPaintAt = 0;
      paint();
      lastPaintAt = clock();
      schedule();
    }

    function onResize() {
      if (sizeCanvas()) paint();
    }
    function onPause() {
      stopPump();
    }
    function onVisible() {
      if (document.hidden) {
        stopPump();
        try {
          video.pause();
        } catch {
          /* a video that is already gone has nothing to pause */
        }
        return;
      }
      const played = typeof video.play === "function" ? video.play() : null;
      if (played && typeof played.catch === "function") played.catch(() => {});
      start();
    }

    video.addEventListener("loadeddata", start);
    video.addEventListener("playing", start);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onPause);
    if (typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisible);
    }
    if (typeof globalThis.ResizeObserver === "function") {
      resizeObserver = new globalThis.ResizeObserver(onResize);
      resizeObserver.observe(canvas);
    }
    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener("resize", onResize);
    }
    stopFrames = () => {
      stopped = true;
      stopPump();
      try {
        resizeObserver?.disconnect?.();
      } catch {
        /* ignore */
      }
      try {
        globalThis.removeEventListener?.("resize", onResize);
      } catch {
        /* ignore */
      }
      try {
        document.removeEventListener?.("visibilitychange", onVisible);
      } catch {
        /* ignore */
      }
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      try {
        video.removeAttribute("src");
      } catch {
        /* ignore */
      }
      try {
        video.load?.();
      } catch {
        /* ignore */
      }
    };
    video.setAttribute("src", entry.media);
    const played = typeof video.play === "function" ? video.play() : null;
    if (played && typeof played.catch === "function") played.catch(() => {});
    return [video, canvas];
  }

  function elementFor(entry) {
    if (entry.type === "video" && entry.media) return videoFor(entry);
    const still = entry.type === "image" ? entry.media || entry.preview : entry.frameUrl || entry.preview;
    if (!still) return null;
    const image = document.createElement("img");
    image.className = "se-wallpaper-media";
    image.setAttribute("src", still);
    image.setAttribute("alt", "");
    return image;
  }

  function clear() {
    stopVideoFrames();
    shown = "";
    appearance = null;
    layer.replaceChildren();
    layer.remove();
    const root = document.documentElement;
    if (root && root.style && typeof root.style.removeProperty === "function") {
      root.style.removeProperty(GLASS_PROPERTY);
      root.style.removeProperty(DIM_PROPERTY);
    }
    document.documentElement.removeAttribute("data-se-wallpaper");
  }

  function show(entry) {
    stopVideoFrames();
    const media = elementFor(entry);
    if (!media) {
      clear();
      return;
    }
    layer.replaceChildren(...(Array.isArray(media) ? media : [media]));
    if (!layer.parentNode) document.body.insertBefore(layer, document.body.firstChild);
    document.documentElement.setAttribute("data-se-wallpaper", entry.type || "image");
    applyAppearance();
  }

    /** Paint the uploaded image. The cache-busting key is the file's timestamp plus size: a same-name replacement reloads
     * this layer, while an untouched file keeps the copy already decoded. */
  async function showOwn(look) {
    const data = await readResult(OWN_WALLPAPER_URL);
    const file = data && data.file ? data.file : null;
    if (!file || typeof file.file !== "string" || !file.file) {
      clear();
      return;
    }
    const stamp = String(file.modified || "") + "-" + String(file.bytes || "");
    const url = OWN_MEDIA_URL + "?v=" + encodeURIComponent(stamp);
    const type = typeof file.type === "string" && file.type.indexOf("video/") === 0 ? "video" : "image";
    appearance = ownStyleFor(look);
    const key = "own|" + type + "|" + url;
    if (key !== shown) {
      shown = key;
      show({ type, media: url });
      return;
    }
    applyAppearance();
  }

  /** Paint whatever the DSH wallpaper plugin is showing. */
  async function showPlugin(look) {
    const data = await readJson(SETTINGS_URL);
    const settings = data && data.settings ? data.settings : data;
    if (!settings || typeof settings.id !== "string" || !settings.id) {
      clear();
      return;
    }
    appearance = styleFor(settings, look);
    const entry = (await entries()).get(settings.id);
    if (!entry) {
      clear();
      return;
    }
    const key = "plugin|" + settings.id + "|" + entry.type + "|" + (entry.media || entry.frameUrl || entry.preview || "");
    if (key !== shown) {
      shown = key;
      show(entry);
      return;
    }
    applyAppearance();
  }

  async function tick() {
    // Hidden is no reason to skip either: "beautify off" has to land the moment the window reads it, and the window sits
    // behind the settings page exactly while the user flips that switch.
    const payload = await readResult(OWN_SETTINGS_URL);
    const own = payload && payload.settings ? payload.settings : payload;
    const wallpaper = own && own.wallpaper ? own.wallpaper : {};
    if (wallpaper.enabled === false) {
      clear();
      return;
    }
    const look = lookOf(wallpaper);
    if (typeof wallpaper.custom === "string" && wallpaper.custom !== "") {
      await showOwn(look);
      return;
    }
    // Off means this window has no image, not "fall back to the plugin's": the switch is the user saying no.
    if (wallpaper.sync === false) {
      clear();
      return;
    }
    await showPlugin(look);
  }

  function start() {
    if (disabled) return;
    const run = () => {
      tick().catch(() => {
        // A window that outlives the host has nothing to show, and no layer is the correct picture then.
        clear();
      });
    };
    run();
    setInterval(run, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) run();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();