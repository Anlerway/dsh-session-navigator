    /** Copies text and reports whether it landed: `navigator.clipboard` needs a secure context and a
     * granted permission, so a hidden textarea is the fallback; false rather than throwing, and the
     * caller shows the path instead.
     * @param {string} text
     * @returns {Promise<boolean>} */
    async function copyText(text) {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // Fall through to the textarea path.
      }
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "-1000px";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        return copied === true;
      } catch {
        return false;
      }
    }

    /** The full text of the last failure shown: the bar draws the one sentence the user acts on, the
     * technical half — the registry's own line, both paths in it — is kept here to be copied. Module
     * scope because the surfaces that draw an error share no component tree. @type {string} */
    let lastErrorLog = "";

    /** The copyable log line: `code: message`, or whichever half exists.
     * @param {any} error
     * @returns {string} */
    function errorLogOf(error) {
      const code = String(error?.code ?? "").trim();
      const message = String(error?.message ?? error ?? "").trim();
      if (!code) return message;
      return message ? `${code}: ${message}` : code;
    }

    /** One clamped line for the 28px bar; the full sentence stays one click away in the copy button and
     * the tooltip.
     * @param {string} text
     * @returns {string} */
    function clampErrorText(text) {
      const clean = String(text ?? "").replace(/\s+/g, " ").trim();
      const LIMIT = 120;
      return clean.length > LIMIT ? clean.slice(0, LIMIT - 1) + "…" : clean;
    }

    const API = "/session-navigator/api";
    const NS = "session-navigator";
    const CSS_ID = "dsh-session-navigator/panel";

    // Which build is running: the host prepends `__SE_BUILD__` when it serves this file (see
    // `serveClientModule`), so a copy from before an update keeps the old stamp; comparing it with
    // `GET /version` is the only way the page can tell it is stale, which otherwise looks like a bug.
    const CLIENT_BUILD = typeof globalThis.__SE_BUILD__ === "string" ? globalThis.__SE_BUILD__ : "";

    // The tokens the detached window needs from the live theme, kept in step with src/host/theme.js by
    // construction: the host filters against the same list, so a token missing there is dropped on the
    // way through rather than half-applied.
    const THEME_TOKENS = Object.freeze([
      "--dsw-alias-bg-layer-1",
      "--dsw-alias-bg-layer-2",
      "--dsw-alias-bg-layer-3",
      "--dsw-alias-label-primary",
      "--dsw-alias-label-secondary",
      "--dsw-alias-label-tertiary",
      "--dsw-alias-border-l1",
      "--dsw-alias-border-l2",
      "--dsw-alias-state-business-primary",
      "--dsw-alias-brand-primary",
      "--dsw-alias-state-error-primary",
      "--dsw-alias-interactive-bg-hover",
      "--dsw-alias-state-success-primary",
      "--dsw-alias-state-warning-primary",
    ]);
    const LAYOUT_KEY = "dsh-session-navigator/layout.v1";

    // Layout memory: closing the panel unmounts every component, so pane widths, active scope and
    // collapsed branches go to localStorage and the panel reopens where it was left. Every read is
    // defensive — a corrupt or half-written entry must never stop the panel from opening.
    function readLayout() {
      try {
        const raw = window.localStorage.getItem(LAYOUT_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }

    function mergeLayout(patch) {
      try {
        const next = { ...readLayout(), ...patch };
        window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      } catch {
        /* storage disabled — the panel still works, it just forgets */
      }
    }

    // Which version's release notes were shown lives on the host (src/host/notes-seen.js) and arrives as
    // `seen` on /release-notes — not in localStorage, which a fresh port partitions by origin, so a
    // record from one port is invisible under the next and the notice fires every start.

    /** `announce` when nothing (or another version) is recorded — a first install is exactly that case —
     * `idle` once this version was delivered or when there is no version.
     * @param {string} version
     * @param {string} seen
     * @returns {"announce" | "idle"} */
    function notesDecision(version, seen) {
      const current = String(version ?? "");
      if (!current) return "idle";
      return String(seen ?? "") === current ? "idle" : "announce";
    }

    // The release-notes layer's state, at module scope because DSH may remount the sidebar entry at will
    // and a notice the user closed must not come back on the next render; `open` feeds the keyboard guard.
    const notesLayer = { open: false, asked: false };

    // A modal over the window before the user has seen it reads as the app failing to start: DSH's first
    // paint, the sidebar and this entry all land in the first second.
    const NOTES_DELAY_MS = 3000;

    // A fresh install gets both: the onboarding tour asks first, the notes then announce the install. This
    // is only the deadline for a settings read that never answers — without it a broken document would
    // silence the notes forever.
    const GUIDE_HANDOFF_MS = 10000;

    /** How often the notes peek at the tour while it is still deciding. */
    const GUIDE_POLL_MS = 400;

    // One frozen empty array for defaulted list props: a fresh `[]` per render would break memo deps.
    const EMPTY_LIST = Object.freeze([]);
    // The same for the folded-band set, which ListPane reads on every render.
    const EMPTY_BANDS = Object.freeze(new Set());
    /** Fallback translator outside the panel's provider; module scope so `t` keeps one identity, or every
     * `useCallback` that depends on it changes each render. */
    const identityT = (key) => key;


    // Frame presets for the native Modal (`frameSizeOf`), at module scope so a render allocates no table;
    // named apart from FIXED so `FIXED.root` inside that helper cannot read undefined.
    const MODAL_FIXED = { sm: [860, 560], md: [1100, 720], lg: [1320, 820], xl: [1600, 960] };
    const MODAL_SHARE = { p50: 50, p70: 70, p85: 85, p100: 100 };

    const FIXED = {
      root: "f-root",
      // The flat all-sessions list; the root is the tree and holds no session rows of its own.
      all: "f-all",
      favorites: "f-favorites",
      todos: "f-todos",
      trash: "f-trash",
      ungrouped: "f-ungrouped",
    };

    // Opens DSH's settings on our section: no service does this, so it tries the `settings.onboarding`
    // `openSection` prop (mounted only during onboarding or an addressed step), the `settings.open`
    // command through the shortcuts registry, then a click on our nav label; each step is DOM-verified.
    let openSettingsSection = null;

    /** The settings modal, or null while it is not open. */
    function settingsModalElement() {
      try {
        return document.querySelector('[data-shortcut-modal="settings"]');
      } catch {
        return null;
      }
    }

    // Which modal owns the keyboard, in the registry's shape: the topmost `[data-shortcut-modal]` id,
    // `"other"` for an unnamed dialog, `null` when the page is free — the native menu adapter's own rule,
    // so a command from here is blocked by the same modal it would be there.
    function productModal() {
      try {
        const top = [...document.querySelectorAll("[data-shortcut-modal]")].at(-1);
        if (!top) return null;
        return top.dataset?.shortcutModal ?? "other";
      } catch {
        return null;
      }
    }

    /** React paints the modal a tick after the command runs, so poll briefly. */
    function waitForSettings(timeoutMs = 600) {
      return new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs;
        const tick = () => {
          if (settingsModalElement()) resolve(true);
          else if (Date.now() >= deadline) resolve(false);
          else setTimeout(tick, 40);
        };
        tick();
      });
    }

    // Clicks the nav cell whose label is `label`; labels follow the UI language and the nav re-renders,
    // so it reports whether it found one instead of retrying by itself.
    function selectSettingsSection(label) {
      if (!label) return false;
      let buttons;
      try {
        buttons = settingsModalElement()?.querySelectorAll("nav button") ?? [];
      } catch {
        return false;
      }
      for (const button of buttons) {
        if (button.textContent?.trim() === label) {
          button.click();
          return true;
        }
      }
      return false;
    }

    /** @param {string} sectionId slot id registered on `settings.section`
     * @param {string} [label] our localized nav label, for the click step
     * @returns {Promise<boolean>} whether DSH's settings window is open now */
    async function openNativeSettings(sectionId, label) {
      // Already open: point it at our section instead of toggling it shut — `settings.open` toggles.
      if (settingsModalElement()) {
        selectSettingsSection(label);
        return true;
      }
      if (typeof openSettingsSection === "function") {
        try {
          openSettingsSection(sectionId);
        } catch {
          /* an older shell that throws here still gets the command below */
        }
        if (await waitForSettings()) return true;
      }
      const registry = serviceProperty("shortcuts", "registry");
      if (registry && typeof registry.invoke === "function") {
        try {
          registry.invoke("settings.open", {
            target: document.activeElement ?? null,
            region: "page",
            modal: productModal(),
          });
        } catch {
          /* a registry that rejects the context is a version we cannot drive */
        }
      }
      if (!(await waitForSettings())) return false;
      // The command opens the window where it was left; give the nav a couple of ticks to mount.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (selectSettingsSection(label)) break;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      return true;
    }

    // The detached window's channel back into DSH: it is its own document with no settings shell and no
    // command registry, so DSH-side things must be asked for, and the shim out there provides this one
    // member — its presence is the answer to "am I the window?".
    function windowHost() {
      const bridge = serviceOf("hostBridge");
      // Read through the guard: 0.3.0 throws on any property of a service the plugin did not inject, and
      // `hostBridge` exists only in the detached window — so it is probed, not declared.
      const request = serviceProperty("hostBridge", "request");
      return bridge && typeof request === "function" ? bridge : null;
    }

    /** The window's own theme and language repaint: assets/detached/shim.js owns the palette (tokens onto
     * the window's `:root`) and the language; this module already holds the Host's command stream open,
     * so it delivers instead of a second EventSource. @returns {{ applyTheme?: () => Promise<boolean>, setLang?: (lang: string) => void } | null} */
    function shimHooks() {
      const hooks = serviceOf("shimHooks") ?? globalThis.__seShimHooks ?? null;
      if (!hooks || typeof hooks !== "object") return null;
      try {
        // A 0.3.0 guard handle is an object too, so `typeof` alone lets it through; the two members
        // this module calls are the real question.
        const usable = typeof hooks.applyTheme === "function" || typeof hooks.setLang === "function";
        return usable ? hooks : null;
      } catch {
        return null;
      }
    }

    /** Where a "more settings…" press goes: the detached window has no settings shell, so the press becomes
     * a request to the DSH page and the hint says where it landed — a button that seems to do nothing is
     * indistinguishable from broken; "" means the window is up here.
     * @param {string} [label]
     * @returns {Promise<string>} */
    async function openSettingsTarget(label) {
      const bridge = windowHost();
      if (bridge) {
        try {
          const delivered = await bridge.request("open-settings", {});
          // The bus answers with the number of documents that heard it and this window is one of them, so
          // 1 means it went nowhere; an unknown count (a repeated click inside the echo window, an older
          // Host) keeps the optimistic wording the hint was written for.
          const heard = typeof delivered?.listeners === "number" ? delivered.listeners : null;
          return heard !== null && heard <= 1 ? "setOpenHostSilent" : "setOpenedInHost";
        } catch {
          return "setOpenHostFailed";
        }
      }
      return (await openNativeSettings("session-navigator", label)) ? "" : "setOpenFailed";
    }

    /** Opens our settings section for the detached window; on the bridge rather than Panel because the
     * window may ask while the panel is closed, and the panel steps aside once the settings window is
     * verified open (that modal is drawn under the panel's layer). @returns {Promise<boolean>} */
    async function openSettingsFromBridge() {
      // In the window this command is our own request echoing back on the bus; no shell, nothing to do.
      if (windowHost()) return false;
      const opened = await openNativeSettings("session-navigator", slotT(null)("navLabel"));
      if (opened) panelStore.set(false);
      return opened;
    }
