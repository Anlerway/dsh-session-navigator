    // ── Search index ───────────────────────────────────────────────────────
    // The search scope can include session *content*, which no listing can answer: those words live
    // in the logs, so the host reads them into an index — the only derived thing this plugin stores
    // besides caches, whose disk and startup cost is the user's to decide. Rebuild and delete are
    // actions, not settings: they bypass save(), where a revision conflict would refuse a delete.
    function IndexGroup({ t, settings, saving, save }) {
      const [status, setStatus] = useState({ phase: "loading", data: null, error: "" });
      const [busy, setBusy] = useState("");
      const [following, setFollowing] = useState(false);
      const [outcome, setOutcome] = useState(null);

      const refresh = useCallback(async () => {
        try {
          const data = await apiGet("/search/index");
          setStatus({ phase: "ready", data, error: "" });
          return data;
        } catch (failure) {
          setStatus({ phase: "error", data: null, error: String(failure?.message ?? failure) });
          return null;
        }
      }, []);

      useEffect(() => {
        refresh();
      }, [refresh]);

      const pending = status.data?.pending ?? 0;
      const building = pending > 0;

      // Follow a build while there is one: the host spends a bounded slice per request, so the page
      // keeps asking only while the answer says there is more, never polling a finished index.
      useEffect(() => {
        if (!building) return undefined;
        const timer = setTimeout(() => {
          refresh();
        }, 700);
        return () => clearTimeout(timer);
      }, [building, pending, refresh]);

      // A rebuild finished (the queue drained): report what is on disk now instead of leaving a
      // stalled "rebuilding" label on screen.
      useEffect(() => {
        if (!following || !status.data) return;
        if ((status.data.pending ?? 0) > 0) return;
        setFollowing(false);
        setOutcome({
          kind: "note",
          text: t("setIndexRebuildDone", {
            done: status.data.indexed ?? 0,
            total: status.data.total ?? 0,
            size: formatSize(status.data.cache?.bytes ?? 0),
          }),
        });
      }, [following, status.data, t]);

      const rebuild = useCallback(async () => {
        setBusy("rebuild");
        setOutcome(null);
        setFollowing(true);
        try {
          const data = await apiSend("POST", "/search/index/rebuild", {}, { ifMatch: false });
          setStatus({
            phase: "ready",
            data: {
              indexed: data?.indexed ?? 0,
              total: data?.total ?? 0,
              pending: data?.pending ?? 0,
              cache: data?.cache ?? null,
              building: true,
            },
            error: "",
          });
        } catch (failure) {
          setFollowing(false);
          setOutcome({ kind: "err", text: t("setIndexFailed", { reason: String(failure?.message ?? failure) }) });
        } finally {
          setBusy("");
        }
      }, [t]);

      const clear = useCallback(async () => {
        setBusy("clear");
        setOutcome(null);
        setFollowing(false);
        try {
          const data = await apiSend("POST", "/search/index/clear", {}, { ifMatch: false });
          // The host has just forgotten everything, so the page says so without re-asking: a
          // refresh would report the same numbers late and could race a rebuild started in between.
          setStatus({
            phase: "ready",
            data: { indexed: 0, total: status.data?.total ?? 0, pending: 0, cache: data?.cache ?? { bytes: 0 }, building: false },
            error: "",
          });
          const freed = data?.freedBytes ?? 0;
          setOutcome({
            kind: "note",
            text: freed > 0 ? t("setIndexCleared", { size: formatSize(freed) }) : t("setIndexClearedNone"),
          });
        } catch (failure) {
          setOutcome({ kind: "err", text: t("setIndexFailed", { reason: String(failure?.message ?? failure) }) });
        } finally {
          setBusy("");
        }
      }, [status.data, t]);

      // One switch is left, and it is about *when*, not whether: the index file is a derived
      // artefact in the plugin's data directory and is always kept, because the fast answer after a
      // restart is the whole point. The choice is idle building (`setIndexIdle`).
      const idleOn = settings.search?.indexIdle === true;
      const bytes = status.data?.cache?.bytes ?? 0;
      const indexed = status.data?.indexed ?? 0;
      const total = status.data?.total ?? 0;
      const busyWith = busy !== "";

      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupSearch")),


        // Idle building (`setIndexIdle`): fill the index in slices while the user reads the list,
        // instead of in front of their first search.
        h(
          SetRow,
          { label: t("setIndexIdle"), hint: t("setIndexIdleHint") },
          h(SetSwitch, {
            on: idleOn,
            disabled: saving || busyWith,
            title: t("setIndexIdle"),
            onToggle: (value) => save({ search: { indexIdle: value } }),
          }),
        ),

        // Where the index stands: the host's own numbers, so a rebuild can be watched rather than
        // guessed at.
        h(
          "div",
          { className: "se-set-row" },
          h(
            "div",
            { className: "se-set-main" },
            h(
              "div",
              { className: "se-set-lbl" },
              t("setIndexProgress", { done: indexed, total, size: formatSize(bytes) }),
            ),
          ),
        ),

        h(
          SetRow,
          { label: t("setIndexRebuild"), hint: t("setIndexRebuildHint") },
          h(
            "button",
            { type: "button", className: "se-set-chip", disabled: busyWith || saving, onClick: rebuild },
            busy === "rebuild" || following ? t("setIndexRebuilding") : t("setIndexRebuildGo"),
          ),
        ),

        h(
          SetRow,
          { label: t("setIndexClear"), hint: t("setIndexClearHint") },
          h(
            "button",
            { type: "button", className: "se-set-chip", disabled: busyWith || saving, onClick: clear },
            busy === "clear" ? t("setIndexClearing") : t("setIndexClearGo"),
          ),
        ),

        outcome
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: outcome.kind === "err" ? "se-set-err" : "se-set-note" }, outcome.text),
              ),
            )
          : null,
        status.phase === "error"
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-err" }, t("setIndexFailed", { reason: status.error })),
              ),
            )
          : null,
      );
    }

    // AI fields: which model writes them, which fields it is asked for, and the one button that
    // fills in what is missing. The pickers come from the host's catalogue (/summarize/catalog),
    // never a list kept here; the effort row exists only for models that describe efforts.
    function SummaryGroup({ t, settings, saving, save }) {
      const store = useSummaries();
      const [catalog, setCatalog] = useState({ phase: "loading", data: null, error: "" });
      const [note, setNote] = useState(null);
      const [busy, setBusy] = useState("");
      const lang = t("aiLang") === "en" ? "en" : "zh";
      const wasRunning = useRef(false);

      const loadCatalog = useCallback(async (refresh) => {
        try {
          const data = await apiGet("/summarize/catalog" + (refresh ? "?refresh=1" : ""));
          setCatalog({ phase: "ready", data, error: "" });
          return data;
        } catch (failure) {
          setCatalog({ phase: "error", data: null, error: String(failure?.message ?? failure) });
          return null;
        }
      }, []);

      useEffect(() => {
        loadCatalog(false);
      }, [loadCatalog]);

      const state = store.state;
      const running = state?.running === true;

      // The batch just ended while this page was watching: say what happened instead of leaving a
      // stalled "12/12" on screen.
      useEffect(() => {
        if (wasRunning.current && !running) {
          setNote(
            state && (state.done ?? 0) + (state.failed ?? 0) > 0
              ? { kind: state.failed > 0 ? "err" : "note", text: t("aiRunDone", { done: formatCount(state.done ?? 0), failed: formatCount(state.failed ?? 0) }) }
              : null,
          );
        }
        wasRunning.current = running;
      }, [running, state, t]);

      const providers = catalog.data?.providers ?? [];
      // A document written by an older host (or a fixture) has no summary section, and the page must
      // still render: every read below goes through this normalized view.
      const summarySettings = settings.summary ?? {};
      const fields = { title: true, description: true, tags: true, ...(summarySettings.fields ?? {}) };
      const chosenProvider = providers.find((entry) => entry.id === summarySettings.provider) ?? providers[0] ?? null;
      const models = chosenProvider?.models ?? [];
      const chosenModel = models.find((entry) => entry.id === summarySettings.model) ?? models[0] ?? null;
      const efforts = chosenModel?.efforts ?? [];
      const chosenEffort = efforts.some((entry) => entry.id === summarySettings.effort) ? summarySettings.effort : "";
      const pending = store.pending.length;
      const spend = store.spend;
      const stored = Object.keys(store.sessions ?? {}).length;

      const runPending = useCallback(async () => {
        setBusy("run");
        setNote(null);
        summaryStore.clearError();
        try {
          const next = await summaryStore.startPending(lang);
          setNote(
            next?.total > 0
              ? { kind: "note", text: t("aiQueued", { count: formatCount(next.total) }) }
              : null,
          );
        } catch (failure) {
          // "Nothing pending" is an answer, not a fault: it is what the button means on a library
          // that is already covered.
          const message = String(failure?.message ?? failure);
          setNote({ kind: /nothing-pending|都已经有描述和标签/.test(message) ? "note" : "err", text: /nothing-pending|都已经有描述和标签/.test(message) ? t("aiNothingPending") : t("aiFailed", { reason: message }) });
        } finally {
          setBusy("");
        }
      }, [lang, t]);

      const stop = useCallback(async () => {
        setBusy("stop");
        try {
          await summaryStore.cancel();
          setNote({ kind: "note", text: t("aiStopped") });
        } catch (failure) {
          setNote({ kind: "err", text: t("aiFailed", { reason: String(failure?.message ?? failure) }) });
        } finally {
          setBusy("");
        }
      }, [t]);

      const showError = (store.error || state?.lastError || catalog.error || "") !== "";

        // Model: one dropdown listing every provider's models under the provider's name, because a
        // model id only means something inside its provider and splitting the pair asked the user to
        // decide twice (chips also stop being readable at 20 models).
        const storedRoute = summarySettings.provider !== "" || summarySettings.model !== "";
        const storedKnown = providers.some(
          (provider) => provider.id === summarySettings.provider && provider.models.some((model) => model.id === summarySettings.model),
        );
        // A gone stored route shows a placeholder rather than the first model on the list: a select
        // that silently re-points looks like a choice the user made, and the next save makes it one.
        const modelValue =
          chosenProvider && chosenModel ? (storedRoute && !storedKnown ? "" : `${chosenProvider.id}\u001f${chosenModel.id}`) : "";
        const modelOptions = [];
        if (storedRoute && !storedKnown) {
          // The stored route is not in this catalogue — the profile changed, or that provider is
          // down — so show what is stored instead of letting the select jump to the first model.
          modelOptions.push(h("option", { key: "stale", value: "" }, `${summarySettings.provider || "?"} / ${summarySettings.model || "?"}`));
        }
        for (const provider of providers) {
          modelOptions.push(
            h(
              "optgroup",
              { key: provider.id, label: provider.name },
              provider.models.map((model) =>
                h("option", { key: `${provider.id}\u001f${model.id}`, value: `${provider.id}\u001f${model.id}` }, model.name || model.id),
              ),
            ),
          );
        }
        if (modelOptions.length === 0) modelOptions.push(h("option", { key: "none", value: "" }, t("aiModelNone")));

        return h(
          "div",
          { className: "se-set-grp" },
          h("div", { className: "se-set-h" }, t("setGroupAi")),

          h(
            SetRow,
            {
              label: t("aiModel"),
              hint: models.length === 0 ? t("aiModelNone") : chosenModel?.description || t("aiModelHint"),
            },
            h(
              "select",
              {
                className: "se-set-select",
                "aria-label": t("aiModel"),
                value: modelOptions.length === 0 ? "" : modelValue,
                disabled: saving || providers.length === 0,
                onChange: (event) => {
                  const [provider, model] = String(event.target.value).split("\u001f");
                  if (!provider || !model) return;
                  // Effort is dropped on purpose: the words belong to the adapter that defined them,
                  // and "high" on one model is not "high" on another. The default is the honest
                  // answer after a switch.
                  save({ summary: { provider, model, effort: "" } });
                },
              },
              modelOptions,
            ),
          ),

          // Effort: the adapter's own list, plus the empty string for the default. Offering a word
          // this model does not define would be a lie the host then has to drop on the way in.
          efforts.length > 0
            ? h(
                SetRow,
                { label: t("aiEffort"), hint: t("aiEffortHint") },
                h(
                  "select",
                  {
                    className: "se-set-select",
                    "aria-label": t("aiEffort"),
                    value: chosenEffort,
                    disabled: saving,
                    onChange: (event) => save({ summary: { effort: String(event.target.value) } }),
                  },
                  h("option", { key: "default", value: "", title: t("aiEffortDefaultHint") }, t("aiEffortDefault")),
                  efforts.map((effort) => h("option", { key: effort.id, value: effort.id }, effort.name || effort.id)),
                ),
              )
            : null,
        // Fields: what the model is asked to *produce*. The conversation is not a switch — it is the
        // input, always — and the title is the one field that can stay off for the sweep and still be
        // generated per row from the context menu.
        h(
          SetRow,
          { label: t("aiFields"), hint: t("aiFieldsHint") },
          h(
            "div",
            { className: "se-set-choices" },
            [
              ["title", t("aiFieldTitle")],
              ["description", t("aiFieldDescription")],
              ["tags", t("aiFieldTag")],
            ].map(([key, label]) =>
              h(
                "button",
                {
                  key,
                  type: "button",
                  className: "se-set-chip" + (fields[key] ? " on" : ""),
                  "aria-pressed": fields[key] === true,
                  disabled: saving,
                  onClick: () => save({ summary: { fields: { [key]: !fields[key] } } }),
                },
                label,
              ),
            ),
          ),
        ),

        // Fill in what is missing: the count is on the button, so pressing it is never a guess about
        // how much work it means.
        h(
          SetRow,
          { label: t("aiRunPending"), hint: t("aiRunPendingHint", { pending: formatCount(pending), summaries: formatCount(stored) }) },
          h(
            "div",
            { className: "se-set-choices" },
            running
              ? h("button", { type: "button", className: "se-set-chip", disabled: busy !== "", onClick: stop }, t("aiStop"))
              : h(
                  "button",
                  {
                    type: "button",
                    className: "se-set-chip",
                    disabled: saving || busy !== "" || pending === 0,
                    title: pending === 0 ? t("aiNothingPending") : "",
                    onClick: runPending,
                  },
                  t("aiRunNow", { count: formatCount(pending) }),
                ),
            h(
              "button",
              { type: "button", className: "se-set-chip", disabled: saving, onClick: () => loadCatalog(true) },
              t("aiRefreshModels"),
            ),
          ),
        ),

        // Progress, live, from the same host queue the status bar reads.
        running
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-lbl" }, t("aiRunning", { done: formatCount(state?.done ?? 0), total: formatCount(state?.total ?? 0) })),
                state?.current
                  ? h("div", { className: "se-set-hint" }, t("aiRunningCurrent", { title: state.current.title || state.current.id }))
                  : null,
              ),
            )
          : null,

        // Lifetime spend: the ledger on the same page as the switch that causes it. Tokens, not
        // money — the price of a token is the provider's business and this plugin does not know it.
        h(
          "div",
          { className: "se-set-row" },
          h(
            "div",
            { className: "se-set-main" },
            h(
              "div",
              { className: "se-set-lbl" },
              t("aiSpend", {
                tokens: formatCompact(spend?.totalTokens ?? 0),
                input: formatCompact(spend?.inputTokens ?? 0),
                output: formatCompact(spend?.outputTokens ?? 0),
              }),
            ),
            h("div", { className: "se-set-hint" }, t("aiSpendHint", { runs: formatCount(spend?.runs ?? 0), failed: formatCount(spend?.failures ?? 0) })),
          ),
        ),

        note
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: note.kind === "err" ? "se-set-err" : "se-set-note" }, note.text)),
            )
          : null,
        showError
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-err" }, t("aiFailed", { reason: store.error || state?.lastError || catalog.error })),
              ),
            )
          : null,
      );
    }

    function SettingsSection(props) {
      const t = typeof props.t === "function" ? props.t : identityT;
      const [boot, setBoot] = useState({ phase: "loading", data: null, error: null });
      const [saving, setSaving] = useState(false);
      const [error, setError] = useState("");
      const [note, setNote] = useState("");
      // The size of the data directory is drawn by another group, but a component install
      // (~150 MB) and cache clearing both write into it from other groups: they bump this counter
      // instead of each fetching /datadir, so one reader owns one number.
      const [dataTick, setDataTick] = useState(0);
      const bumpData = useCallback(() => setDataTick((count) => count + 1), []);

      const load = useCallback(async () => {
        try {
          const data = await apiGet("/settings");
          // The settings page can be the *first* surface a user opens, so it
          // learns the settings counter here instead of waiting for /bootstrap.
          if (Number.isFinite(data?.revision)) revisions.settings = data.revision;
          // UI language: the page is drawn in the language it is choosing, and this is the read that
          // tells it which one that is.
          applyUiLang(data?.settings);
          // Launcher position: opening settings is also a moment to reconcile the footer with the
          // document, in case another window wrote it last.
          entryMode.set(data?.settings?.shell?.entry?.mode);
          entryPhysics.set(data?.settings?.shell?.entry?.physics);
          entryStyle.set(data?.settings?.shell?.entry?.style);
          entryMode.readAt = Date.now();
          setBoot({ phase: "ready", data, error: null });
        } catch (failure) {
          setBoot({ phase: "error", data: null, error: String(failure?.message ?? failure) });
        }
      }, []);

      useEffect(() => {
        load();
      }, [load]);

      // Every control writes immediately — there is no OK button — so a setting never sits in a
      // half-applied state. Writes queue instead of racing, because two PUTs in flight cite the same
      // If-Match and the loser gets revision-conflict, which a slider shows as the number jumping
      // back; a gesture that ends mid-write waits for it and then sends the fresher number.
      const writer = useRef(Promise.resolve());
      const outstanding = useRef(0);
      const save = useCallback(
        (patch) => {
          outstanding.current += 1;
          setSaving(true);
          const run = async () => {
            setError("");
            setNote("");
            try {
              const result = await apiSend("PUT", "/settings", patch);
              setBoot((previous) =>
                previous.data
                  ? { ...previous, data: { ...previous.data, settings: result.settings, revision: result.revision } }
                  : previous,
              );
              // The header strip's button style is drawn outside this page, so the saved choice is
              // pushed into its store now instead of waiting for the strip's next mount.
              headerStyle.set(result.settings?.shell?.header);
              menuPrefs.set(result.settings?.shell?.menu);
              keyBindings.set(result.settings?.keys?.bindings);
              headerStyle.readAt = Date.now();
              menuPrefs.readAt = Date.now();
              // The recent-session strip is drawn in the host's conversation header and mounts once per
              // conversation, so the same push is what makes its switch answer while the strip is on
              // screen: without it, turning the strip off left the row drawn until the conversation
              // was replaced.
              stripPrefs.set(result.settings?.shell?.strip);
              stripPrefs.readAt = Date.now();
              // Launcher position belongs to the footer, also outside this page, so the ball appears
              // or disappears the moment the pick lands.
              entryMode.set(result.settings?.shell?.entry?.mode);
              entryPhysics.set(result.settings?.shell?.entry?.physics);
              entryStyle.set(result.settings?.shell?.entry?.style);
              entryMode.readAt = Date.now();
              // Sidebar: the swap is a slot registration that lives in the footer's store, so
              // without this push the rail would keep the old browser until the next boot.
              sidebarMode.set(result.settings?.shell?.sidebar?.mode);
              sidebarMode.setEntry(result.settings?.shell?.sidebar?.entry !== false);
              sidebarMode.readAt = Date.now();
              // UI language: every label here comes from T(), so applying the saved choice repaints
              // the page in place.
              applyUiLang(result.settings);
              setNote(t("setSaved"));
              // The saved document, so a control that keeps its own draft sees what the host holds
              // instead of guessing.
              return result.settings ?? true;
            } catch (failure) {
              setError(String(failure?.message ?? failure));
              // Another surface wrote settings while this page was open, so the revision held here is
              // dead and every later control would 409 on the same stale If-Match: re-read it.
              if (failure?.code === "revision-conflict") await load();
              return false;
            } finally {
              outstanding.current -= 1;
              if (outstanding.current === 0) setSaving(false);
            }
          };
          const answer = writer.current.then(run, run);
          writer.current = answer.then(
            () => {},
            () => {},
          );
          return answer;
        },
        [load, t],
      );

      const settings = boot.data?.settings ?? null;
      const actualDir = boot.data?.dataDir ?? "";
      // Whether the detached window is selectable; refreshed by the component group below.
      const componentReady = (boot.data?.capabilities?.component ?? "absent") === "ready";

      if (!settings) {
        return h(
          "div",
          { className: "se-set" },
          h(
            "div",
            { className: "se-set-grp" },
            h("div", { className: "se-set-h" }, boot.phase === "error" ? t("setFailed") : t("setLoading")),
            boot.error ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-err" }, boot.error)) : null,
          ),
        );
      }

      const shell = settings.shell;
      const modal = shell.modal;
      // Collapse subagents: a switch read through one normaliser so it never sits on an unknown
      // value an older settings file could carry.
      const collapseSubagents = settings.list.collapseSubagents !== false;
      const hideBlank = settings.list.hideBlank !== false;
      // Absent on a document written before the open-mode key existed; the floating panel is the
      // default everywhere else, so it is what is shown here too.
      const openChoice = normalizeOpenMode(shell.open?.mode);
      // The right dock is DSH's own service: a build without it cannot offer the chip, and the row
      // says why instead of letting the user pick an answer that falls back at launch time.
      const canDock = dockAvailable();
      // Button style and the per-button switches are read by FeatureGroup straight off
      // `shell.header`, which normalisation has already made safe. Launcher position is absent on a
      // document written before the key existed, and the sidebar footer is what those builds had.
      const entryChoice = ENTRY_MODES.includes(shell.entry?.mode) ? shell.entry.mode : "sidebar";
      // Physics: on unless the document says otherwise — a ball that falls is the behaviour the
      // control was built around, not an opt-in extra.
      const physicsChoice = shell.entry?.physics !== false;
      // Ball style: five known faces; anything else (an old document, a hand-edited file) shows the
      // folder, which is the image always served.
      const ballChoice = BALL_STYLES.includes(shell.entry?.style) ? shell.entry.style : "folder";
      // UI language: "auto" when the document says so or predates the key; a code this build cannot
      // draw normalizes to "", which means follow DSH and is what the panel does in that case.
      const uiChoice = normalizeLang(settings.ui?.lang) || "auto";

      return h(
        "div",
        { className: "se-set" },
        // Open mode comes first, because it is what the user feels every time they press the
        // launcher. The detached window is one this plugin owns and needs the Electron component, so
        // that chip is offered-but-off until the component group below reports ready.
        h(
          "div",
          { className: "se-set-grp" },
          h("div", { className: "se-set-h" }, t("setGroupOpen")),
          h(
            SetRow,
            { label: t("setOpenMode"), hint: t("setOpenModeHint") },
            h(SetChips, {
              value: openChoice,
              disabled: saving,
              options: [
                { value: "panel", label: t("setOpenPanel"), title: t("setOpenPanelHint") },
                {
                  value: "detached",
                  label: t("setOpenDetached"),
                  title: componentReady ? t("setOpenDetachedHint") : t("setOpenDetachedBlocked"),
                  disabled: !componentReady,
                },
                {
                  value: "docked",
                  label: t("setOpenDocked"),
                  title: canDock ? t("setOpenDockedHint") : t("setOpenDockedBlocked"),
                  disabled: !canDock,
                },
              ],
              onPick: (mode) => save({ shell: { open: { mode } } }),
            }),
          ),
          openChoice === "detached" && !componentReady
            ? h("div", { className: "se-set-warn" }, t("setOpenDetachedBlocked"))
            : null,
          openChoice === "docked" && !canDock
            ? h("div", { className: "se-set-warn" }, t("setOpenDockedBlocked"))
            : null,
          // Launcher position is where the launcher is drawn, not where it opens: the ball is a
          // second surface for the same press, so it belongs beside the open mode, not under display.
          h(
            SetRow,
            { label: t("setEntry"), hint: t("setEntryHint") },
            h(SetChips, {
              value: entryChoice,
              disabled: saving,
              options: [
                { value: "sidebar", label: t("setEntrySidebar") },
                { value: "ball", label: t("setEntryBall") },
                { value: "both", label: t("setEntryBoth") },
                // Off means no launcher at all; the open-panel shortcut is what keeps the panel
                // reachable, which is why it ships in the default table rather than as an opt-in.
                { value: "off", label: t("setEntryOff"), title: t("setEntryOffHint") },
              ],
              onPick: (mode) => save({ shell: { entry: { mode } } }),
            }),
          ),
          // Physics is the ball's behaviour, not its address, so it sits under the launcher
          // position, where it only means anything while a ball is drawn.
          h(
            SetRow,
            { label: t("setEntryPhysics"), hint: t("setEntryPhysicsHint") },
            h(SetSwitch, {
              on: physicsChoice,
              disabled: saving,
              title: t("setEntryPhysics"),
              onToggle: (physics) => save({ shell: { entry: { physics } } }),
            }),
          ),
          // Ball style: what the ball is made of. Stacked, because five 58px faces and their names
          // do not fit beside a hint, and the pictures are the point.
          h(
            SetRow,
            { label: t("setBallStyle"), hint: t("setBallStyleHint"), stack: true },
            h(SetBallStyles, {
              value: ballChoice,
              disabled: saving,
              options: [
                { value: "folder", label: t("setBallStyleFolder") },
                { value: "deepseek", label: t("setBallStyleDeepseek") },
                { value: "chatgpt", label: t("setBallStyleChatgpt") },
                { value: "claude", label: t("setBallStyleClaude") },
                { value: "grok", label: t("setBallStyleGrok") },
              ].map((option) => ({ ...option, src: ballArt(option.value) })),
              onPick: (style) => save({ shell: { entry: { style } } }),
            }),
          ),
        ),

        // Display: how a row spells what it already knows — a timestamp and a size. Neither changes
        // what the panel reads, only how it is written, so they stay out of the list group.
        h(
          "div",
          { className: "se-set-grp" },
          h("div", { className: "se-set-h" }, t("setGroupDisplay")),
          // UI language is the one display choice about the words rather than the numbers, so it sits
          // first — every other row here is drawn in it. A select, not chips: ten languages plus
          // follow-DSH would push a chip row past the dialog's width.
          h(
            SetRow,
            { label: t("setUiLang"), hint: t("setUiLangHint") },
            h(
              "select",
              {
                className: "se-set-select",
                "aria-label": t("setUiLang"),
                value: uiChoice,
                disabled: saving,
                onChange: (event) => save({ ui: { lang: String(event.target.value) } }),
              },
              h("option", { key: "auto", value: "auto" }, t("setUiLangAuto")),
              // A picker lists a language in its own words: `settings.langName` carries that in every
              // dictionary, so the names travel with the tables instead of sitting as literals here.
              LANGS.map((code) =>
                h("option", { key: code, value: code }, DICTS[code]?.settings?.langName ?? code),
              ),
            ),
          ),
          h(
            SetRow,
            { label: t("setDateFormat"), hint: t("setDateFormatHint") },
            h(SetChips, {
              value: settings.list.dateFormat === "relative" ? "relative" : "date",
              disabled: saving,
              options: [
                { value: "date", label: t("setDateDetail"), title: t("setDateDetailHint") },
                { value: "relative", label: t("setDateRelative"), title: t("setDateRelativeHint") },
              ],
              onPick: (dateFormat) => save({ list: { dateFormat } }),
            }),
          ),
          h(
            SetRow,
            { label: t("setSizeFormat"), hint: t("setSizeFormatHint") },
            h(SetChips, {
              value: settings.list.sizeFormat === "kb" ? "kb" : "auto",
              disabled: saving,
              options: [
                { value: "auto", label: t("setSizeAuto"), title: t("setSizeAutoHint") },
                { value: "kb", label: t("setSizeKb"), title: t("setSizeKbHint") },
              ],
              onPick: (sizeFormat) => save({ list: { sizeFormat } }),
            }),
          ),
        ),

        // Feature entries: every place this plugin adds a control to DSH's own chrome — the strip
        // above the conversation and the rows in DSH's session menu. The launcher position stays with
        // the open mode, since it decides where a launch starts, not what the chrome shows.
        h(FeatureGroup, { t, header: shell.header, menu: shell.menu, sidebar: shell.sidebar, strip: shell.strip, saving, save }),

        // List: the two switches the More menu also toggles. Here is the full explanation; the menu
        // is a shortcut to the same document.
        h(
          "div",
          { className: "se-set-grp" },
          h("div", { className: "se-set-h" }, t("setGroupList")),
          h(
            SetRow,
            { label: t("setAutoCollapse"), hint: t("setAutoCollapseHint") },
            h(SetSwitch, {
              on: settings.list.autoCollapse,
              disabled: saving,
              title: t("setAutoCollapse"),
              onToggle: (autoCollapse) => save({ list: { autoCollapse } }),
            }),
          ),
          h(
            SetRow,
            { label: t("setShowArchived"), hint: t("setShowArchivedHint") },
            h(SetSwitch, {
              on: settings.list.showArchived,
              disabled: saving,
              title: t("setShowArchived"),
              onToggle: (showArchived) => save({ list: { showArchived } }),
            }),
          ),
          // Hide blank sessions: a session that never started a turn is not a conversation — it is
          // what closing the window before typing leaves behind, and it only pads the list.
          h(
            SetRow,
            { label: t("setHideBlank"), hint: t("setHideBlankHint") },
            h(SetSwitch, {
              on: hideBlank,
              disabled: saving,
              title: t("setHideBlank"),
              onToggle: (value) => save({ list: { hideBlank: value } }),
            }),
          ),
          // Collapse subagents: the children of a delegation are not sessions the user can act on, so
          // they fold under the parent; off keeps the whole subtree visible for a reader watching.
          h(
            SetRow,
            { label: t("setSubagents"), hint: t("setSubagentsHint") },
            h(SetSwitch, {
              on: collapseSubagents,
              disabled: saving,
              title: t("setSubagents"),
              onToggle: (value) => save({ list: { collapseSubagents: value } }),
            }),
          ),
        ),

        // Search index for session content: whether it is kept, built while idle, rebuilt now or
        // dropped. Under the list group, because both are about reading the list.
        h(IndexGroup, { t, settings, saving, save }),

        // Keymap: every command the panel answers, and the keys it answers to. Also under the search
        // index, because both are about operating the list with the keyboard rather than its looks.
        h(KeymapGroup, {
          t,
          bindings: settings.keys?.bindings ?? {},
          saving,
          onSave: (bindings) => save({ keys: { bindings } }),
        }),

        // AI fields sit next to the search index because both read the library rather than style it:
        // one reads the logs to search them, the other to write a summary.
        h(SummaryGroup, { t, settings, saving, save }),

        // Panel window: how the panel's own dialog is sized, dimmed and closed — four limits that
        // only matter once a panel is on screen.
        h(
          "div",
          { className: "se-set-grp" },
          h("div", { className: "se-set-h" }, t("setGroupModal")),
          h(
            SetRow,
            { label: t("setSizing"), hint: t("setSizingHint") },
            h(SetChips, {
              value: modal.sizing,
              disabled: saving,
              options: [
                { value: "fixed", label: t("setSizingFixed"), title: t("setSizingFixedHint") },
                { value: "percent", label: t("setSizingPercent"), title: t("setSizingPercentHint") },
              ],
              onPick: (sizing) => save({ shell: { modal: { sizing } } }),
            }),
          ),
          h(
            SetRow,
            { label: t("setSize"), hint: modal.sizing === "percent" ? t("setSizePercentHint") : t("setSizeHint") },
            h(SetChips, {
              value: modal.sizing === "percent" ? modal.percent : modal.size,
              disabled: saving,
              options: modal.sizing === "percent"
                ? [
                    { value: "p50", label: t("setSizeP50") },
                    { value: "p70", label: t("setSizeP70") },
                    { value: "p85", label: t("setSizeP85") },
                    { value: "p100", label: t("setSizeP100") },
                  ]
                : [
                    { value: "sm", label: t("setSizeSm") },
                    { value: "md", label: t("setSizeMd") },
                    { value: "lg", label: t("setSizeLg") },
                    { value: "xl", label: t("setSizeXl") },
                  ],
              onPick: (value) =>
                save({ shell: { modal: modal.sizing === "percent" ? { percent: value } : { size: value } } }),
            }),
          ),
          h(
            SetRow,
            { label: t("setDim"), hint: t("setDimHint") },
            h(RangeControl, {
              t,
              label: "setDim",
              min: 0,
              max: DIM_MAX,
              step: 0.05,
              suffix: "%",
              percent: true,
              value: Number.isFinite(modal.dim) ? modal.dim : 0,
              fallback: 0,
              onCommit: (dim) => save({ shell: { modal: { dim } } }),
            }),
          ),
          h(
            SetRow,
            { label: t("setCloseOnBackdrop") },
            h(SetSwitch, {
              on: modal.closeOnBackdrop,
              disabled: saving,
              title: t("setCloseOnBackdrop"),
              onToggle: (closeOnBackdrop) => save({ shell: { modal: { closeOnBackdrop } } }),
            }),
          ),
        ),

        // Wallpaper: the picture under the panel. Only the detached window has one — inside DSH the
        // panel is a layer over DSH's own surface — so the group says so instead of pretending.
        h(WallpaperGroup, { t, settings, save, saving, onChanged: load }),

        // Electron component: the optional runtime a detached window needs. Its own section, because
        // it carries weight and a progress bar that must not mix into the presentation switches.
        h(ComponentGroup, {
          t,
          component: null,
          onDataChanged: bumpData,
          onChanged: (next) => {
            // The mode chips above were rendered from the first snapshot, so a component that just
            // became ready must enable the detached window without a reload.
            setBoot((previous) =>
              previous.data
                ? {
                    ...previous,
                    data: {
                      ...previous.data,
                      capabilities: { ...(previous.data.capabilities ?? {}), component: next.phase },
                    },
                  }
                : previous,
            );
          },
        }),

        h(DataDirGroup, { t, current: actualDir, onMigrated: load, saving, refreshToken: dataTick }),

        // About: which build this is, whether a newer one exists, and where the project lives.
        // Second to last, since only the group below cannot be undone.
        h(AboutGroup, { t, version: boot.data?.version ?? "" }),

        // Danger zone: its own section, last, because it is the only thing on this page that cannot
        // be undone, so it gets the bottom of the page to itself.
        h(DangerGroup, {
          t,
          onReset: () => {
            // Clearing the data empties the directory the size row is describing.
            load();
            bumpData();
          },
        }),

        h(
          "div",
          { className: "se-set-foot" },
          saving ? h("span", { className: "se-set-note" }, t("setSaving")) : null,
          error ? h("span", { className: "se-set-err" }, error) : null,
          !saving && !error && note ? h("span", { className: "se-set-note" }, note) : null,
        ),
      );
    }
