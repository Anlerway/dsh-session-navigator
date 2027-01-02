    // ── HTTP ───────────────────────────────────────────────────────────────
    async function apiGet(path, init) {
      const response = await fetch(API + path, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
        ...init,
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        throw new Error(`HTTP ${response.status}`);
      }
      if (!payload || payload.ok !== true) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`);
      }
      return payload.result;
    }

    /** A mutating request: same envelope unwrap, but a failure carries the host's error code, so the panel can
     * tell "conflict, reload" from "bad input"; every write cites its store's revision via `If-Match`.
     * @param {string} method
     * @param {string} path
     * @param {any} [body]
     * @param {{ ifMatch?: boolean, keepalive?: boolean }} [options] */
    async function apiSend(method, path, body, options = {}) {
      /** @type {Record<string, string>} */
      const headers = { accept: "application/json", "content-type": "application/json; charset=utf-8" };
      const revision = options.ifMatch === false ? null : revisionOf(path);
      if (revision !== null) headers["if-match"] = `"${revision}"`;
      const response = await fetch(API + path, {
        method,
        credentials: "same-origin",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // A small preference write may outlive the click that started it (closing the panel/tab). Other
        // callers keep the default, so a large import is never refused for exceeding the keepalive cap.
        ...(options.keepalive === true ? { keepalive: true } : {}),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        throw new Error(`HTTP ${response.status}`);
      }
      if (!payload || payload.ok !== true) {
        const error = new Error(payload?.error ?? `HTTP ${response.status}`);
        error.code = payload?.code ?? "bad-request";
        throw error;
      }
      // The answer carries the counter it wrote, so this panel never cites a revision it has left behind.
      const store = storeOf(path);
      const written = payload.result?.revision;
      if (store && Number.isFinite(written)) revisions[store] = written;
      // The peer document holds a snapshot of the same library and cannot hear about this write; telling it to
      // re-read is the whole cost of two windows on one truth. The channel is per-origin and a window in its own
      // process group only reaches a second DSH page, so the bridge command is the hop that survives the process
      // boundary — a no-op in the panel, which pulls for itself. `needsDsh` asks the peer for the half this
      // document cannot do: a window with no host context cannot refresh DSH's session list.
      if (method !== "GET" && method !== "HEAD") {
        // A delete travels as its own ids: the document that owns DSH's list applies DSH's removal frame for
        // each one instead of re-pulling a baseline, which would drop rows the answer does not name.
        const removed = removedIdsOf(path, body, payload?.result);
        publishPeer({ kind: "refresh", path, needsDsh: removed.length === 0 && !canRefreshDsh(), removed });
        // Only a detached window needs the bridge: the panel refreshes DSH directly.
        if (windowHost()) void sendBridgeCommand("refresh", removed.length > 0 ? { removed } : {});
      }
      return payload.result;
    }

    // ── Formatting ─────────────────────────────────────────────────────────
    const DATE_SHORT = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    const DATE_FULL = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    const NUMBER = new Intl.NumberFormat("zh-CN");

    /** How a row spells a date and a size (`settings.dateFormat` / `settings.sizeUnit`). The formatters below
     * are called from rows that receive no display props, so the choice is *mutated in place* by the panel on
     * every render: one call reads the current value without a prop through a dozen components. */
    const panelFormat = { date: "date", size: "auto" };

    /** Languages that keep the number and its unit word apart, by orthography: zh / ja / ko run them together,
     * Latin-script languages and Russian do not; a language added to assets/i18n picks a side. */
    const SPACED_UNIT_LANGS = new Set(["en", "de", "fr", "es", "ru", "pt"]);

    // Elapsed time as one number and one unit word. `Intl.RelativeTimeFormat` cannot render this column: its
    // `numeric: "auto"` names the day (yesterday, last month) instead of counting it, so the number is assembled
    // here and the unit word is looked up like every other label.
    function relativeText(value, unit) {
      const word = unit === "minute" ? T("format.min") : unit === "hour" ? T("format.hr") : T("format.day");
      const count = String(Math.max(1, Math.round(Math.abs(value))));
      return SPACED_UNIT_LANGS.has(panelLang) ? count + " " + word : count + word;
    }

    function padTwo(value) {
      return String(value).padStart(2, "0");
    }

    /** `1.2 MB` — empty string when the size is unknown (cache-only rows). */
    function formatSize(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return "";
      // Fixed KB — one unit per column: "18734 KB" reads worse than "18.3 MB", but compares at a glance.
      if (panelFormat.size === "kb") {
        const kb = bytes / 1024;
        return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
      }
      const units = ["B", "KB", "MB", "GB", "TB"];
      let value = bytes;
      let unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
      }
      return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
    }

    /** `10-18 06:55`, or `2025-10-18 06:55` outside the current year. */
    function formatDate(epochMs, now) {
      if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
      const date = new Date(epochMs);
      const sameYear = new Date(now).getFullYear() === date.getFullYear();
      const text = sameYear ? DATE_SHORT.format(date) : DATE_FULL.format(date);
      return text.replace(/\//g, "-");
    }

    /** Three rungs and no more: minute — hour — day, then day stays, so a two-year-old session reads 730 days
     * rather than 2 years; anything under a minute says 1 minute, because "0 minutes" looks broken. */
    function formatRelative(epochMs, now) {
      if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
      const minutes = Math.max(1, Math.round((now - epochMs) / 60000));
      if (minutes < 60) return relativeText(minutes, "minute");
      const hours = Math.max(1, Math.round(minutes / 60));
      if (hours < 24) return relativeText(hours, "hour");
      return relativeText(Math.max(1, Math.round(hours / 24)), "day");
    }

    /** A timestamp as `settings.dateFormat` asked for it: every surface that prints a session time goes through
     * this one call, so the list column and the detail rows cannot drift apart. */
    function formatWhen(epochMs, now) {
      return panelFormat.date === "relative" ? formatRelative(epochMs, now) : formatDate(epochMs, now);
    }

    function formatCount(value) {
      return Number.isFinite(value) ? NUMBER.format(value) : "0";
    }

    function formatCompact(value) {
      if (!Number.isFinite(value) || value <= 0) return "—";
      if (value < 1000) return String(value);
      if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
      return `${(value / 1_000_000).toFixed(1)}M`;
    }

    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return "—";
      if (ms < 1000) return `${Math.round(ms)} ms`;
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
      const minutes = Math.floor(ms / 60_000);
      const seconds = Math.round((ms % 60_000) / 1000);
      return `${minutes}m ${padTwo(seconds)}s`;
    }

    // ── Icons ──────────────────────────────────────────────────────────────
    // Lifted from the prototype's icon table: 16x16, 1.3px stroke, round caps. Static local data, never input.
    const ICONS = {
      back: '<path d="M10 3L5 8l5 5"/>',
      fwd: '<path d="M6 3l5 5-5 5"/>',
      up: '<path d="M8 12.5V4M4 7.5l4-4 4 4"/>',
      refresh: '<path d="M13.1 8a5.1 5.1 0 1 1-1.6-3.7"/><path class="accent" d="M13.1 2.6v2.9h-2.9"/>',
      search: '<circle cx="7" cy="7" r="4.4"/><path d="M10.4 10.4L13.6 13.6"/>',
      home: '<path d="M2.5 7.6L8 3l5.5 4.6V13h-4v-3h-3v3h-4z"/>',
      star: '<path class="accent" d="M8 2.4l1.79 3.63 4 .58-2.9 2.83.69 3.99L8 11.55l-3.58 1.88.69-3.99L2.21 6.61l4-.58z"/>',
      todo: '<rect x="2.4" y="3.3" width="11.2" height="9.4" rx="2.4"/><path class="accent" d="M5.2 8.1l1.85 1.85 3.75-3.75"/>',
      folder: '<path class="accent" d="M2.4 6.3V4.4h4.1l1.5 1.9"/><path d="M8 6.3h6V13H2.4V6.3"/>',
      // New folder (newFolder): the host's own folder artwork (ui-primitives artwork.ts:88) with the verb as an
      // accent plus on the body — one outline language across the three header buttons.
      folderplus: '<path d="M1.5 3.11v9.78c0 .55.45 1 1 1h11c.55 0 1-.45 1-1V5.04c0-.55-.45-1-1-1H8.38c-.24 0-.48-.09-.66-.25L6.1 2.36a.997.997 0 0 0-.66-.25H2.5c-.55 0-1 .45-1 1z"/><path d="M3.64 7.67h8.73"/><path class="accent" d="M8 9.4v3.2M6.4 11h3.2"/>',
      monitor: '<rect x="2" y="3.4" width="12" height="7.2" rx="1"/><path d="M6 13h4M8 10.6V13"/>',
      // New workspace / new session carry the same shape as new folder: the outline is the kind of thing being
      // made, the accent is the verb — a bare plus said only "something new" and made the three header buttons
      // read alike. New workspace has no host original (the official table has no monitor), so it is drawn in
      // the same language: 16px box, 1.3px round strokes, screen and stand in currentColor, plus in the accent.
      monitorplus: '<rect x="1.5" y="2.6" width="13" height="8.2" rx="1.6"/><path d="M6.4 13.1h3.2M8 10.8v2.3"/><path class="accent" d="M8 5.3v3M6.5 6.8h3"/>',
      chat: '<path d="M2.6 3.6h10.8v6.9H7.1L4.2 13v-2.5H2.6z"/>',
      // New session is new-chat-outline verbatim (artwork.ts:28): the bubble and the centred plus are the
      // official pair, so only the stroke tone is ours.
      chatplus: '<path d="M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337"/><path class="accent" d="M8 5V11"/><path class="accent" d="M5 8H11"/>',
      // Delete keeps one tone: a red command already says what it does, and a blue lid on a grey bin split the
      // glyph into two ideas.
      trash: '<path d="M4.4 5.3l.6 7.4a1.7 1.7 0 0 0 1.7 1.6h2.6a1.7 1.7 0 0 0 1.7-1.6l.6-7.4"/><path d="M2.9 5.3h10.2M6.3 5.3V3.3h3.4v2"/>',
      archive: '<rect x="2.4" y="3.2" width="11.2" height="3" rx="1.2"/><path d="M3.7 6.2V13h8.6V6.2"/><path class="accent" d="M6.4 9.3h3.2"/>',
      restore: '<rect x="2.4" y="8.5" width="11.2" height="4.6" rx="1.7"/><path class="accent" d="M8 2.5v4.6M5.9 5.1L8 7.2l2.1-2.1"/>',
      pin: '<path d="M5.9 2.4h4.2l-.5 4 1.9 2v.9H4.5v-.9l1.9-2z"/><path class="accent" d="M8 9.3v4.2"/>',
      // Quick access: a bookmark strip, not a pin — the glyph has to read differently at 14px, or the two
      // commands look like the same one spelled twice.
  quick: '<path class="accent" d="M9.5 1.9L4.1 8.7h2.9l-.6 3.8 4.7-6.6H8.5z"/>',
      plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
      pencil: '<path d="M11.1 2.5l2.4 2.4-7.7 7.7-3.1.7.7-3.1z"/><path class="accent" d="M9.5 4.1l2.4 2.4"/>',
      // Cut / copy / paste / rename are drawn in two tones: the outline that says *what* the command works on is
      // currentColor, the accent marks the part that says *which* one it does. Both follow the palette, so
      // nothing here hardcodes the blue.
      cut: '<g class="accent"><circle cx="3.9" cy="12.3" r="2.1"/><circle cx="12.1" cy="12.3" r="2.1"/></g><path d="M5.8 10.9L11.6 2.3M10.2 10.9L4.4 2.3"/>',
      // A sheet behind, a sheet in front: the front one is the copy about to be made, so it carries the accent
      // and the sheet behind is cut where it disappears underneath.
      copy: '<path d="M11 11.9A2.2 2.2 0 0 1 8.8 14H3.2A2.2 2.2 0 0 1 1 11.8V5.2A2.2 2.2 0 0 1 3.2 3H5.6"/><rect class="accent" x="5.6" y="1" width="9.2" height="11.4" rx="2.4"/>',
      paste: '<path d="M3.9 2.5H5.4M9.7 2.5h.9A2.4 2.4 0 0 1 13 4.9V5.4"/><path d="M5.4 2.5H3.9A2.4 2.4 0 0 0 1.5 4.9V12.2A2.4 2.4 0 0 0 3.9 14.6H6.3"/><rect x="5.5" y="1" width="4.2" height="2.9" rx="1.2"/><rect class="accent" x="6.3" y="5.5" width="7.8" height="9.9" rx="2.2"/>',
      // Rename: a field with the letter in it and a caret beside it — the old pencil said "edit", which is what
      // F2 does to a note, not to a name.
      rename: '<rect x="1.2" y="2.6" width="11.6" height="10.8" rx="2.6"/><path class="accent" d="M3.2 10.5L5.6 4.2l2.4 6.3M4.2 8.4h2.8"/><path class="accent" d="M10.9 1.2v13.6M9.4 1.2h3M9.4 14.8h3"/>',
      sort: '<path d="M4.6 3.2v9.5M2.5 10.6l2.1 2.1 2.1-2.1"/><path class="accent" d="M11.4 12.8V3.4M9.3 5.4l2.1-2.1 2.1 2.1"/>',
      grid: '<rect class="accent" x="2.4" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="9" width="4.6" height="4.6" rx="1.2"/>',
      list: '<path d="M3 4h10M3 8h10M3 12h10"/>',
      details: '<rect x="2.4" y="3.2" width="11.2" height="9.6" rx="2.2"/><path class="accent" d="M2.4 6.6h11.2"/><path d="M9.4 6.6v6.2"/>',
      // Float / dock: the same frame twice, once with the pane as a card laid over it and once with the pane
      // filling its right edge — the two states of the toggle, drawn as states rather than arrows between them.
      float: '<rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.8"/><rect class="accent" x="5.6" y="6.2" width="7.4" height="6" rx="1.2"/>',
      dock: '<rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.8"/><path class="accent" d="M9.7 2.4v11.2"/>',
      more: '<circle cx="3.4" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8" r="1.15" fill="currentColor" stroke="none"/>',
      check: '<path d="M3.2 8.4l3.1 3.1 6.5-6.6"/>',
      x: '<path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/>',
      minus: '<path d="M4 8h8"/>',
      chevdown: '<path d="M4.5 6.2L8 9.7l3.5-3.5"/>',
      chevright: '<path d="M6.2 4.5L9.7 8l-3.5 3.5"/>',
      external: '<path d="M12.6 9.4V13a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 13V5.2a1.4 1.4 0 0 1 1.4-1.4H7"/><path class="accent" d="M9.4 1.9h4.7v4.7M13.8 2.2L8.5 7.5"/>',
      // Maximise / restore: one frame to fill the workspace, two to give it back. The button shows the state
      // it switches to, the way the float/dock toggle does, so its face is also its caption.
      maximize: '<rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.6"/>',
      unmaximize: '<rect x="2.6" y="5.6" width="7.8" height="7.8" rx="1.4"/><path class="accent" d="M5.4 2.6h6.4a1.6 1.6 0 0 1 1.6 1.6v6.4"/>',
      tag: '<path d="M2.6 8.2V3.1h5.1l5.7 5.7-5.1 5.1z"/><circle class="accent" cx="5.4" cy="5.8" r="1"/>',
      settings: '<path d="M8 1.9v1.7M8 12.4v1.7M14.1 8h-1.7M3.6 8H1.9M12.3 3.7l-1.2 1.2M4.9 11.1l-1.2 1.2M12.3 12.3l-1.2-1.2M4.9 4.9L3.7 3.7"/><circle class="accent" cx="8" cy="8" r="2.2"/>',
      // Fork is not copy: a copy is a second identical file, a fork is a branch that continues from a point.
      // The git-branch glyph says that at a glance, where reusing the copy icon made the two commands look alike.
      branch: '<circle cx="4.6" cy="3.6" r="1.5"/><circle cx="4.6" cy="12.4" r="1.5"/><path d="M4.6 5.1v5.8"/><circle class="accent" cx="11.4" cy="6.2" r="1.5"/><path class="accent" d="M9.9 6.9c-.6 2.1-2.1 3-3.7 3.3"/>',
      // Shortcut shares the "open externally" glyph on purpose: both mean "this row points somewhere else", and
      // a shortcut row in the tree is exactly that. Spelled out rather than aliased so the icon table stays a
      // flat literal (tools read it as data).
      shortcut: '<path d="M12.6 9.4V13a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 13V5.2a1.4 1.4 0 0 1 1.4-1.4H7"/><path class="accent" d="M9.4 1.9h4.7v4.7M13.8 2.2L8.5 7.5"/>',
      // Locate: crosshair in frame, used by "reveal in file manager".
      locate: '<path d="M3 6.2V3.4h2.8M10.2 3.4H13v2.8M13 9.8v2.8h-2.8M5.8 12.6H3V9.8"/><circle class="accent" cx="8" cy="8" r="2"/>',
      // Export: an arrow out of a page.
      download: '<path d="M2.8 12.8h10.4"/><path class="accent" d="M8 2.8v6.4M5.4 6.6L8 9.2l2.6-2.6"/>',
      // Shortcut containers (favorites / todos) in the tree rail.
      // Search scope: a funnel — the search box has no room for the word, and a funnel is the one glyph that
      // reads as "narrow what this looks at" at 13px.
      filter: '<path d="M2.7 3.5h10.6L9.2 8.2v4.1L6.8 13.7V8.2z"/>',
      // AI summary: a sparkle — the one glyph that reads as "a model wrote this" without drawing a robot, and
      // it stays legible at 14px.
      spark: '<path d="M7.1 2.2l1.3 3 3 1.3-3 1.3-1.3 3-1.3-3-3-1.3 3-1.3z"/><path class="accent" d="M12.1 9.9l.55 1.25 1.25.55-1.25.55-.55 1.25-.55-1.25-1.25-.55 1.25-.55z"/>',
    };

    function Icon({ name, size = 16, className, marker }) {
      const markup = ICONS[name];
      if (!markup) return null;
      return h("svg", {
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.3,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        className,
        "data-se-native-menu-own": marker,
        "aria-hidden": "true",
        dangerouslySetInnerHTML: { __html: markup },
      });
    }

    // ── Panel copy ─────────────────────────────────────────────────────────
    // Every label the panel and the detached window draw goes through T(). The lookup key is a semantic English
    // id (area.name) shared by all ten panel tables; each table holds that language's own text. A key missing
    // from every table falls back to the id itself, so a missing row shows an ASCII identifier rather than a
    // sentence in the wrong language. The settings page keeps named DSH dictionary keys (ZH / EN at the end of
    // this file).
    let panelLang = "zh";

    // `settings.uiLang` — the language picked for this plugin alone. "" follows DSH, which is what every surface
    // did before the setting existed; a detached window has no settings page of its own, so its copy of the
    // choice travels through uiLang() and the launch route.
    let uiLangOverride = "";

    /** Take the saved `settings.uiLang` out of a settings document: called wherever a payload lands, so labels
     * repaint on that render; empty or unknown clears the override. @param {any} settings
     * @returns {string} the code now in force, "" when following DSH */
    function applyUiLang(settings) {
      uiLangOverride = normalizeLang(settings?.ui?.lang);
      if (uiLangOverride) panelLang = uiLangOverride;
      return uiLangOverride;
    }

    /** Which language a surface that cannot ask DSH itself should draw in: a detached window has no view of
     * DSH's locale, so the bound translator's `langCode` says. Normalized, never compared to "en".
     * @returns {string} one of LANGS */
    function uiLang() {
      // The plugin's own choice outranks DSH's: picking ja for the explorer wants a Japanese detached window
      // even while DSH speaks zh.
      if (uiLangOverride) return uiLangOverride;
      try {
        const bound = hostCtx?.locale?.bind?.(NS);
        if (typeof bound === "function") {
          const lang = normalizeLang(bound("langCode"));
          if (lang) return lang;
        }
      } catch {
        /* a host without a locale service */
      }
      return normalizeLang(panelLang) || "zh";
    }

    /** The language the update notes (`settings.updateNotes`) should be read in: the host only runs routes and
     * cannot see which language DSH draws in, so the page says — `uiLang()` minus its Chinese default.
     * @param {(key: string) => string} [t] the translator in scope
     * @returns {string} one of LANGS, or "" */
    function notesLang(t) {
      // A saved `settings.uiLang` outranks DSH's, exactly as it does for the labels.
      if (uiLangOverride) return uiLangOverride;
      return normalizeLang(typeof t === "function" ? t("langCode") : "");
    }

    /** `GET /release-notes`, naming the interface language when it is known. */
    function notesPath(t) {
      const lang = notesLang(t);
      return lang ? "/release-notes?lang=" + encodeURIComponent(lang) : "/release-notes";
    }

    /** The language the *summariser* is asked to write in, not the UI language: the Host branches two ways
     * (zh or en) in src/host/summarize.js, so every non-Chinese table sets aiLang to "en".
     * @returns {"zh" | "en"} */
    function aiLang() {
      // Same precedence as the labels: the summary reads in the language the user chose for this panel.
      if (uiLangOverride) {
        const picked = DICTS[uiLangOverride]?.settings;
        return picked && picked.aiLang === "zh" ? "zh" : "en";
      }
      try {
        const bound = hostCtx?.locale?.bind?.(NS);
        if (typeof bound === "function") {
          const value = bound("aiLang");
          if (value === "zh" || value === "en") return value;
        }
      } catch {
        /* a host without a locale service */
      }
      const table = DICTS[panelLang]?.settings;
      return table && table.aiLang === "zh" ? "zh" : "en";
    }

    function T(key, params) {
      // Every language reads its own table, English included; a key a table has not caught up with falls back
      // to the English table, then to the key itself. Keys are semantic ids (area.name), so a bare key is an
      // ASCII identifier rather than a sentence in the wrong language.
      const own = panelTable(panelLang);
      const english = panelDict();
      let text = (own && own[key]) ?? (english && english[key]) ?? key;
      if (params) {
        text = text.replace(/\{(\w+)\}/g, (whole, name) => {
          const value = params[name];
          return value === undefined || value === null ? whole : String(value);
        });
      }
      return text;
    }

    /** The settings dictionary, asked from a surface that is not the settings page: the panel draws the Electron
     * installer, whose copy exists in all ten languages under named `setComp*` keys, so the dialog reuses it.
     * @param {string} key
     * @param {Record<string, unknown>} [params]
     * @returns {string} */
    function ST(key, params) {
      const lang = uiLang();
      const own = DICTS[lang]?.settings;
      const english = lang === "zh" ? null : EN;
      let text = (own && own[key]) ?? (english && english[key]) ?? ZH?.[key] ?? key;
      if (params) {
        text = text.replace(/\{(\w+)\}/g, (whole, name) => {
          const value = params[name];
          return value === undefined || value === null ? whole : String(value);
        });
      }
      return text;
    }

    // ── mutation report copy ─────────────────────────────────────────────
    // Pure so the panel and the tests use the same sentence for the same host report. The hook only adds the
    // clipboard side effect. Unknown host text passes through unchanged.
    /** @param {any} error @param {(key: string, params?: any[]) => string} t @returns {string} */
    function mutationErrorText(error, t) {
      const code = String(error?.code ?? "");
      const raw = String(error?.message ?? error ?? "").trim();
      if (code === "session-active") return t("mutations.sessionStillGeneratingReplyCannotMovedDeleted");
      if (code === "subagent-unsupported") return t("mutations.pickParentSession");
      if (code === "target-exists") return t("mutations.sessionNameAlreadyNothingOverwritten");
      if (code === "workspace-not-found") return t("mutations.workspaceGoneFolderLongerExists");
      if (code === "session-not-found") return t("mutations.sessionExistPurged");
      if (code === "node-not-found") return t("mutations.placeGoneRefreshTry");
      if (code === "revision-conflict") return t("mutations.anotherWindowChangedDataReloadedPleaseTry");
      if (code === "workspace-path-mismatch") return t("mutations.workspaceStoredPathLongerMatchesFolderDisk");
      if (code === "official-delete-pending" || code === "official-delete-unconfirmed") return t("mutations.officialDeletionUnconfirmedBackupRestorable");
      if (code === "official-delete-failed") return t("mutations.officialDeletionFailedBackupKept");
      if (code === "official-delete-journal") return t("mutations.officialDeletionReceiptNotRecordedBackupKept");
      if (code === "official-backup-delete-failed") return t("mutations.officialDeletionConfirmedBackupRemains");
      if (!raw) return t("mutations.actionFailedPleaseTry");
      return raw;
    }

    /** Session-addressed errors from /trash, /restore or /purge; a report without them is not a failure. */
    /** @param {string} verb @param {any} payload @param {(error: any) => string} describe @param {(key: string, params?: any[]) => string} t @returns {string | null} */
    function binFailureText(verb, payload, describe, t) {
      const errors = Array.isArray(payload?.errors) ? payload.errors.filter((entry) => entry?.sessionId) : [];
      if (errors.length === 0) return null;
      return t("mutations.failedSessionS", [errors.length, verb, describe(errors[0])]);
    }

    /** A partial purge names the failed sessions first, then the plugin records that could not be cleaned. */
    /** @param {string} verb @param {any} payload @param {(error: any) => string} describe @param {(key: string, params?: any[]) => string} t @returns {string | null} */
    function purgeFailureText(verb, payload, describe, t) {
      const failure = binFailureText(verb, payload, describe, t);
      if (!failure) return null;
      const recordsError = String(payload?.recordsError ?? "").trim();
      return recordsError ? failure + " " + t("mutations.recordsCleanupFailed", [recordsError]) : failure;
    }

    /** A purge can remove sessions yet leave plugin records behind. Only a wholly official batch gets the DSH wording. */
    /** @param {string} done @param {string} officialDone @param {any} payload @param {(key: string, params?: any[]) => string} t @returns {string} */
    function purgeSuccessText(done, officialDone, payload, t) {
      const removed = Array.isArray(payload?.purged) ? payload.purged.length : 0;
      const official = Array.isArray(payload?.official) ? payload.official.length : 0;
      const text = official > 0 && official === removed ? officialDone : done;
      const recordsError = String(payload?.recordsError ?? "").trim();
      return recordsError ? text + " " + t("mutations.recordsCleanupFailed", [recordsError]) : text;
    }
