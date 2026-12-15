    // ── Settings page ──────────────────────────────────────────────────────
    // Registered on the `settings.section` list slot; `label` is a thunk so a language switch re-renders the nav entry without re-registering, as DSH's own sections do (packages/client/ui-agent-preset).
    // Reads its own copy of the settings document instead of the panel's /bootstrap: it mounts in the settings window, which may be open while the panel is closed, and must not pay for a session scan.

    // Services come as both `ctx.get(name)` and `ctx[name]`; the settings page needs `uiWorkspace` for the native directory picker and must degrade to a message, not a crash, on a build without it.
    let hostCtx = null;

    /** The panel's side of the bridge: the handler lives at module scope because the subscription is created once in `apply`, and the panel publishes these functions while mounted and clears them on unmount. A command arriving in between is acted on by *opening* the panel first, which mounts and re-publishes. */
    const bridgeActions = { openSession: null, newSession: null, windowClosed: null, windowOpened: null, reveal: null };

        /**
     * Follow a token's `var()` references down to a colour the window can use: the aliases hold references into DSH's palette (`--dsw-alias-label-primary: var(--dsw-static-neutral-bluish-50)`), and the detached window has no `--dsw-static-*` stylesheet — a copied reference resolves to *invalid*, not *missing*, which the window cannot fall back from. `""` means unresolvable, so the Host drops the token and the window keeps its own fallback.
     * @param {CSSStyleDeclaration} computed style of the element that owns the palette
     * @param {string} value the raw custom-property value
     * @returns {string}
     */
    function resolveThemeValue(computed, value) {
      let current = String(value ?? "").trim();
      // Depth-bounded: a palette that references itself must not spin.
      for (let depth = 0; depth < 8; depth += 1) {
        if (!current.includes("var(")) return current;
        let resolved = false;
        const next = current.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (whole, name, fallback) => {
          const referenced = computed.getPropertyValue(name);
          if (referenced && referenced.trim()) {
            resolved = true;
            return referenced.trim();
          }
          if (fallback && fallback.trim()) {
            resolved = true;
            return fallback.trim();
          }
          return whole;
        });
        if (!resolved) return "";
        current = next;
      }
      return current.includes("var(") ? "" : current;
    }

    /** Read only the tokens the window's stylesheets actually use, and from the *shell*, so a theme scoped to the app surface is reflected as the panel sees it. DSH declares its palette on `body` (from `documentElement` it reads empty, and at apply time no panel is mounted), so `body` is the fallback and the panel reports again once its shell exists (see Panel). @returns {Promise<void>} */
    async function reportTheme() {
      if (typeof document === "undefined" || typeof getComputedStyle !== "function") return;
      try {
        const element = typeof document.querySelector === "function" ? document.querySelector(".se-shell") : null;
        const source = element ?? document.body ?? document.documentElement;
        if (!source) return;
        const computed = getComputedStyle(source);
        const tokens = {};
        for (const name of THEME_TOKENS) {
          const value = resolveThemeValue(computed, computed.getPropertyValue(name));
          if (value) tokens[name] = value;
        }
        const mode = document.documentElement?.getAttribute("data-theme") === "light" ? "light" : "dark";
        await fetch(API + "/theme", {
          method: "POST",
          credentials: "same-origin",
          headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ mode, tokens }),
        });
      } catch {
        /* the window keeps its fallbacks when this does not land */
      }
    }

    function serviceOf(name) {
      if (!hostCtx) return null;
      try {
        const viaGet = typeof hostCtx.get === "function" ? hostCtx.get(name) : null;
        if (viaGet) return viaGet;
      } catch {
        /* `ctx.get` is not universal; fall through to the property accessor */
      }
      try {
        return hostCtx[name] ?? null;
      } catch {
        // A service that is declared but not yet activated throws on access.
        return null;
      }
    }

    /** One property of an optional client service, or `null`: on DSH 0.3.0 reading a property of a service not listed in `exports.inject` throws `cannot get property "…" without inject`, and these handles are optional by design, so the read must fail quietly instead of taking `apply()` down with it. */
    function serviceProperty(name, key) {
      let service = null;
      try {
        service = serviceOf(name);
      } catch {
        return null;
      }
      if (!service) return null;
      try {
        return service[key] ?? null;
      } catch {
        return null;
      }
    }

    function SetRow({ label, hint, children, stack }) {
      return h(
        "div",
        { className: "se-set-row" + (stack ? " se-set-row-stack" : "") },
        h(
          "div",
          { className: "se-set-main" },
          h("div", { className: "se-set-lbl" }, label),
          hint ? h("div", { className: "se-set-hint" }, hint) : null,
        ),
        children,
      );
    }

    function SetChips({ options, value, onPick, disabled }) {
      return h(
        "div",
        { className: "se-set-choices" },
        options.map((option) =>
          h(
            "button",
            {
              key: option.value,
              type: "button",
              className: "se-set-chip" + (option.value === value ? " on" : ""),
              title: option.title,
              disabled: disabled === true || option.disabled === true,
              onClick: () => onPick(option.value),
            },
            option.label,
          ),
        ),
      );
    }

    // A face picker, not a chip row: the choice is a picture, and five file names in a row would make the user read them to know what they get.
    function SetBallStyles({ options, value, onPick, disabled }) {
      return h(
        "div",
        { className: "se-set-balls" },
        options.map((option) =>
          h(
            "button",
            {
              key: option.value,
              type: "button",
              className: "se-set-ball" + (option.value === value ? " on" : ""),
              "aria-pressed": option.value === value,
              title: option.label,
              disabled: disabled === true,
              onClick: () => onPick(option.value),
            },
            h("img", { src: option.src, alt: "", "aria-hidden": "true", draggable: false }),
            option.label,
          ),
        ),
      );
    }

    function SetSwitch({ on, onToggle, disabled, title }) {
      return h("button", {
        type: "button",
        className: "se-set-switch" + (on ? " on" : ""),
        title,
        "aria-pressed": on === true,
        disabled: disabled === true,
        onClick: () => onToggle(!on),
      });
    }

    /** Storage buckets in the order the bar stacks them; unknown future buckets are left out. */
    const DATA_USAGE_LABELS = {
      runtime: "setDataDirUsageRuntime",
      cache: "setDataDirUsageCache",
      essential: "setDataDirUsageEssential",
      trash: "setDataDirUsageTrash",
      wallpaper: "setDataDirUsageWallpaper",
      other: "setDataDirUsageOther",
    };

    // This group owns its own request cycle: a migration is long and has a pre-flight the rest of the page has no business knowing, and a failure here must not blank the other settings.
    // Cache clearing lives here too, since it frees bytes under this directory.
    function DataDirGroup({ t, current, onMigrated, saving, refreshToken }) {
      const [state, setState] = useState({ phase: "loading", data: null, error: "" });
      const [plan, setPlan] = useState(null);
      const [busy, setBusy] = useState("");
      const [error, setError] = useState("");
      const [note, setNote] = useState("");
      const [cache, setCache] = useState({ phase: "idle", data: null, error: "" });
      const [cleaning, setCleaning] = useState(false);

      const load = useCallback(async () => {
        try {
          const data = await apiGet("/datadir");
          setState({ phase: "ready", data, error: "" });
        } catch (failure) {
          setState({ phase: "error", data: null, error: String(failure?.message ?? failure) });
        }
      }, []);

      // `refreshToken` is the page saying something under this directory moved (a component install, a data reset); the size row is this group's, so the re-read happens here.
      useEffect(() => {
        load();
      }, [load, refreshToken]);

      // Derived caches only: sessions, logs and the component download stay. Not a settings write, so no revision is cited — that would 409 a clear just because a switch was toggled in another window; the size row above is re-read afterwards, since it is the number this button changes. An open Electron keeps its profile until the caller explicitly asks to end it (`closeWindow`).
      const clearCache = useCallback(async (closeWindow) => {
        setCleaning(true);
        setCache({ phase: "idle", data: null, error: "" });
        try {
          const data = await apiSend("POST", "/cache/clear", closeWindow ? { closeWindow: true } : {}, { ifMatch: false });
          setCache({ phase: "ready", data, error: "" });
          await load();
        } catch (failure) {
          setCache({ phase: "error", data: null, error: String(failure?.message ?? failure) });
        } finally {
          setCleaning(false);
        }
      }, [load]);

      // `uiWorkspace` is the Host's picker primitive (the desktop build routes it to the native dialog through `__DSH_DIRECTORY_PICKER__`), resolved at click time so a plugin loaded before that service still works.
      const choose = useCallback(async () => {
        const workspace = serviceOf("uiWorkspace");
        if (!workspace || typeof workspace.pickDirectory !== "function") {
          setError(t("setPickUnavailable"));
          return;
        }
        setError("");
        setNote("");
        let target;
        try {
          target = await workspace.pickDirectory();
        } catch (failure) {
          setError(String(failure?.message ?? failure));
          return;
        }
        // A dismissed dialog is a no-op, not an error.
        if (typeof target !== "string" || target === "") return;
        setBusy("inspect");
        try {
          setPlan(await apiSend("POST", "/datadir/inspect", { target }));
        } catch (failure) {
          setPlan(null);
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [t]);

      // Restore rides the same inspect → plan → migrate cycle; only the target differs, and the client never builds that path — the home directory is the host's business.
      const restore = useCallback(async () => {
        const target = state.data?.defaultDir;
        if (typeof target !== "string" || target === "") return;
        setBusy("inspect");
        setError("");
        setNote("");
        try {
          setPlan(await apiSend("POST", "/datadir/inspect", { target }));
        } catch (failure) {
          setPlan(null);
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [state.data]);

      const migrate = useCallback(async () => {
        if (!plan) return;
        const restoring = plan.isDefault === true;
        setBusy("migrate");
        setError("");
        setNote("");
        try {
          const result = await apiSend("POST", "/datadir/migrate", { target: plan.target, mode: plan.mode });
          setPlan(null);
          setNote(
            t(restoring ? "setDataDirRestored" : result.mode === "move" ? "setDataDirMoved" : "setDataDirCopied"),
          );
          await load();
          onMigrated?.();
        } catch (failure) {
          // The host rolls back on its own; the message says what was kept.
          setError(t("setDataDirFailed") + " " + String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [plan, load, onMigrated, t]);

      const data = state.data;
      const sizeText = data ? formatSize(data.sizeBytes) : "";
      const usage = data && Array.isArray(data.usage)
        ? data.usage.filter((entry) => entry && entry.bytes > 0 && DATA_USAGE_LABELS[entry.key])
        : [];
      const usageSummary = usage.map((entry) => t(DATA_USAGE_LABELS[entry.key]) + " " + formatSize(entry.bytes)).join(" · ");
      const freed = cache.data?.freedBytes ?? 0;
      const skipped = Array.isArray(cache.data?.skipped) ? cache.data.skipped : [];
      // Spelled out rather than counted: "1.2 MB" is what the user came for, and "0 B" reads as a failure when there was nothing to clear.
      const freedText = freed > 0 ? formatSize(freed) : "";
      // The confirmation speaks the action asked for: coming home is a restore, going anywhere else a migration.
      const restoring = plan?.isDefault === true;

      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupData")),
        h(
          SetRow,
          { label: t("setDataDir"), hint: t("setDataDirHint") },
          h("span", { className: "se-set-path" }, current || t("setDataDirDefault")),
          h(
            "div",
            { className: "se-set-choices" },
            // Only when there is somewhere to go back to: already at the default path, or pinned by DSH_SE_DATA_DIR, the button would be a no-op or a lie.
            data?.restorable
              ? h(
                  "button",
                  { type: "button", className: "se-set-chip", disabled: busy !== "" || saving, onClick: restore },
                  t("setDataDirRestore"),
                )
              : null,
            h(
              "button",
              {
                type: "button",
                className: "se-set-chip",
                // A migration moves the directory every setting is written to, so it may not start while a settings write is in flight: the two orders leave a settings file in the old directory and a "migrated" hint saying it went along.
                disabled: busy !== "" || saving || state.phase === "loading",
                onClick: choose,
              },
              busy === "inspect" ? t("setDataDirInspecting") : t("setDataDirChange"),
            ),
          ),
        ),
        plan
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-lbl" }, t(restoring ? "setDataDirRestoreConfirm" : "setDataDirConfirm")),
                h("div", { className: "se-set-path" }, plan.target),
                h(
                  "div",
                  { className: "se-set-hint" },
                  t(plan.mode === "move" ? "setDataDirPlanMove" : "setDataDirPlanCopy"),
                ),
              ),
              h(
                "div",
                { className: "se-set-choices" },
                h(
                  "button",
                  { type: "button", className: "se-set-chip", disabled: busy !== "" || saving, onClick: () => setPlan(null) },
                  t("setCancel"),
                ),
                h(
                  "button",
                  { type: "button", className: "se-set-chip on", disabled: busy !== "" || saving, onClick: migrate },
                  busy === "migrate"
                    ? t(restoring ? "setDataDirRestoring" : "setDataDirMoving")
                    : t(restoring ? "setDataDirRestoreGo" : "setDataDirGo"),
                ),
              ),
            )
          : null,
        data
          ? h(
              "div",
              { className: "se-set-row se-usage-row" },
              h(
                "div",
                { className: "se-usage-head" },
                h("div", { className: "se-set-lbl" }, t("setDataDirSize")),
                h("span", { className: "se-set-path se-usage-total" }, sizeText || "-"),
              ),
              data.fromEnv ? h("div", { className: "se-set-hint" }, t("setEnvOverride")) : null,
              usage.length > 0
                ? h(
                    "div",
                    { className: "se-usage-bar", role: "img", "aria-label": t("setDataDirSize") + ": " + usageSummary },
                    usage.map((entry) =>
                      h("span", {
                        key: entry.key,
                        className: "se-usage-seg se-usage-" + entry.key,
                        style: { flexGrow: entry.bytes },
                        title: t(DATA_USAGE_LABELS[entry.key]) + " " + formatSize(entry.bytes),
                      }),
                    ),
                  )
                : null,
              usage.length > 0
                ? h(
                    "div",
                    { className: "se-usage-legend" },
                    usage.map((entry) =>
                      h(
                        "span",
                        { key: entry.key, className: "se-usage-item se-usage-" + entry.key },
                        h("i", { className: "se-usage-dot", "aria-hidden": "true" }),
                        h("span", { className: "se-usage-name" }, t(DATA_USAGE_LABELS[entry.key])),
                        h("span", { className: "se-usage-size" }, formatSize(entry.bytes)),
                      ),
                    ),
                  )
                : null,
            )
          : null,
        h(
          SetRow,
          { label: t("setCacheClear"), hint: t("setCacheClearHint") },
          h(
            "button",
            { type: "button", className: "se-set-chip", disabled: cleaning, onClick: () => clearCache(false) },
            cleaning ? t("setCacheClearing") : t("setCacheGo"),
          ),
        ),
        cache.phase === "ready"
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-note" }, freedText ? t("setCacheFreed", { size: freedText }) : t("setCacheFreedNone")),
                skipped.includes("component-busy") ? h("div", { className: "se-set-hint" }, t("setCacheSkipped")) : null,
                skipped.includes("window-open") ? h("div", { className: "se-set-hint" }, t("setCacheWindowOpen")) : null,
              ),
              skipped.includes("window-open")
                ? h(
                    "div",
                    { className: "se-set-choices" },
                    h(
                      "button",
                      { type: "button", className: "se-set-chip", disabled: cleaning, onClick: () => clearCache(true) },
                      t("setCacheEndElectron"),
                    ),
                  )
                : null,
            )
          : null,
        cache.phase === "error"
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: "se-set-err" }, t("setCacheFailed", { reason: cache.error }))),
            )
          : null,
        error ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-err" }, error)) : null,
        state.error ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-err" }, state.error)) : null,
        note ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-note" }, note)) : null,
      );
    }


    // One client-side limit: blur, frost and dim are percentages 0–100 (src/domain/settings.js MAX_WALLPAPER_PERCENT); how large a wallpaper may be is a fact about the disk, so only the host checks it (src/routes/wallpaper.js RESERVE_BYTES). Those are also where the three look sliders start (sharp picture, panel lightly frosted, no shade), mirroring defaultSettings().wallpaper so panel and window agree on "untouched". Moving wallpapers use a separate whole-frame ceiling, 5–60 fps, 20 by default.
    const WALLPAPER_MAX_PERCENT = 100;
    const WALLPAPER_DEFAULT_BLUR = 0;
    const WALLPAPER_DEFAULT_FROST = 40;
    const WALLPAPER_DEFAULT_DIM = 0;
    const WALLPAPER_MIN_FPS = 5;
    const WALLPAPER_MAX_FPS = 60;
    const WALLPAPER_DEFAULT_FPS = 20;

    // ── detached window decoration ─────────────────────────────────────────
    // The switch is the master gate; `mode` selects Wallpaper Engine or the file uploaded here, and GET /wallpaper resolves what is currently drawn. Uploads are not settings writes — a picture is megabytes — so the file is its own request body, streamed to disk (see src/routes/wallpaper.js), and the row keeps the file's own name and size because /settings carries a name only and GET /wallpaper answers "nothing" for a deleted file.
    /** Cards per page of the Wallpaper Engine picker: four columns across, three rows down. */
    const WALLPAPER_PAGE_SIZE = 12;
    /** The project types Wallpaper Engine reports, each with its own visible badge on the poster. */
    const WALLPAPER_KIND_KEYS = Object.freeze({
      web: "setWallpaperTypeWeb",
      video: "setWallpaperTypeVideo",
      scene: "setWallpaperTypeScene",
    });

    function WallpaperGroup({ t, settings, save, saving, onChanged }) {
      const wallpaper =
        settings?.wallpaper ??
        {
          enabled: true,
          startupEnhance: true,
          pauseOnBattery: true,
          blur: WALLPAPER_DEFAULT_BLUR,
          frost: WALLPAPER_DEFAULT_FROST,
          dim: WALLPAPER_DEFAULT_DIM,
          fps: WALLPAPER_DEFAULT_FPS,
          custom: "",
          customName: "",
        };
      const [file, setFile] = useState(null);
      const [busy, setBusy] = useState("");
      const [error, setError] = useState("");
      const [note, setNote] = useState("");
      // The installed Wallpaper Engine library, read straight from this machine by the host. Only
      // the choice bar uses it: the window itself keeps asking /wallpaper, so a change made in the
      // Wallpaper Engine application is followed without this page having to stay open.
      const [library, setLibrary] = useState({ phase: "loading", available: false, items: [], activeId: "" });
      // The optional WebWallGL runtime. Reading this state never downloads anything; only the Download button does.
      const [runtime, setRuntime] = useState({ phase: "unknown", installed: false, version: "", bytes: 0, received: 0, total: 0, error: "" });
      const [page, setPage] = useState(0);
      const stripRef = useRef(null);
      const wheelGate = useRef({ total: 0, lastAt: 0, flipAt: 0 });

      const loadFile = useCallback(async () => {
        try {
          const data = await apiGet("/wallpaper");
          setFile(data?.file ?? null);
        } catch {
          // No file, no row: not worth an error banner.
          setFile(null);
        }
      }, []);

      useEffect(() => {
        void loadFile();
      }, [loadFile]);

      const loadLibrary = useCallback(async () => {
        // A manual refresh keeps the cards on screen while the new list is on its way; only the
        // first read (or the retry after a failure) shows the loading line.
        setLibrary((previous) => (previous.phase === "ready" ? previous : { ...previous, phase: "loading" }));
        try {
          const data = await apiGet("/wallpaper/engine");
          setLibrary({
            phase: "ready",
            available: data?.available === true,
            items: Array.isArray(data?.items) ? data.items : [],
            activeId: typeof data?.activeId === "string" ? data.activeId : "",
          });
        } catch {
          setLibrary({ phase: "error", available: false, items: [], activeId: "" });
        }
      }, []);

      useEffect(() => {
        void loadLibrary();
      }, [loadLibrary]);

      const readRuntime = useCallback(async () => {
        try {
          const data = await apiGet("/wallpaper/runtime");
          setRuntime({
            phase: typeof data?.phase === "string" ? data.phase : "unknown",
            installed: data?.installed === true,
            version: typeof data?.version === "string" ? data.version : "",
            bytes: Number.isFinite(data?.bytes) ? data.bytes : 0,
            received: Number.isFinite(data?.received) ? data.received : 0,
            total: Number.isFinite(data?.total) ? data.total : 0,
            error: typeof data?.error === "string" ? data.error : "",
          });
        } catch {
          setRuntime((previous) => ({ ...previous, phase: "unknown" }));
        }
      }, []);

      useEffect(() => {
        void readRuntime();
      }, [readRuntime]);

      /** The only place that downloads WebWallGL: the user pressing Download / Retry. It writes no setting and
       * never touches the Wallpaper Engine master switch; a failed download simply leaves the runtime absent/failed. */
      const downloadRuntime = useCallback(async () => {
        setBusy("runtime");
        setError("");
        setNote("");
        setRuntime((previous) => ({ ...previous, phase: "downloading", received: 0, total: 0, error: "" }));
        // The POST answers only when the runtime is verified and on disk, so read the host's small status while
        // it is in flight. The loop ends with the POST, like the Electron component download.
        let inFlight = true;
        const progress = (async () => {
          while (inFlight) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            if (!inFlight) return;
            try {
              const status = await apiGet("/wallpaper/runtime");
              if (inFlight && status && typeof status.phase === "string") {
                setRuntime((previous) => ({
                  ...previous,
                  phase: status.phase,
                  received: Number.isFinite(status.received) ? status.received : previous.received,
                  total: Number.isFinite(status.total) ? status.total : previous.total,
                }));
              }
            } catch {
              // A missed progress tick is not a failed download; the POST still owns the final answer.
            }
          }
        })();
        try {
          const data = await apiSend("POST", "/wallpaper/runtime/install", {}, { ifMatch: false });
          if (data?.installed !== true) throw new Error(data?.error || "WebWallGL runtime was not installed");
          inFlight = false;
          await progress;
          setRuntime({
            phase: "installed",
            installed: true,
            version: typeof data.version === "string" ? data.version : "",
            bytes: Number.isFinite(data.bytes) ? data.bytes : 0,
            received: Number.isFinite(data.received) ? data.received : 0,
            total: Number.isFinite(data.total) ? data.total : 0,
            error: "",
          });
        } catch (failure) {
          inFlight = false;
          await progress;
          setRuntime((previous) => ({ ...previous, phase: "failed", installed: false, error: String(failure?.message ?? failure) }));
        } finally {
          setBusy("");
        }
      }, []);

      /** The only place that removes WebWallGL: the user pressing Uninstall. It writes no setting and never touches
       * the Wallpaper Engine switch; the host deletes only its pinned runtime directory and answers with the status. */
      const uninstallRuntime = useCallback(async () => {
        setBusy("runtime");
        setError("");
        setNote("");
        try {
          const data = await apiSend("DELETE", "/wallpaper/runtime", undefined, { ifMatch: false });
          setRuntime({
            phase: typeof data?.phase === "string" ? data.phase : "absent",
            installed: data?.installed === true,
            version: typeof data?.version === "string" ? data.version : "",
            bytes: Number.isFinite(data?.bytes) ? data.bytes : 0,
            received: Number.isFinite(data?.received) ? data.received : 0,
            total: Number.isFinite(data?.total) ? data.total : 0,
            error: typeof data?.error === "string" ? data.error : "",
          });
        } catch (failure) {
          setError(String(failure?.message ?? failure));
          await readRuntime();
        } finally {
          setBusy("");
        }
      }, [readRuntime]);

      const chooseEngine = useCallback(
        async (patch) => {
          setBusy("engine");
          setError("");
          setNote("");
          try {
            await save({ wallpaper: patch });
          } finally {
            setBusy("");
          }
        },
        [save],
      );

      const upload = useCallback(
        async (chosen) => {
          setBusy("upload");
          setError("");
          setNote("");
          try {
            const name = typeof chosen?.name === "string" && chosen.name !== "" ? chosen.name : "wallpaper";
            /** @type {Record<string, string>} */
            const headers = { accept: "application/json" };
            // The browser sends the file's own type; the host needs it only as a fallback for a name without an extension.
            if (typeof chosen?.type === "string" && chosen.type !== "") headers["content-type"] = chosen.type;
            // No If-Match: the route merges only wallpaper.custom, so a revision from this tab (often older than what a slider or another window just wrote) would reject an upload that cannot clobber anything.
            const response = await fetch(API + "/wallpaper/custom?name=" + encodeURIComponent(name), {
              method: "POST",
              credentials: "same-origin",
              headers,
              body: chosen,
            });
            const payload = await response.json().catch(() => null);
            if (!payload || payload.ok !== true) {
              const failure = new Error(payload?.error ?? "HTTP " + response.status);
              failure.code = payload?.code ?? "bad-request";
              throw failure;
            }
            const written = payload.result?.revision;
            if (Number.isFinite(written)) revisions.settings = written;
            setFile(payload.result?.file ?? null);
            setNote(t("setWallpaperUploaded"));
            // The document now names a file, so re-read it: the switch next door must not save a stale copy back over this change.
            await onChanged?.();
          } catch (failure) {
            setError(String(failure?.message ?? failure));
          } finally {
            setBusy("");
          }
        },
        [onChanged, t],
      );

      const pick = useCallback(() => {
        setError("");
        setNote("");
        const doc = typeof document !== "undefined" ? document : null;
        if (!doc || typeof doc.createElement !== "function") return;
        const input = doc.createElement("input");
        input.type = "file";
        input.accept = "image/*,video/*";
        input.style.display = "none";
        const done = () => {
          if (typeof input.remove === "function") input.remove();
        };
        input.addEventListener("change", () => {
          const chosen = input.files && input.files[0];
          done();
          // A dismissed dialog is not an error.
          if (!chosen) return;
          void upload(chosen);
        });
        if (doc.body && typeof doc.body.appendChild === "function") doc.body.appendChild(input);
        if (typeof input.click === "function") input.click();
      }, [t, upload]);

      const remove = useCallback(async () => {
        setBusy("clear");
        setError("");
        setNote("");
        try {
          // Same reason as upload: this only clears its own two fields, so an unrelated settings write must not turn it into a 409.
          const result = await apiSend("DELETE", "/wallpaper/custom", undefined, { ifMatch: false });
          if (Number.isFinite(result?.revision)) revisions.settings = result.revision;
          setFile(null);
          setNote(t("setWallpaperCleared"));
          await onChanged?.();
        } catch (failure) {
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [onChanged, t]);

      const enabled = wallpaper.enabled !== false;
      const startupEnhance = wallpaper.startupEnhance !== false;
      const pauseOnBattery = wallpaper.pauseOnBattery !== false;
      const engineMode = wallpaper.mode === "engine";
      const pinnedId = engineMode ? wallpaper.engineId || "" : "";
      const following = engineMode && pinnedId === "";
      const locked = saving || busy !== "";
      const hasLibrary = library.phase === "ready" && library.available && library.items.length > 0;
      const pageCount = Math.max(1, Math.ceil(library.items.length / WALLPAPER_PAGE_SIZE));
      const currentPage = Math.min(page, pageCount - 1);
      const pageItems = library.items.slice(currentPage * WALLPAPER_PAGE_SIZE, (currentPage + 1) * WALLPAPER_PAGE_SIZE);
      const turnPage = useCallback(
        (direction) => {
          setPage((previous) => Math.min(pageCount - 1, Math.max(0, Math.min(previous, pageCount - 1) + direction)));
        },
        [pageCount],
      );

      const engineEnabled = wallpaper.engineEnabled === true;
      const runtimeReady = runtime.installed === true;
      // The wallpaper switch governs every option below it, not just the rendered wallpaper: with it off
      // the settings stay visible but inert, and the gallery is not mounted at all.
      const engineShown = enabled && engineEnabled && runtimeReady && hasLibrary;
      // A wheel over the picker turns one whole page at a time. The listener is native and
      // non-passive because React's synthetic wheel handler cannot stop the settings page from
      // scrolling underneath; at either end the event is left alone so the settings page resumes.
      // engineShown is a dependency because toggling it off unmounts the strip and toggling it back on mounts a new node.
      useEffect(() => {
        const node = stripRef.current;
        if (!node || typeof node.addEventListener !== "function" || pageCount <= 1) return undefined;
        const onWheel = (event) => {
          const raw = Number(event.deltaY);
          if (!Number.isFinite(raw) || raw === 0) return;
          const direction = raw > 0 ? 1 : -1;
          const target = currentPage + direction;
          if (target < 0 || target >= pageCount) return;
          event.preventDefault();
          const now = Date.now();
          const gate = wheelGate.current;
          const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight || 320 : 1;
          if (now - gate.lastAt > 300 || Math.sign(raw) !== Math.sign(gate.total)) gate.total = 0;
          gate.lastAt = now;
          gate.total += raw * unit;
          if (now - gate.flipAt < 420 || Math.abs(gate.total) < 48) return;
          gate.total = 0;
          gate.flipAt = now;
          turnPage(direction);
        };
        node.addEventListener("wheel", onWheel, { passive: false });
        return () => node.removeEventListener("wheel", onWheel);
      }, [currentPage, pageCount, turnPage, engineShown]);
      const libraryNote =
        library.phase === "loading"
          ? t("setWallpaperEngineLoading")
          : library.phase === "error"
            ? t("setWallpaperEngineFailed")
            : !library.available
              ? t("setWallpaperEngineMissing")
              : library.items.length === 0
                ? t("setWallpaperEngineEmpty")
                : "";
      const activeNote = engineMode ? (following ? t("setWallpaperFollowing") : t("setWallpaperPicked")) : t("setWallpaperCustomActive");
      // Wallpaper Engine is one explicit opt-in for the whole source. The master switch is off by default and
      // gray, never writable, while the runtime or the engine library is missing. The gallery is drawn only when
      // that switch is on and usable; there are no per-wallpaper switches any more.
      const runtimeBusy = runtime.phase === "downloading" || runtime.phase === "verifying" || runtime.phase === "extracting";
      const runtimeFailed = runtime.phase === "failed";
      const engineToggleDisabled = !enabled || saving || busy !== "" || !runtimeReady || !hasLibrary;
      const engineNote = !runtimeReady
        ? t("setWallpaperEngineNeedsRuntime")
        : !hasLibrary
          ? libraryNote
          : engineEnabled
            ? activeNote
            : t("setWallpaperEngineOff");
      const runtimeNote = runtimeReady
        ? t("setWallpaperRuntimeInstalled")
        : runtimeBusy
          ? t("setWallpaperRuntimeDownloading") +
            (runtime.received > 0 ? " · " + formatSize(runtime.received) : "") +
            (runtime.total > 0 ? " / " + formatSize(runtime.total) : "")
          : runtimeFailed
            ? t("setWallpaperRuntimeFailed") + (runtime.error ? " (" + runtime.error + ")" : "")
            : runtime.phase === "unavailable"
              ? t("setWallpaperRuntimeUnavailable")
              : t("setWallpaperRuntimeAbsent");
      const runtimePercent = runtime.total > 0 ? Math.max(0, Math.min(100, Math.round((runtime.received / runtime.total) * 100))) : 0;
      const runtimeInstallText = runtimeBusy
        ? t("setWallpaperRuntimeDownloading")
        : runtimeFailed
          ? t("setWallpaperRuntimeRetry")
          : t("setWallpaperRuntimeDownload");
      const runtimeInstallDisabled = !enabled || runtimeBusy || runtimeReady || runtime.phase === "unavailable" || busy !== "";
      const refreshChip = h(
        "button",
        {
          type: "button",
          className: "se-set-chip",
          disabled: !enabled || busy === "engine",
          title: t("setWallpaperRefresh"),
          "aria-label": t("setWallpaperRefresh"),
          onClick: () => void loadLibrary(),
        },
        t("setWallpaperRefresh"),
      );
      // GPU acceleration is on unless the document says otherwise: a helper that finds the machine cannot use it writes false back, so the next launch skips a GPU process that would only fall back to software.
      const gpu = settings?.shell?.window?.gpu !== false;
      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupWallpaper")),
        h(
          SetRow,
          { label: t("setWindowGpu"), hint: t("setWindowGpuHint") },
          h(SetSwitch, {
            on: gpu,
            disabled: saving,
            title: t("setWindowGpu"),
            onToggle: (next) => save({ shell: { window: { gpu: next } } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperOn"), hint: t("setWallpaperOnHint") },
          h(SetSwitch, {
            on: enabled,
            disabled: saving,
            title: t("setWallpaperOn"),
            onToggle: (next) => save({ wallpaper: { enabled: next } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperStartupEnhance"), hint: t("setWallpaperStartupEnhanceHint") },
          h(SetSwitch, {
            on: startupEnhance,
            disabled: !enabled || saving,
            title: t("setWallpaperStartupEnhance"),
            onToggle: (next) => save({ wallpaper: { startupEnhance: next } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperPauseOnBattery"), hint: t("setWallpaperPauseOnBatteryHint") },
          h(SetSwitch, {
            on: pauseOnBattery,
            disabled: !enabled || saving,
            title: t("setWallpaperPauseOnBattery"),
            onToggle: (next) => save({ wallpaper: { pauseOnBattery: next } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperRuntime"), hint: t("setWallpaperRuntimeHint"), stack: true },
          h(
            "div",
            { className: "se-rt" },
            h(
              "div",
              { className: "se-rt-head" },
              h("div", { className: "se-rt-note" + (runtimeFailed ? " is-error" : ""), role: "status" }, runtimeNote),
              h(
                "button",
                {
                  type: "button",
                  className: "se-set-chip" + (runtimeFailed ? " on" : ""),
                  disabled: runtimeInstallDisabled,
                  title: runtimeReady ? t("setWallpaperRuntimeInstalledShort") : runtimeInstallText,
                  onClick: () => void downloadRuntime(),
                },
                runtimeReady ? t("setWallpaperRuntimeInstalledShort") : runtimeInstallText,
              ),
              runtimeReady
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "se-set-chip",
                      disabled: !enabled || busy !== "",
                      title: t("setWallpaperRuntimeUninstall"),
                      onClick: () => void uninstallRuntime(),
                    },
                    t("setWallpaperRuntimeUninstall"),
                  )
                : null,
            ),
            runtimeBusy
              ? h(
                  "div",
                  {
                    className: "se-rt-bar" + (runtimePercent > 0 ? " is-known" : ""),
                    role: "progressbar",
                    "aria-label": t("setWallpaperRuntime"),
                    "aria-valuemin": 0,
                    "aria-valuemax": 100,
                    "aria-valuenow": runtimePercent,
                  },
                  h("span", { className: "se-rt-fill", style: { width: runtimePercent > 0 ? runtimePercent + "%" : "35%" } }),
                )
              : null,
          ),
        ),
        h(
          SetRow,
          { label: t("setWallpaperEngineTitle"), hint: t("setWallpaperEngineHint"), stack: true },
          h(
            "div",
            { className: "se-we-bar" },
            h(
              "div",
              { className: "se-we-head" },
              h("div", { className: "se-we-note" }, engineNote),
              engineShown
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "se-set-chip" + (following ? " on" : ""),
                      disabled: !enabled || locked,
                      title: t("setWallpaperFollow"),
                      "aria-pressed": following,
                      onClick: () => void chooseEngine({ mode: "engine", engineId: "" }),
                    },
                    t("setWallpaperFollow"),
                  )
                : null,
              library.phase === "loading" && !hasLibrary ? null : refreshChip,
              h(SetSwitch, {
                on: engineEnabled,
                disabled: engineToggleDisabled,
                title: t("setWallpaperEngineTitle"),
                onToggle: (next) => save({ wallpaper: { engineEnabled: next } }),
              }),
            ),
            engineShown
              ? h(
                  "div",
                  { className: "se-we-body" },
                  h(
                    "div",
                    {
                      ref: stripRef,
                      className: "se-we-strip",
                      role: "group",
                      "aria-label": t("setWallpaperEngineTitle"),
                    },
                    h(
                      "div",
                      { className: "se-we-grid" },
                      pageItems.map((item) => {
                        const selected = engineMode && (pinnedId !== "" ? pinnedId === item.id : library.activeId === item.id);
                        const kindKey = WALLPAPER_KIND_KEYS[item.kind];
                        return h(
                          "div",
                          {
                            key: item.id,
                            className: "se-we-card" + (selected ? " on" : ""),
                            title: item.title,
                          },
                          h(
                            "button",
                            {
                              type: "button",
                              className: "se-we-pick",
                              disabled: !enabled || locked,
                              title: item.title,
                              "aria-pressed": selected,
                              onClick: () => void chooseEngine({ mode: "engine", engineId: item.id }),
                            },
                            h("img", { className: "se-we-thumb", src: item.poster, alt: "", loading: "lazy", draggable: false }),
                            kindKey ? h("span", { className: "se-we-badge" }, t(kindKey)) : null,
                            h("span", { className: "se-we-name" }, item.title),
                          ),
                        );
                      }),
                    ),
                  ),
                  pageCount > 1
                    ? h(
                        "div",
                        { className: "se-we-foot" },
                        h(
                          "button",
                          {
                            type: "button",
                            className: "se-we-page",
                            disabled: currentPage === 0,
                            title: t("setWallpaperPrevPage"),
                            "aria-label": t("setWallpaperPrevPage"),
                            onClick: () => turnPage(-1),
                          },
                          h("span", { "aria-hidden": "true" }, "↑"),
                        ),
                        h(
                          "span",
                          { className: "se-we-count", "aria-live": "polite" },
                          currentPage + 1 + " / " + pageCount,
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            className: "se-we-page",
                            disabled: currentPage >= pageCount - 1,
                            title: t("setWallpaperNextPage"),
                            "aria-label": t("setWallpaperNextPage"),
                            onClick: () => turnPage(1),
                          },
                          h("span", { "aria-hidden": "true" }, "↓"),
                        ),
                      )
                    : null,
                )
              : null,
          ),
        ),
        h(
          SetRow,
          { label: t("setWallpaperBlur"), hint: t("setWallpaperBlurHint") },
          h(RangeControl, {
            t,
            label: "setWallpaperBlur",
            min: 0,
            max: WALLPAPER_MAX_PERCENT,
            step: 1,
            suffix: " %",
            value: Number.isFinite(wallpaper.blur) ? wallpaper.blur : WALLPAPER_DEFAULT_BLUR,
            fallback: WALLPAPER_DEFAULT_BLUR,
            // A slider keeps working while a write is out: it owns its own number, and disabling it mid-drag would drop the gesture.
            disabled: !enabled,
            onCommit: (blur) => save({ wallpaper: { blur } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperFrost"), hint: t("setWallpaperFrostHint") },
          h(RangeControl, {
            t,
            label: "setWallpaperFrost",
            min: 0,
            max: WALLPAPER_MAX_PERCENT,
            step: 1,
            suffix: " %",
            value: Number.isFinite(wallpaper.frost) ? wallpaper.frost : WALLPAPER_DEFAULT_FROST,
            fallback: WALLPAPER_DEFAULT_FROST,
            disabled: !enabled,
            onCommit: (frost) => save({ wallpaper: { frost } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperDim"), hint: t("setWallpaperDimHint") },
          h(RangeControl, {
            t,
            label: "setWallpaperDim",
            min: 0,
            max: WALLPAPER_MAX_PERCENT,
            step: 1,
            suffix: " %",
            value: Number.isFinite(wallpaper.dim) ? wallpaper.dim : WALLPAPER_DEFAULT_DIM,
            fallback: WALLPAPER_DEFAULT_DIM,
            disabled: !enabled,
            onCommit: (dim) => save({ wallpaper: { dim } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperFps"), hint: t("setWallpaperFpsHint") },
          h(RangeControl, {
            t,
            label: "setWallpaperFps",
            min: WALLPAPER_MIN_FPS,
            max: WALLPAPER_MAX_FPS,
            step: 1,
            suffix: " fps",
            value: Number.isFinite(wallpaper.fps) ? wallpaper.fps : WALLPAPER_DEFAULT_FPS,
            fallback: WALLPAPER_DEFAULT_FPS,
            disabled: !enabled,
            onCommit: (fps) => save({ wallpaper: { fps } }),
          }),
        ),
        h(
          SetRow,
          { label: t("setWallpaperCustom"), hint: t("setWallpaperCustomHint") },
          h(
            "div",
            { className: "se-set-choices" },
            h(
              "button",
              {
                type: "button",
                className: "se-set-chip" + (!engineMode ? " on" : ""),
                disabled: !enabled || saving || busy !== "",
                onClick: pick,
              },
              busy === "upload" ? t("setWallpaperUploading") : file ? t("setWallpaperReplace") : t("setWallpaperPick"),
            ),
            file
              ? h(
                  "button",
                  { type: "button", className: "se-set-chip", disabled: !enabled || saving || busy !== "", onClick: remove },
                  busy === "clear" ? t("setWallpaperClearing") : t("setWallpaperClear"),
                )
              : null,
          ),
        ),
        file
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-path" }, file.name + " · " + formatSize(file.bytes)),
            )
          : null,
        error ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-err" }, error)) : null,
        note ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-note" }, note)) : null,
      );
    }
    // A percentage control you can read, not just drag: at 150 px a step is under two pixels, the thumb is nine wide, and the only feedback is where the knob sits — so the track carries the accent colour to the value, the thumb is a 14 px target, the number is a field, and the revert chip is always on the row (dimmed at the default) because a chip that comes and goes shifts the row's width and makes "back to the default" a pixel hunt.
    // One write per gesture: a drag moves the local number only and the host hears on release, or 300 ms after the last move for drags that never send a pointerup. `percent` exists because the dim setting holds 0–0.8 and reads 0–80 %.
    const RANGE_COMMIT_MS = 300;

    /** Dim's ceiling: 0–0.8, the same number as src/domain/settings.js MAX_DIM. */
    const DIM_MAX = 0.8;

    /** Snap to a step and stay inside the range — 0.05 steps land on float noise. */
    function snapRange(min, max, step, raw) {
      if (!Number.isFinite(raw)) return min;
      const snapped = Math.round((raw - min) / step) * step + min;
      return Math.min(max, Math.max(min, Number(snapped.toFixed(6))));
    }

    /** @param {{
     *   t: (key: string) => string, label: string, min: number, max: number, step: number, suffix: string, percent?: boolean, value: number, fallback?: number, disabled?: boolean,
     *   onCommit: (value: number) => Promise<boolean> | boolean | undefined }} props */
    function RangeControl({ t, label, min, max, step, suffix, percent, value, fallback, onCommit, disabled }) {
      const [draft, setDraft] = useState(value);
      // The field's own text while it is typed into; `null` means "follow the slider", which every re-render between gestures shows.
      const [typing, setTyping] = useState(null);
      const timer = useRef(null);
      // The four pieces of gesture state: `lastSent` the number the host is known to hold, `shown` the number under the handle (readable from a callback that outlived its render — a pointerup firing before React re-rendered would otherwise write back the previous number), `holding` whether a finger owns the number rather than the host, and `waiting` how many writes this control started are unanswered.
      const lastSent = useRef(value);
      const shown = useRef(value);
      const holding = useRef(false);
      const waiting = useRef(0);

      const move = useCallback((next) => {
        shown.current = next;
        setDraft(next);
      }, []);

      // Between gestures the host is the truth, so another surface's write lands here; an answer arriving mid-drag or while a newer write is out is older than the handle and must not move it (what made a released slider jump).
      useEffect(() => {
        if (holding.current || waiting.current > 0) return;
        lastSent.current = value;
        move(value);
      }, [value, move]);

      const stop = useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current);
          timer.current = null;
        }
      }, []);

      const flush = useCallback(
        async (next) => {
          stop();
          if (!Number.isFinite(next)) return;
          if (Math.abs(next - lastSent.current) < 1e-9) return;
          waiting.current += 1;
          let saved;
          try {
            saved = await onCommit(next);
          } finally {
            waiting.current -= 1;
          }
          // A rejected write must not look applied: the number falls back to what the host holds, and the next gesture starts there.
          if (saved === false) {
            lastSent.current = value;
            move(value);
            return;
          }
          lastSent.current = next;
        },
        [onCommit, value, stop, move],
      );

      useEffect(() => () => stop(), [stop]);

      const shownOf = (raw) => (percent ? raw * 100 : raw);
      const valueOf = (raw) => (percent ? raw / 100 : raw);
      const amount = typing === null ? String(Math.round(shownOf(draft))) : typing;

      const commitTyped = useCallback(
        (text) => {
          setTyping(null);
          const written = String(text ?? "").trim();
          // Backspacing to an empty field is not a request for zero.
          if (written === "") return;
          const typed = Number(written);
          if (!Number.isFinite(typed)) return;
          const next = snapRange(min, max, step, valueOf(typed));
          move(next);
          flush(next);
        },
        [flush, max, min, percent, step, move],
      );

      const fill = Math.max(0, Math.min(100, ((draft - min) / (max - min)) * 100));
      const fillText = Math.round(fill * 10) / 10 + "%";
      const canRevert = Number.isFinite(fallback) && Math.abs(draft - fallback) > 1e-9;

      return h(
        "div",
        { className: "se-set-slider" },
        h("input", {
          type: "range",
          className: "se-set-range",
          min,
          max,
          step,
          value: draft,
          disabled: Boolean(disabled),
          // The accent segment of the track: what says where the handle is without measuring two pixels against a hairline.
          style: { "--se-fill": fillText },
          "aria-label": t(label),
          onChange: (event) => {
            const next = Number(event.target.value);
            move(next);
            stop();
            timer.current = setTimeout(() => {
              timer.current = null;
              // A drag ends on pointerup, not on a pause: writing mid-gesture sends a number the finger is about to leave behind, and the release write then carries the same If-Match, which the host answers with revision-conflict — reloading onto the older value. The timer is for the keyboard.
              if (holding.current) return;
              flush(next);
            }, RANGE_COMMIT_MS);
          },
          onPointerDown: () => {
            holding.current = true;
          },
          // Release, key and blur all end a gesture; each is a no-op when the trailing timer already wrote the same number.
          onPointerUp: () => {
            holding.current = false;
            flush(shown.current);
          },
          onPointerCancel: () => {
            holding.current = false;
            flush(shown.current);
          },
          onKeyUp: () => flush(shown.current),
          onBlur: () => {
            holding.current = false;
            flush(shown.current);
          },
        }),
        h("input", {
          type: "number",
          className: "se-set-num",
          min: Math.round(shownOf(min)),
          max: Math.round(shownOf(max)),
          step: percent ? Number((step * 100).toFixed(6)) : step,
          value: amount,
          disabled: Boolean(disabled),
          "aria-label": t(label),
          onChange: (event) => setTyping(event.target.value),
          onKeyDown: (event) => {
            if (event.key === "Enter") commitTyped(typing);
            else if (event.key === "Escape") setTyping(null);
          },
          onBlur: () => {
            if (typing !== null) commitTyped(typing);
          },
        }),
        h("span", { className: "se-set-unit" }, suffix),
        h(
          "button",
          {
            type: "button",
            className: "se-set-revert",
            title: t("setRevertDefault"),
            "aria-label": t("setRevertDefault"),
            // Always here, so every row is the same width; inert at the default.
            disabled: disabled === true || !canRevert,
            onClick: () => {
              if (!Number.isFinite(fallback)) return;
              move(fallback);
              flush(fallback);
            },
          },
          "↺",
        ),
      );
    }
