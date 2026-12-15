/**
 * The image layer under the panel in a detached window: the picture or video the user chose in
 * "Settings › detached window", else none at all. It lives in another document, so it comes over same-origin HTTP.
 */
(function () {
  "use strict";

  /** This plugin's own API prefix, the one the panel uses too. */
  const API = "/session-navigator/api";

  /** The settings document: enabled switch, blur, frost, dim, and which custom wallpaper. */
  const SETTINGS_URL = API + "/settings";

  /** What the window should draw now. The custom file's timestamp and size are its cache-busting key; an engine entry
   * is resolved only when its source is active. */
  const WALLPAPER_URL = API + "/wallpaper";

  /** The uploaded bytes themselves, streamed by the host (Range requests supported). */
  const MEDIA_URL = API + "/wallpaper/media";

  /** How often the selected wallpaper is re-read: a small JSON, not a stream. */
  const POLL_MS = 4000;

  /** The frame ceiling for moving wallpapers (canvas video copies and live WebWallGL scenes): the user chooses whole
   * frames per second in this range, and 20 by default spares a 60/120 fps clip from demanding every decoder frame
   * through a whole-window composite. */
  const MIN_FRAME_FPS = 5;
  const MAX_FRAME_FPS = 60;
  const DEFAULT_FRAME_FPS = 20;

  /** The highest DPR worth copying: past 2× the extra pixels are invisible. */
  const VIDEO_DPR_MAX = 2;

  const LAYER_ID = "se-wallpaper";

  /** Blur, frost and dim are percentages; see MAX_WALLPAPER_PERCENT in settings.js. */
  const MAX_PERCENT = 100;

  /** The image's own blur stays in pixels: the percentage maps onto the largest radius the settings slider reaches. */
  const MAX_RADIUS = 40;

  /** window.css reads it: the alpha of html[data-se-wallpaper] .se-shell comes from here. */
  const GLASS_PROPERTY = "--se-wallpaper-alpha";

  /** window.css reads it: the black veil over the image. */
  const DIM_PROPERTY = "--se-wallpaper-dim";

  /** `?wallpaper=0` on the window URL turns the picture off and leaves a plain window. */
  const disabled = new URLSearchParams(location.search).get("wallpaper") === "0";

  /** The image is painted into this container: the first child, behind the panel. */
  const layer = document.createElement("div");
  layer.id = LAYER_ID;
  layer.setAttribute("aria-hidden", "true");

  /** The wallpaper key currently shown here, so the poll can skip the DOM. */
  let shown = "";

  /** A hidden startup warmup reports readiness once per page after the selected wallpaper produces its first frame. */
  let warmReported = false;

  function signalWarm() {
    if (warmReported) return;
    warmReported = true;
    try {
      window.se?.warm?.();
    } catch {
      /* the last-resort timer in the helper still rests a page that cannot report */
    }
  }

  /** The last look, computed from the settings, so a repaint keeps its crop and filters. */
  let appearance = null;

  /** The frame warming behind the preview, with the wallpaper id it is allowed to announce. */
  let live = null;

  /** Stop the previous video's frame pump and release its decoder. */
  let stopFrames = null;

  /** Battery state from the helper preload; moving wallpapers pause only while the setting also allows it. */
  let onBattery = false;
  let pauseOnBattery = true;
  let syncPlayback = null;
  let wakePoll = null;

  const pausedForBattery = () => onBattery && pauseOnBattery;

  function dropLiveFrame() {
    const current = live;
    live = null;
    if (!current) return;
    const frame = current.frame;
    try {
      if (typeof frame.remove === "function") frame.remove();
      else if (frame.parentNode) frame.parentNode.removeChild(frame);
    } catch {
      /* already detached with the whole layer */
    }
  }

  /** Ask the current live renderer to pause or resume without removing its frame. Hiding the window is handled by
   * the child itself; battery pause is this parent's decision and arrives as a message. */
  function syncLivePlayback() {
    const current = live;
    if (!current) return;
    const target = current.frame.contentWindow;
    if (!target) return;
    target.postMessage({ source: "se-wallpaper-host", status: pausedForBattery() ? "pause" : "resume", id: current.id }, location.origin);
  }

  /** The child announces its first rendered frame, or a later failure. Both have to come from the frame that is
   * warming right now, on our own origin, with the id of the wallpaper we asked for. */
  function onLiveMessage(event) {
    const current = live;
    if (!current || !event || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== "se-wallpaper-live" || data.id !== current.id) return;
    let from = null;
    try {
      from = current.frame.contentWindow;
    } catch {
      return;
    }
    if (!from || event.source !== from) return;
    if (data.status === "ready") {
      current.frame.setAttribute("data-state", "ready");
      signalWarm();
      syncLivePlayback();
    } else if (data.status === "error") {
      // Keep the preview underneath and do not respawn the same failed renderer on every poll.
      dropLiveFrame();
      signalWarm();
    }
  }

  function stopVideoFrames() {
    const stop = stopFrames;
    stopFrames = null;
    syncPlayback = null;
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

  /** Clamp the stored 5–60 whole-frame ceiling here too, so a missing or malformed value still gets 20 fps. */
  function frameRate(value) {
    const n = number(value, DEFAULT_FRAME_FPS);
    return Math.min(MAX_FRAME_FPS, Math.max(MIN_FRAME_FPS, Math.round(n)));
  }

  /** Read a host result, or reject when the route failed or answered outside its `{ ok, result }` envelope.
   * @param {string} url
   * @returns {Promise<any>} */
  async function readResult(url) {
    const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error(url + " → " + response.status);
    const data = await response.json();
    if (!data || data.ok !== true || !data.result || typeof data.result !== "object") throw new Error(url + " → malformed response");
    return data.result;
  }

  /** A stored percentage, whatever the document says. */
  function percent(value, fallback) {
    const n = number(value, fallback);
    return Math.min(MAX_PERCENT, Math.max(0, Math.round(n)));
  }

  /** The window's look, from the three numbers the settings page shows, each exactly the percentage the slider shows
   * with no curve in between (or the window disagrees with the number on screen): blur is the image's own softness
   * (0–40px), frost the tint the panel leaves in front of it, dim the black veil over it. */
  function lookOf(wallpaper) {
    return {
      blur: percent(wallpaper.blur, 0),
      frost: percent(wallpaper.frost, 40),
      dim: percent(wallpaper.dim, 0),
      fps: frameRate(wallpaper.fps),
    };
  }

  const radiusFor = (look) => (look.blur / MAX_PERCENT) * MAX_RADIUS;

  /** A wallpaper chosen here is shown at full strength, cover crop, with only the blur the user asked for.
   * `blur(0px)` is not a no-op to the compositor: it still adds one offscreen pass to this layer, re-run whenever
   * the canvas below changes — so a zero radius is left out entirely and the filter is "none". */
  function wallpaperStyleFor(look) {
    const radius = radiusFor(look);
    return {
      filter: radius > 0 ? "blur(" + radius + "px)" : "none",
      glass: look.frost,
      dim: look.dim,
      fps: frameRate(look.fps),
    };
  }

  function applyAppearance() {
    if (!appearance) return;
    layer.style.filter = appearance.filter;
    const root = document.documentElement;
    if (root && root.style && typeof root.style.setProperty === "function") {
      root.style.setProperty(GLASS_PROPERTY, appearance.glass + "%");
      root.style.setProperty(DIM_PROPERTY, String(appearance.dim / 100));
    }
    const media = layer.querySelector(".se-wallpaper-media");
    if (media) {
      media.style.objectFit = "cover";
    }
  }

  /** Video is painted into the canvas at the configured frame ceiling, anything else is a still. The video element stays in the layer as an
   * invisible source: a detached element still decodes, and this keeps rendering consistent while the canvas gets frames. */
  function playVideo(video) {
    const played = typeof video.play === "function" ? video.play() : null;
    if (played && typeof played.catch === "function") played.catch(() => {});
  }

  function videoFor(entry) {
    const video = document.createElement("video");
    video.className = "se-wallpaper-source";
    video.muted = true;
    video.loop = true;
    video.autoplay = !pausedForBattery();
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
      let stopped = false;
      let held = false;
      const syncBattery = () => {
        if (stopped) return;
        if (pausedForBattery()) {
          if (held) return;
          held = true;
          try {
            video.pause();
          } catch {
            /* a video that is already gone has nothing to pause */
          }
          return;
        }
        if (!held) return;
        held = false;
        if (!document.hidden) playVideo(video);
      };
      stopFrames = () => {
        stopped = true;
        syncPlayback = null;
        try {
          video.pause();
        } catch {
          /* nothing to stop */
        }
      };
      video.className = "se-wallpaper-media";
      video.addEventListener("loadeddata", signalWarm, { once: true });
      video.setAttribute("src", entry.media);
      held = pausedForBattery();
      if (!held) playVideo(video);
      syncPlayback = syncBattery;
      return video;
    }

    let frameHandle = null;
    let frameKind = "";
    let running = false;
    let stopped = false;
    let heldForBattery = pausedForBattery();
    let lastPaintAt = 0;
    let timerPeriod = 0;
    let resizeObserver = null;

    const clock = () => {
      const perf = globalThis.performance;
      return perf && typeof perf.now === "function" ? perf.now() : Date.now();
    };
    const frameBudgetMs = () => 1000 / frameRate(appearance && appearance.fps);
    const deviceScale = () => {
      const value = Number(globalThis.devicePixelRatio);
      return Number.isFinite(value) && value > 1 ? Math.min(value, VIDEO_DPR_MAX) : 1;
    };

    /** The canvas bitmap takes the window's pixels, not the clip's: a 4K clip in a 1080p window copied 8.3M pixels
     * at the frame ceiling, and limiting it to the shown size (and 2× DPR) is a fraction of that. Before layout exists,
     * use the intrinsic size. */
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
      // The bitmap already has the window's aspect ratio: cover the window, cropping the overflow.
      const scale = Math.max(cw / vw, ch / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const dx = (cw - dw) / 2;
      const dy = (ch - dh) / 2;
      try {
        if (typeof context.clearRect === "function") context.clearRect(0, 0, cw, ch);
        context.drawImage(video, 0, 0, vw, vh, dx, dy, dw, dh);
        signalWarm();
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
      timerPeriod = 0;
    }

    /** Draw once per video frame, capped at the configured fps. requestVideoFrameCallback is the crucial half: a paused, hidden or
     * finished clip produces no callback and the window does nothing at all, so rAF and setInterval are only the fallback
     * for engines that lack it. */
    function tick(now) {
      if (!running || stopped) return;
      const at = Number(now);
      const stamp = Number.isFinite(at) ? at : clock();
      const budget = frameBudgetMs();
      if (frameKind === "timer") {
        // setInterval is its own budget; a new ceiling takes effect by replacing an interval of the old length.
        lastPaintAt = stamp;
        paint();
        if (timerPeriod !== budget) {
          clearInterval(frameHandle);
          frameHandle = null;
          timerPeriod = 0;
          schedule();
        }
        return;
      }
      // These two schedulers tick at display or decode rate and drop frames themselves.
      if (lastPaintAt === 0 || stamp - lastPaintAt >= budget - 1) {
        lastPaintAt = stamp;
        paint();
      }
      schedule();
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
      timerPeriod = frameBudgetMs();
      frameHandle = setInterval(() => tick(clock()), timerPeriod);
    }

    function start() {
      if (running || stopped || document.hidden) return;
      if (pausedForBattery()) {
        heldForBattery = true;
        paint();
        return;
      }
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
      if (pausedForBattery()) {
        heldForBattery = true;
        paint();
        return;
      }
      playVideo(video);
      start();
    }

    function syncBattery() {
      if (stopped) return;
      if (pausedForBattery()) {
        if (heldForBattery) return;
        heldForBattery = true;
        stopPump();
        try {
          video.pause();
        } catch {
          /* a video that is already gone has nothing to pause */
        }
        if (!document.hidden) paint();
        return;
      }
      if (!heldForBattery) return;
      heldForBattery = false;
      if (document.hidden) return;
      playVideo(video);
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
    syncPlayback = syncBattery;
    if (!pausedForBattery()) playVideo(video);
    return [video, canvas];
  }

  function elementFor(entry) {
    if (entry.type === "video" && entry.media) return videoFor(entry);
    const still = entry.media;
    if (!still) return null;
    const image = document.createElement("img");
    image.className = "se-wallpaper-media";
    image.addEventListener("load", signalWarm, { once: true });
    image.setAttribute("src", still);
    image.setAttribute("alt", "");
    return image;
  }

  function clear() {
    stopVideoFrames();
    dropLiveFrame();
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
    dropLiveFrame();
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
  async function showOwn(look, data) {
    const file = data && data.file ? data.file : null;
    if (!file || typeof file.file !== "string" || !file.file) {
      clear();
      return;
    }
    const stamp = String(file.modified || "") + "-" + String(file.bytes || "");
    const url = MEDIA_URL + "?v=" + encodeURIComponent(stamp);
    const type = typeof file.type === "string" && file.type.indexOf("video/") === 0 ? "video" : "image";
    appearance = wallpaperStyleFor(look);
    const key = "own|" + type + "|" + url;
    if (key !== shown) {
      shown = key;
      show({ type, media: url });
      return;
    }
    applyAppearance();
  }

  /** Paint one Wallpaper Engine choice: the still preview stays underneath, and when the host supplies `live` the
   * optional WebWallGL frame covers it while the runtime renders the page or scene. Removing the frame (another
   * wallpaper, engine master switch off) tears the renderer down with its document. */
  function showLive(entry) {
    stopVideoFrames();
    dropLiveFrame();
    const poster = document.createElement("img");
    poster.className = "se-wallpaper-media";
    poster.setAttribute("src", entry.media);
    poster.setAttribute("alt", "");
    poster.setAttribute("draggable", "false");
    const frame = document.createElement("iframe");
    frame.className = "se-wallpaper-media se-wallpaper-live";
    frame.setAttribute("data-state", "warming");
    frame.setAttribute("title", typeof entry.title === "string" ? entry.title : "");
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("scrolling", "no");
    frame.setAttribute("allow", "autoplay; fullscreen");
    // The renderer starts behind the still preview; only its ready announcement reveals it. The iframe stays
    // attached and at full size while warming (opacity, not display/visibility) so it really builds its first frame.
    live = { frame, id: typeof entry.id === "string" ? entry.id : "" };
    frame.setAttribute("src", entry.live);
    layer.replaceChildren(poster, frame);
    if (!layer.parentNode) document.body.insertBefore(layer, document.body.firstChild);
    document.documentElement.setAttribute("data-se-wallpaper", entry.kind === "web" ? "web" : "scene");
    applyAppearance();
  }

  function showEngine(look, entry) {
    if (!entry || typeof entry.media !== "string" || !entry.media) {
      clear();
      return;
    }
    if (typeof entry.live === "string" && entry.live !== "") {
      appearance = wallpaperStyleFor(look);
      const liveKey = "live|" + entry.live + "|" + entry.media;
      if (liveKey !== shown) {
        shown = liveKey;
        showLive(entry);
      } else {
        applyAppearance();
      }
      syncLivePlayback();
      return;
    }
    const type = entry.type === "video" ? "video" : "image";
    const url = entry.media;
    appearance = wallpaperStyleFor(look);
    const key = "engine|" + type + "|" + url;
    if (key !== shown) {
      shown = key;
      show({ type, media: url });
      return;
    }
    applyAppearance();
  }

  async function tick() {
    // Hidden is no reason to skip: "beautify off" has to land the moment the window reads it, and the window sits
    // behind the settings page exactly while the user flips that switch.
    const { settings } = await readResult(SETTINGS_URL);
    const wallpaper = settings && settings.wallpaper ? settings.wallpaper : {};
    pauseOnBattery = wallpaper.pauseOnBattery !== false;
    if (wallpaper.enabled === false) {
      clear();
      return;
    }
    const look = lookOf(wallpaper);
    const hasCustom = typeof wallpaper.custom === "string" && wallpaper.custom !== "";
    if (wallpaper.mode === "custom") {
      if (!hasCustom) {
        clear();
        return;
      }
      const data = await readResult(WALLPAPER_URL);
      await showOwn(look, data);
      syncPlayback?.();
      return;
    }
    // Wallpaper Engine is one opt-in for the whole source. Off, the window draws no engine wallpaper and does
    // not even ask the host to resolve one; the uploaded custom wallpaper above is unaffected.
    if (wallpaper.engineEnabled !== true) {
      clear();
      return;
    }
    const { mode, engine } = await readResult(WALLPAPER_URL);
    showEngine(look, mode === "engine" ? engine : null);
    syncPlayback?.();
  }

  function setBattery(next) {
    const value = next === true;
    if (value === onBattery) return;
    onBattery = value;
    syncPlayback?.();
    syncLivePlayback();
    wakePoll?.();
  }

  function start() {
    if (disabled) return;
    window.addEventListener("message", onLiveMessage);
    const run = () => {
      if (polling) return;
      polling = true;
      tick().catch(() => {
        // A window that outlives the host has nothing to show, and no layer is the correct picture then.
        clear();
      }).finally(() => {
        polling = false;
      });
    };
    let polling = false;
    wakePoll = run;
    try {
      window.se?.power?.(setBattery);
    } catch {
      /* no battery bridge: the wallpaper keeps playing as it would on AC power */
    }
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
