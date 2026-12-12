    // ── Electron component ─────────────────────────────────────────────────
    // Optional runtime, installed on request: the plugin is a few dozen KB and most users never open a separate window, so the section leads with size and consequence.
    /** Whether /component/status has to be polled: install() answers only once the runtime is on disk, so the phase stays `absent` for a whole download (the host flushes `downloading` before the stream opens and rewrites the partial size once a second), and polling from the click is what turns that into a bar. Also covers a download started before this panel existed. */
    function componentPolling(phase, busy) {
      if (busy === "install") return true;
      return phase === "downloading" || phase === "verifying" || phase === "extracting";
    }

    function ComponentPanel({ t, component, onChanged, onDataChanged, onOpened }) {
      const [status, setStatus] = useState(component ?? null);
      const [busy, setBusy] = useState("");
      const [note, setNote] = useState("");
      const [error, setError] = useState("");
      // Result of the last manual scan for other plugins' runtimes: `null` is "not asked yet", which differs from "asked, none found".
      const [scan, setScan] = useState(null);

      const apply = useCallback((next) => {
        if (!next) return;
        setStatus(next);
        onChanged?.(next);
      }, [onChanged]);

      const load = useCallback(async () => {
        try {
          apply(await apiGet("/component/status"));
        } catch (failure) {
          setError(String(failure?.message ?? failure));
        }
      }, [apply]);

      useEffect(() => {
        load();
      }, [load]);

      // Poll while a phase can still change: SSE is optional and a background tab throttles it, so polling is the source of truth for the final state.
      const phase = status?.phase ?? "absent";
      const settling = phase === "downloading" || phase === "verifying" || phase === "extracting";
      const polling = componentPolling(phase, busy);
      useEffect(() => {
        if (!polling) return undefined;
        const timer = setInterval(() => { void load(); }, 500);
        return () => clearInterval(timer);
      }, [polling, load]);

      const act = useCallback(async (kind) => {
        setBusy(kind);
        setError("");
        setNote("");
        try {
          const path = kind === "install" ? "/component/install" : `/component/${kind}`;
          const result = await apiSend("POST", path, {});
          apply(result);
          // An install lands ~150 MB in the data directory and a remove takes it away, so the size row of the next group is stale.
          onDataChanged?.();
          // A remove can succeed while a locked file survives (a scanner holding it): not an error — leftovers are swept on the next start and a reinstall reuses them.
          if (kind === "remove" && result?.leftover) {
            setNote(t("setCompLeftover"));
            return;
          }
          setNote(kind === "install" ? t("setCompInstalled") : kind === "remove" ? t("setCompRemoved") : t("setCompCancelled"));
        } catch (failure) {
          setError(String(failure?.message ?? failure));
          await load();
        } finally {
          setBusy("");
        }
      }, [apply, load, onDataChanged, t]);

      const openDetached = useCallback(async () => {
        setBusy("open");
        setError("");
        try {
          await apiSend("POST", "/detached/open", { lang: uiLang() });
          setNote(t("setCompOpened"));
          // A caller that is not the settings page has something to do next (close this dialog, step the in-app panel aside); the settings window passes nothing.
          onOpened?.();
        } catch (failure) {
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [t, onOpened]);

      // The point of the scan: reuse an Electron another plugin already installed instead of 150 MB twice on one machine.
      const scanNow = useCallback(async () => {
        setBusy("scan");
        setError("");
        setNote("");
        try {
          const result = await apiGet("/component/scan");
          setScan(result);
          if (!result?.candidates?.length) setNote(t("setCompScanNone"));
        } catch (failure) {
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy("");
        }
      }, [t]);

      const borrow = useCallback(async (root) => {
        setBusy("borrow");
        setError("");
        setNote("");
        try {
          apply(await apiSend("POST", "/component/install", { borrowed: root }));
          // A borrowed runtime writes nothing here, but a remove's leftovers are swept on the way in, so the size moved anyway.
          onDataChanged?.();
          setScan(null);
          setNote(t("setCompBorrowNote"));
        } catch (failure) {
          setError(String(failure?.message ?? failure));
          await load();
        } finally {
          setBusy("");
        }
      }, [apply, load, onDataChanged, t]);

      // Same formatter as the list columns; the em dash keeps this group's blank-cell convention.
      const bytes = (value) => formatSize(value) || "—";

      const received = Number(status?.receivedBytes) || 0;
      const total = Number(status?.totalBytes) || 0;
      const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;

      return h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "se-set-row" },
          h(
            "div",
            { className: "se-set-main" },
            h("div", { className: "se-set-lbl" }, `${t("setCompStatus")} · ${
              phase === "ready" ? t("setCompReady") : phase === "error" ? t("setCompError") : phase === "absent" ? t("setCompAbsent") : t("setCompWorking")
            }`),
            h("div", { className: "se-set-hint" }, t("setCompSize", {
              download: bytes(status?.approxDownloadBytes),
              disk: bytes(status?.approxDiskBytes),
            })),
            phase === "ready" && status?.sizeBytes
              ? h("div", { className: "se-set-hint" }, `${t("setCompInstalledSize")} ${bytes(status.sizeBytes)}`)
              : null,
            // A borrowed runtime has no size of ours, so the path is the useful fact: whose tree is started.
            status?.borrowed
              ? h("div", { className: "se-set-hint" }, t("setCompBorrowedFrom", { path: status.borrowed }))
              : null,
            status?.error ? h("div", { className: "se-set-err" }, status.error) : null,
          ),
          h(
            "div",
            { className: "se-set-choices" },
            phase === "ready"
              ? [
                  h("button", { key: "open", type: "button", className: "se-set-chip on", disabled: Boolean(busy), onClick: openDetached }, t("setCompOpen")),
                  h("button", { key: "remove", type: "button", className: "se-set-chip", disabled: Boolean(busy), onClick: () => act("remove") }, status?.borrowed ? t("setCompForget") : t("setCompRemove")),
                ]
              : phase === "downloading"
                ? [h("button", { key: "cancel", type: "button", className: "se-set-chip", disabled: Boolean(busy), onClick: () => act("cancel") }, t("setCompCancel"))]
                : [
                    h("button", { key: "install", type: "button", className: "se-set-chip on", disabled: Boolean(busy), onClick: () => act("install") }, phase === "error" ? t("setCompRetry") : t("setCompDownload")),
                    // The cheap alternative to 150 MB: start another plugin's Electron; nothing is written into it.
                    h("button", { key: "scan", type: "button", className: "se-set-chip", disabled: Boolean(busy), onClick: () => { void scanNow(); } }, t("setCompScan")),
                  ],
          ),
        ),
        busy === "install" || settling || phase === "error"
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                // Drawn by hand: a native <progress> shows no visible indeterminate run in this theme, and the first second of a download has no byte count.
                phase === "downloading" || (busy === "install" && phase === "absent")
                  ? h(
                      "div",
                      {
                        className: "se-set-progress" + (percent === null ? " indeterminate" : ""),
                        role: "progressbar",
                        "aria-valuemin": 0,
                        "aria-valuemax": 100,
                        "aria-valuenow": percent ?? undefined,
                      },
                      h("span", {
                        className: "se-set-progress-fill",
                        style: percent === null ? null : { width: percent + "%" },
                      }),
                    )
                  : null,
                h(
                  "div",
                  { className: "se-set-hint" },
                  phase === "downloading"
                    ? total > 0
                      ? t("setCompDownloading", { percent: String(percent ?? 0), done: bytes(received), total: bytes(total) })
                      : t("setCompDownloadingUnknown", { done: bytes(received) })
                    : phase === "verifying"
                      ? t("setCompVerifying")
                      : phase === "extracting"
                        ? t("setCompExtracting")
                        : busy === "install"
                          ? t("setCompWorking")
                          : status?.error ?? "",
                ),
              ),
            )
          : null,
        // Scan hits, one row each: the version says which is newer, the path whose plugin it came from.
        (scan?.candidates ?? []).map((candidate) =>
          h(
            "div",
            { className: "se-set-row", key: `borrow:${candidate.root}` },
            h(
              "div",
              { className: "se-set-main" },
              h("div", { className: "se-set-lbl" }, candidate.electronVersion ? `Electron ${candidate.electronVersion}` : "Electron"),
              h("div", { className: "se-set-hint" }, candidate.root),
            ),
            h(
              "div",
              { className: "se-set-choices" },
              h(
                "button",
                { type: "button", className: "se-set-chip on", disabled: Boolean(busy), onClick: () => { void borrow(candidate.root); } },
                t("setCompBorrow"),
              ),
            ),
          ),
        ),
        note ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-note" }, note)) : null,
        error ? h("div", { className: "se-set-row" }, h("div", { className: "se-set-err" }, error)) : null,
      );
    }

    /** The settings page's card: the installer under its own caption. */
    function ComponentGroup({ t, component, onChanged, onDataChanged }) {
      return h(
        "div",
        { className: "se-set-grp" },
        h(
          "div",
          { className: "se-set-h" },
          t("setGroupComponent"),
          h("span", { className: "se-set-note", style: { marginLeft: "8px", fontWeight: 400 } }, t("setComponentFor")),
        ),
        h(ComponentPanel, { t, component, onChanged, onDataChanged }),
      );
    }

    /** The installer, asked for where it is needed: the detached window is one click away and used to answer with a pointer into settings, while this dialog draws the same ComponentPanel against the same endpoints and copy — one installer, no drifting second one. `onOpened` is the caller's follow-up once opening the window succeeded. @param {{ onChanged?: (status: any) => void, onOpened?: () => void }} [options] */
    function openComponentDialog(options) {
      dialogStore.open({
        kind: "panel",
        title: ST("setGroupComponent"),
        wide: true,
        closeLabel: T("关闭"),
        render: () =>
          h(
            "div",
            { className: "se-set-grp" },
            h(ComponentPanel, {
              t: ST,
              onChanged: options?.onChanged,
              // The window is open: the dialog has been answered, and leaving it over a panel that is stepping aside would repeat a finished question.
              onOpened: () => {
                dialogStore.settle(false);
                options?.onOpened?.();
              },
            }),
          ),
      });
    }

    // ── update notes (release notes) ───────────────────────────────────────
    // A document, not copy in this bundle: the host reads docs/changelog/<language>.md (English, then Chinese) and hands back blocks, so rewording is a file edit, not a rebuild (src/domain/notes.js parses the markdown subset, src/host/changelog.js picks the file).
    // Drawn through SeModal, not DialogHost: the settings window mounts no panel dialog host, and the announcement must not paint over the app's own dialog tier.
    function notesRuns(runs) {
      return (Array.isArray(runs) ? runs : []).map((run, index) => {
        if (run.bold) return h("strong", { key: index }, run.text);
        if (run.code) return h("code", { key: index, className: "se-notes-code" }, run.text);
        return run.text;
      });
    }

    /** One parsed block → one element. Kinds: h / p / list / hr. */
    function NotesBlock({ block }) {
      if (block.kind === "hr") return h("div", { className: "se-notes-rule" });
      if (block.kind === "h") {
        const level = Math.min(Math.max(Number(block.level) || 2, 2), 4);
        return h("div", { className: "se-notes-h" + level }, notesRuns(block.runs));
      }
      if (block.kind === "list") {
        const items = (Array.isArray(block.items) ? block.items : []).map((item, at) => h("li", { key: at }, notesRuns(item)));
        return block.ordered ? h("ol", { className: "se-notes-list" }, items) : h("ul", { className: "se-notes-list" }, items);
      }
      return h("p", { className: "se-notes-p" }, notesRuns(block.runs));
    }

    function NotesModal({ t, notes, phase, error, opening, linkError, onClose, onOpen }) {
      // Esc: DSH's Modal owns that key but the local fallback does not, and closing twice is a no-op; `window` is already the narrow scope for the settings page.
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [onClose]);

      const blocks = Array.isArray(notes?.blocks) ? notes.blocks : [];

      // Star, issues and close ride in the frame's footer, past the gap.
      const footer = [
        h(
          "button",
          { key: "star", type: "button", className: "se-set-chip se-notes-chip on", disabled: opening !== "", onClick: () => onOpen("star") },
          h(Icon, { name: "star", size: 13 }),
          t("setStarGo"),
        ),
        h(
          "button",
          { key: "issues", type: "button", className: "se-set-chip se-notes-chip", disabled: opening !== "", onClick: () => onOpen("issues") },
          h(Icon, { name: "chat", size: 13 }),
          t("setIssueGo"),
        ),
        linkError ? h("span", { key: "link", className: "se-set-err" }, t("setLinkFailed", { reason: linkError })) : null,
        h("span", { key: "gap", className: "se-notes-gap" }),
        h("button", { key: "close", type: "button", className: "se-set-chip", onClick: onClose }, t("setNotesClose")),
      ];

      // The document's first line carries the version, so it titles the frame; the plain label is the fallback.
      return h(
        SeModal,
        { title: notes?.title || t("setNotes"), wide: true, onClose, footer },
        h(
          "div",
          { className: "se-notes-body" },
          blocks.map((block, index) => h(NotesBlock, { key: index, block })),
          phase === "loading" && blocks.length === 0 ? h("div", { className: "se-set-hint" }, t("setNotesLoading")) : null,
          phase === "error" ? h("div", { className: "se-set-err" }, t("setNotesFailed", { reason: error })) : null,
        ),
      );
    }

    /** Say what changed, once per version, at startup: mounted with the sidebar entry (see FooterAction), because a user who never opens the explorer still updated. The version rides on /release-notes itself, so deciding costs one small read and the notes are in hand when the answer is "show"; a failed read stays silent and records nothing, so the next launch tries again. */
    function NotesGate({ t }) {
      const [shown, setShown] = useState(null);
      const [opening, setOpening] = useState("");
      const [linkError, setLinkError] = useState("");

      useEffect(() => {
        if (notesLayer.asked) return undefined;
        let cancelled = false;
        // Deliberately late (NOTES_DELAY_MS); also keeps a sidebar remount in the first frames from starting a second request.
        // Onboarding goes first: on a fresh install both want the screen in the same second, so this waits until the tour is closed or `settled` (`GUIDE_HANDOFF_MS` covers a settings read that never answers).
        let timer = 0;
        const startedAt = Date.now();
        const attempt = () => {
          if (cancelled || notesLayer.asked) return;
          const waiting = !guideLayer.settled && Date.now() - startedAt < GUIDE_HANDOFF_MS;
          if (guideLayer.open || waiting) {
            timer = setTimeout(attempt, GUIDE_POLL_MS);
            return;
          }
          notesLayer.asked = true;
          apiGet(notesPath(t))
            .then((data) => {
              if (cancelled) return;
              if (notesDecision(data?.version, data?.seen) === "idle") return;
              notesLayer.open = true;
              setShown(data);
            })
            .catch(() => {
              /* nothing recorded: the next launch asks again */
            });
        };
        timer = setTimeout(attempt, NOTES_DELAY_MS);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, []);

      /** Close the layer and mark this version delivered: only a read that produced blocks counts, or an empty document would burn the announcement for good. The write is fire-and-forget — a failure costs one announcement on the next launch, not worth a message. */
      const close = useCallback(() => {
        notesLayer.open = false;
        if (Array.isArray(shown?.blocks) && shown.blocks.length > 0) {
          apiSend("POST", "/release-notes/seen", { version: shown.version }, { ifMatch: false }).catch(() => {});
        }
        setShown(null);
      }, [shown]);

      /** Star / issue from inside the layer: the host owns the URLs (allowlist). */
      const openLink = useCallback(async (target) => {
        setOpening(target);
        setLinkError("");
        try {
          await apiSend("POST", "/about/open", { target }, { ifMatch: false });
        } catch (failure) {
          setLinkError(String(failure?.message ?? failure));
        } finally {
          setOpening("");
        }
      }, []);

      if (!shown) return null;
      return portalFragment([
        h(NotesModal, {
          t,
          notes: shown,
          phase: "ready",
          error: "",
          opening,
          linkError,
          onClose: close,
          onOpen: openLink,
        }),
      ]);
    }

    // ── about ──────────────────────────────────────────────────────────────
    // Which build this is, whether a newer one exists, where the project lives: none of it touches the settings document (cache clearing moved to the data directory group, which measures those bytes).
    // Update check and links go through the host: api.github.com sends no CORS headers and the detached window denies window.open, so the client names a target and the host's allowlist resolves it.
    function AboutGroup({ t, version }) {
      const [check, setCheck] = useState({ phase: "idle", data: null, error: "" });
      const [opening, setOpening] = useState("");
      const [linkError, setLinkError] = useState("");
      const [notes, setNotes] = useState({ phase: "idle", data: null, error: "" });
      const [notesOpen, setNotesOpen] = useState(false);

      const checkUpdate = useCallback(async (force) => {
        setCheck((previous) => ({ ...previous, phase: "checking", error: "" }));
        try {
          const data = await apiGet("/update" + (force ? "?force=1" : ""));
          setCheck({ phase: "ready", data, error: "" });
        } catch (failure) {
          setCheck({ phase: "error", data: null, error: String(failure?.message ?? failure) });
        }
      }, []);


      const open = useCallback(async (target) => {
        setOpening(target);
        setLinkError("");
        try {
          await apiSend("POST", "/about/open", { target }, { ifMatch: false });
        } catch (failure) {
          setLinkError(String(failure?.message ?? failure));
        } finally {
          setOpening("");
        }
      }, []);

      // Read per open, not once per mount: the file is what the user edits when the wording is wrong, and a dialog showing the mount-time parse is the bug the file exists to avoid.
      const showNotes = useCallback(async () => {
        setNotesOpen(true);
        setNotes((previous) => ({ phase: "loading", data: previous.data, error: "" }));
        try {
          const data = await apiGet(notesPath(t));
          setNotes({ phase: "ready", data, error: "" });
        } catch (failure) {
          setNotes({ phase: "error", data: null, error: String(failure?.message ?? failure) });
        }
      }, [t]);

      const hideNotes = useCallback(() => setNotesOpen(false), []);

      const versionText = version ? "v" + String(version).replace(/^v/i, "") : "-";
      const update = check.data;


      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupAbout")),

        h(
          SetRow,
          { label: t("setVersion") },
          h("span", { className: "se-set-ver" }, versionText),
          h(
            "button",
            {
              type: "button",
              className: "se-set-chip",
              disabled: check.phase === "checking",
              onClick: () => checkUpdate(check.phase !== "idle"),
            },
            check.phase === "checking" ? t("setChecking") : t("setCheckUpdate"),
          ),
        ),

        h(
          SetRow,
          { label: t("setNotes"), hint: t("setNotesHint") },
          h("button", { type: "button", className: "se-set-chip", onClick: showNotes }, t("setNotesOpen")),
        ),

        update && update.hasUpdate
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-lbl" }, t("setUpdateAvailable", { version: update.latest })),
                update.publishedAt
                  ? h("div", { className: "se-set-hint" }, formatDate(Date.parse(update.publishedAt) || 0, Date.now()))
                  : null,
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "se-set-chip on",
                  disabled: opening !== "",
                  onClick: () => open("releases"),
                },
                t("setDownload"),
              ),
            )
          : null,
        update && !update.hasUpdate
          ? h(
              "div",
              { className: "se-set-row" },
              h(
                "div",
                { className: "se-set-main" },
                h("div", { className: "se-set-note" }, update.latest === null ? t("setUpdateNone") : t("setUpdateLatest")),
              ),
            )
          : null,
        check.phase === "error"
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: "se-set-err" }, t("setUpdateFailed", { reason: check.error }))),
            )
          : null,


        h(
          SetRow,
          { label: t("setStar"), hint: t("setStarHint") },
          h(
            "button",
            { type: "button", className: "se-set-chip", disabled: opening !== "", onClick: () => open("star") },
            t("setStarGo"),
          ),
        ),

        h(
          SetRow,
          { label: t("setIssue") },
          h(
            "button",
            { type: "button", className: "se-set-chip", disabled: opening !== "", onClick: () => open("issues") },
            t("setIssueGo"),
          ),
        ),

        linkError
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: "se-set-err" }, t("setLinkFailed", { reason: linkError }))),
            )
          : null,

        notesOpen
          ? h(NotesModal, {
              t,
              notes: notes.data,
              phase: notes.phase,
              error: notes.error,
              opening,
              linkError,
              onClose: hideNotes,
              onOpen: open,
            })
          : null,
      );
    }

    // ── clear data (danger) ────────────────────────────────────────────────
    // The only irreversible action: a press opens a confirmation whose typed word rides with the request; the gate is enforced host-side too (src/host/reset.js) — this is the shape of the promise, not the lock on it.
    // Not `dialogs.ask`: the settings window mounts no panel dialog host, so a dialog opened from here would have nothing to draw it.
    function DangerGroup({ t, onReset }) {
      const [open, setOpen] = useState(false);
      const [typed, setTyped] = useState("");
      const [busy, setBusy] = useState(false);
      const [done, setDone] = useState("");
      const [error, setError] = useState("");

      const start = () => {
        setOpen(true);
        setTyped("");
        setDone("");
        setError("");
      };

      const cancel = () => {
        setOpen(false);
        setTyped("");
      };

      // The host trims and compares the same way; here it only decides when the red button wakes up.
      const confirmed = typed.trim() === "DELETE";

      const run = useCallback(async () => {
        setBusy(true);
        setError("");
        try {
          /* Not a settings write: the document is about to stop existing, so an If-Match would be a 409 waiting to happen. */
          const data = await apiSend("POST", "/data/reset", { confirm: typed.trim() }, { ifMatch: false });
          setDone(formatSize(data?.freedBytes ?? 0));
          setOpen(false);
          setTyped("");
          // Every control above came from the deleted document: re-read so the page shows the defaults now on disk.
          onReset?.();
        } catch (failure) {
          setError(String(failure?.message ?? failure));
        } finally {
          setBusy(false);
        }
      }, [typed, onReset]);

      return h(
        "div",
        { className: "se-set-grp se-set-danger" },
        h("div", { className: "se-set-h" }, t("setGroupDanger")),
        h(
          SetRow,
          { label: t("setReset"), hint: t("setResetHint") },
          h(
            "button",
            { type: "button", className: "se-set-chip danger", disabled: busy || open, onClick: start },
            t("setResetGo"),
          ),
        ),
        open
          ? h(
              "div",
              { className: "se-set-reset" },
              h("div", { className: "se-set-hint" }, t("setResetTyped")),
              h("input", {
                className: "se-set-input",
                value: typed,
                placeholder: t("setResetPlaceholder"),
                maxLength: 32,
                spellCheck: false,
                autoFocus: true,
                "aria-label": t("setResetTyped"),
                onChange: (event) => {
                  setTyped(event.target.value);
                  setError("");
                },
                onKeyDown: (event) => {
                  if (event.key === "Enter" && confirmed && !busy) {
                    event.preventDefault();
                    run();
                  }
                },
              }),
              h(
                "button",
                { type: "button", className: "se-set-chip", disabled: busy, onClick: cancel },
                t("setResetCancel"),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "se-set-chip danger" + (confirmed ? " on" : ""),
                  disabled: busy || !confirmed,
                  onClick: run,
                },
                busy ? t("setResetBusy") : t("setResetConfirm"),
              ),
            )
          : null,
        done
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: "se-set-note" }, t("setResetDone", { size: done }))),
            )
          : null,
        error
          ? h(
              "div",
              { className: "se-set-row" },
              h("div", { className: "se-set-main" }, h("div", { className: "se-set-err" }, t("setResetFailed", { reason: error }))),
            )
          : null,
      );
    }
