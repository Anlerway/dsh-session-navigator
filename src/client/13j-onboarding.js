    // ── first-run tour ─────────────────────────────────────────────────────
    // A new install — and any install upgrading from a build without a tour — is asked the questions that decide where the plugin lives (default open mode, entry, whether it takes the left sidebar over, whether the sessions strip is on, whether the detached window shows a wallpaper), shown the one thing the settings page cannot show (where the switch hides in DSH's own workspace header), offered the dim correction that only matters over a wallpaper, and closed on a page that repeats the answers back.
    // The tour asks and gets out of the way: every answer is written the moment it is clicked, so skipping never loses a choice already made, and finishing only records that this version has been seen.

    /** The tour this build shows, named by the release it ships in and recorded as `shell.guide.seen` (src/domain/settings.js): a document written before the key existed reads as "", so a fresh install and a 1.2.x upgrade both see the tour once, and a later build renaming this asks again — the only way a new first-run question can arrive without a second settings page. It names a tour, not an install: 1.4.0 is the first build whose tour asks about the wallpaper switch as well. */
    const GUIDE_VERSION = "1.4.0";

    /** The scrim's ceiling, repeated from MAX_DIM in src/domain/settings.js because the client bundle cannot import the domain module; the host clamps it anyway. */
    const GUIDE_DIM = 0.8;

    /** The steps, in the order they are walked. The questions about where the plugin lives come first, the
     * correction that only matters over a wallpaper next (`dim`), then each feature added in its release, and
     * everything a later build adds lands just above `done`: a returning user handed only the new step walks it
     * and falls straight onto the closing page instead of back through the answers they gave a version ago. */
    const GUIDE_STEPS = Object.freeze(["welcome", "open", "entry", "sidebar", "switch", "dim", "strip", "wallpaper", "done"]);

        /**
     * Is `seen` older than `current`? A dotted-numeric compare: anything that is not a number counts as 0 and missing parts are 0, so "1.3" < "1.3.1" and a hand-edited "abc" < every real version.
     * @param {string} seen
     * @param {string} current
     * @returns {boolean}
     */
    function guideVersionLess(seen, current) {
      const parts = (value) =>
        String(value ?? "")
          .trim()
          .split(".")
          .map((part) => {
            const number = Number.parseInt(part, 10);
            return Number.isFinite(number) && number > 0 ? number : 0;
          });
      const left = parts(seen);
      const right = parts(current);
      const length = Math.max(left.length, right.length);
      for (let index = 0; index < length; index += 1) {
        const a = left[index] ?? 0;
        const b = right[index] ?? 0;
        if (a !== b) return a < b;
      }
      return false;
    }

        /**
     * Offer the tour, or leave the user alone: `idle` only when the recorded name is this build's own, `offer` otherwise. The recorded value names the tour that was finished, so anything else — nothing recorded, an older tour, or a name this build does not know (a build from another branch, a rollback) — means *this* tour has not been walked. Comparing order alone would silence the tour for a document written by a build numbered ahead of this one.
     * @param {string} seen
     * @returns {"offer" | "idle"}
     */
    function guideDecision(seen) {
      return String(seen ?? "").trim() === GUIDE_VERSION ? "idle" : "offer";
    }

    /** The version whose tour asked everything except the strip: a user recorded at or past it has answered
     * the earlier questions once and is shown only the newer steps. */
    const GUIDE_START_SEEN = "1.3.0";

    /** The first public tour each later question arrived in, in step order. 1.3.1 was an internal build, so
     * users upgrade from 1.3.0 straight to 1.4.0 and both new questions arrive in this tour: a 1.3.0 document
     * lands on the strip and then walks the wallpaper, while an unknown later name lands on the newest step. */
    const GUIDE_ARRIVED = Object.freeze([
      ["strip", "1.4.0"],
      ["wallpaper", "1.4.0"],
    ]);

    /**
     * Where a returning user's tour opens: a document that finished an older tour lands on the first step this
     * build added since, and everything else — a fresh install, a document older than the strip question — starts at
     * the welcome card. A document recorded at this build's own name is never offered, so its start never shows.
     * @param {string} seen the recorded `shell.guide.seen`
     * @returns {number} the index into `GUIDE_STEPS`
     */
    function guideStartStep(seen) {
      const recorded = String(seen ?? "").trim();
      if (!recorded || guideVersionLess(recorded, GUIDE_START_SEEN)) return 0;
      if (recorded === GUIDE_VERSION) return 0;
      for (const [name, version] of GUIDE_ARRIVED) {
        if (guideVersionLess(recorded, version)) {
          const index = GUIDE_STEPS.indexOf(name);
          return index < 0 ? 0 : index;
        }
      }
      const newest = GUIDE_STEPS.indexOf(GUIDE_ARRIVED[GUIDE_ARRIVED.length - 1][0]);
      return newest < 0 ? 0 : newest;
    }

    /** The tour layer: on screen, already asked this page load, and whether the notes' hand-off has settled.
     * Module scope for the same reason as `notesLayer`: the layer is mounted with the sidebar entry, which DSH remounts on every layout switch, and a tour the user closed must not come back on the next render; `open` is also what the panel's keyboard guard reads. `settled` gates the notes — it flips once the tour has made up its mind (closed by the user, nothing to ask, or a settings read that failed), until when the answer "show it" may still be in flight. */
    const guideLayer = { open: false, asked: false, settled: false };

    /** How long after startup the tour appears: shorter than the notes' 3 s, because this is a question rather than an announcement, and the host's own shell, the sidebar and the entry still land in the first second, so it waits just long enough not to paint over a window that is still assembling. */
    const GUIDE_DELAY_MS = 1400;

    /** One settings write, fire-and-forget by the caller's choice. */
    function writeGuideSetting(patch) {
      return apiSend("PUT", "/settings", patch, { ifMatch: false });
    }

    /** How to switch, drawn rather than photographed: a screenshot would go stale the moment the host moves its header and would be ten files for ten languages, and the picture is the point (the tour has to show *where* the switch sits), so it is drawn from the panel's own tokens and labelled by the same dictionary. */
    function GuideSwitchArt() {
      const dot = (number) => h("span", { className: "se-guide-art-dot" }, number);
      return h(
        "div",
        { className: "se-guide-art" },
        h(
          "div",
          { className: "se-guide-art-rail" },
          h(
            "div",
            { className: "se-guide-art-head" },
            h("span", { className: "se-guide-art-caption" }, T("common.workspace")),
            h("span", { className: "se-guide-art-btn is-hot" }, h(Icon, { name: "list", size: 12 })),
          ),
          h(
            "div",
            { className: "se-guide-art-row" },
            h(Icon, { name: "folder", size: 11 }),
            h("span", { className: "se-guide-art-name" }, T("guide.frontend")),
          ),
          h(
            "div",
            { className: "se-guide-art-row is-active" },
            h(Icon, { name: "chat", size: 11 }),
            h("span", { className: "se-guide-art-name" }, T("common.sessions")),
          ),
        ),
        h(
          "div",
          { className: "se-guide-art-legend" },
          h("span", { className: "se-guide-art-item" }, dot(1), h("span", null, T("guide.buttonRightWorkspacesHeaderOneClickSwaps"))),
        ),
      );
    }

    /** The strip above the conversation, drawn as the row it really is: three tabs side by side inside one band,
     * the current one filled and underlined, one plain, one finished with the green dot, each carrying the × the
     * opened mode puts on it — and the conversation's own title bar right underneath, because the question is
     * *where* this row lands, not what a tab is. The two things a picture cannot say (what the dot reports, how
     * the two modes differ) are numbered beside it. */
    function GuideStripArt() {
      const dot = (number) => h("span", { className: "se-guide-art-dot" }, number);
      const tab = (key, extra, width) =>
        h(
          "span",
          { key, className: "se-guide-tab" + (extra ? " " + extra : "") },
          h("span", { className: "se-guide-tab-dot" }),
          guideLine(width),
          h("span", { className: "se-guide-tab-x" }, "×"),
        );
      return h(
        "div",
        { className: "se-guide-art" },
        h(
          "div",
          { className: "se-guide-strip" },
          h(
            "div",
            { className: "se-guide-tabs" },
            tab("current", "is-current is-run", "54%"),
            tab("idle", "", "42%"),
            tab("done", "is-done", "48%"),
          ),
          h(
            "div",
            { className: "se-guide-strip-head" },
            guideLine("38%"),
            h("span", { className: "se-guide-gap" }),
            h("span", { className: "se-guide-art-btn" }, h(Icon, { name: "list", size: 11 })),
          ),
        ),
        h(
          "div",
          { className: "se-guide-art-legend" },
          h("span", { className: "se-guide-art-item" }, dot(1), h("span", null, T("guide.twoModesSortedRecentSessionAppendedOpen"))),
          h("span", { className: "se-guide-art-item" }, dot(2), h("span", null, T("guide.dotReportsStateSlowPulseRunningFast"))),
        ),
      );
    }

    /** A grey stand-in for a line of text inside an illustration. */
    function guideLine(width) {
      return h("span", { className: "se-guide-line", style: { width } });
    }

    /** The host's workspace rail, drawn small: a caption bar and a few rows. */
    function guideRail(rows) {
      return h(
        "div",
        { className: "se-guide-rail" },
        h("span", { className: "se-guide-rail-cap" }),
        Array.from({ length: rows }, (_, index) =>
          h(
            "span",
            { key: index, className: "se-guide-rail-row" + (index === 0 ? " is-first" : "") },
            h(Icon, { name: "folder", size: 9 }),
            guideLine(index === 0 ? "58%" : "44%"),
          ),
        ),
      );
    }

    /** One plate: the picture, then the answer it stands for. */
    function guideCard(key, label, picked, shot, parts) {
      return h(
        "div",
        { key, className: "se-guide-card" + (picked ? " is-pick" : "") },
        h("div", { className: "se-guide-shot " + shot }, ...(parts ?? [])),
        h("span", { className: "se-guide-card-cap" }, label),
      );
    }

    /** A window inside one of those plates: a title bar and an empty body. */
    function guideWindow(extra) {
      return h("div", { className: "se-guide-win" + (extra ? " " + extra : "") }, h("span", { className: "se-guide-win-bar" }));
    }

    /** The picture for each step: drawn, never photographed, because a screenshot is one file per theme, goes stale the first time the host moves a button, and a picture carrying words would need ten of them. Shapes plus the labels the step already owns say the same thing in the reader's language and follow the accent. @param {{ step: string, picked: { open: string, entry: string, sidebar: string, strip: boolean, dim: number } }} props */
    function GuideScene({ step, picked }) {
      if (step === "switch") return h(GuideSwitchArt);
      if (step === "strip") return h(GuideStripArt);
      if (step === "welcome") {
        return h(
          "div",
          { className: "se-guide-scene" },
          h(
            "div",
            { className: "se-guide-scene-win" },
            h("span", { className: "se-guide-scene-title" }, guideLine("34%")),
            h(
              "div",
              { className: "se-guide-scene-split" },
              guideRail(3),
              h(
                "div",
                { className: "se-guide-scene-panel" },
                guideLine("72%"),
                guideLine("52%"),
                guideLine("64%"),
                guideLine("38%"),
              ),
            ),
          ),
        );
      }
      if (step === "open") {
        return h(
          "div",
          { className: "se-guide-scene-row" },
          [
            ["panel", T("guide.overlayPanel"), "is-over", [guideWindow("is-host"), guideWindow("is-inner")]],
            ["detached", T("guide.separateWindow"), "is-pair", [guideWindow(), guideWindow("is-second")]],
            ["docked", T("guide.dockedRight"), "is-dock", null],
          ].map(([value, label, shape, parts]) =>
            guideCard(value, label, picked.open === value, shape, parts),
          ),
        );
      }
      if (step === "entry") {
        const lit = picked.entry === "both" ? ["sidebar", "ball"] : [picked.entry];
        return h(
          "div",
          { className: "se-guide-scene-row is-two" },
          [
            ["sidebar", T("guide.bottomLeftSidebar"), "is-entry is-rail"],
            ["ball", T("guide.floatingBall"), "is-entry is-ballpit"],
          ].map(([value, label, shape]) =>
            h(
              "div",
              { key: value, className: "se-guide-card" + (lit.includes(value) ? " is-pick" : "") },
              h(
                "div",
                { className: "se-guide-shot " + shape },
                value === "sidebar"
                  ? [
                      h(
                        "span",
                        { key: "rows", className: "se-guide-side" },
                        [0, 1, 2].map((row) =>
                          h("span", { key: row, className: "se-guide-line", style: { width: row === 0 ? "82%" : "58%" } }),
                        ),
                      ),
                      h("span", { key: "hit", className: "se-guide-hit is-wide" }),
                    ]
                  : h("span", { className: "se-guide-hit is-ball" }),
              ),
              h("span", { className: "se-guide-card-cap" }, label),
            ),
          ),
        );
      }
      if (step === "sidebar") {
        return h(
          "div",
          { className: "se-guide-scene-row is-two" },
          [
            ["native", T("guide.keepNativeList"), "is-list"],
            ["tree", T("guide.useFolderTree"), "is-list is-tree"],
          ].map(([value, label, shape]) =>
            h(
              "div",
              { key: value, className: "se-guide-card" + (picked.sidebar === value ? " is-pick" : "") },
              h(
                "div",
                { className: "se-guide-shot " + shape },
                Array.from({ length: 4 }, (_, index) =>
                  h(
                    "span",
                    {
                      key: index,
                      className: "se-guide-li" + (value === "tree" && index > 1 ? " is-in" : ""),
                    },
                    h(
                      Icon,
                      { name: value === "tree" && index < 2 ? "folder" : "chat", size: 9 },
                    ),
                    guideLine(index % 2 === 0 ? "62%" : "44%"),
                  ),
                ),
              ),
              h("span", { className: "se-guide-card-cap" }, label),
            ),
          ),
        );
      }
      // The dim correction: the same panel over the same wallpaper, twice.
      const clean = picked.dim >= GUIDE_DIM;
      return h(
        "div",
        { className: "se-guide-scene-row is-two" },
        [
          ["0%", false],
          ["80%", true],
        ].map(([label, isClean]) =>
          h(
            "div",
            {
              key: String(label),
              className: "se-guide-card" + (Boolean(isClean) === clean ? " is-pick" : ""),
            },
            h(
              "div",
              { className: "se-guide-shot is-wall" + (isClean ? " is-clean" : "") },
              h(
                "span",
                { className: "se-guide-sheet" },
                guideLine("64%"),
                guideLine("46%"),
                guideLine("58%"),
              ),
            ),
            h("span", { className: "se-guide-card-cap" }, label),
          ),
        ),
      );
    }

    /** One answer in a tour step: a card the user presses, which writes itself immediately. @param {{ active: boolean, title: string, hint?: string, busy?: boolean, onPick: () => void }} props */
    function GuideChoice({ active, title, hint, busy, onPick }) {
      return h(
        "button",
        {
          type: "button",
          className: "se-guide-choice" + (active ? " is-active" : ""),
          "aria-pressed": active,
          disabled: busy === true,
          onClick: onPick,
        },
        h(
          "span",
          { className: "se-guide-choice-text" },
          h("span", { className: "se-guide-choice-title" }, title),
          hint ? h("span", { className: "se-guide-choice-hint" }, hint) : null,
        ),
        active ? h("span", { className: "se-guide-choice-mark" }, h(Icon, { name: "check", size: 12 })) : null,
      );
    }

    /** The tour itself. @param {{ initial: { open: string, entry: string, sidebar: string, strip: boolean, stripMode: string, dim: number, wallpaper: boolean }, start?: number, onClose: () => void }} props `start` is the step a returning user lands on (see guideStartStep); a fresh install opens at the welcome card. */
    function GuideWizard({ initial, start, onClose }) {
      const [index, setIndex] = useState(typeof start === "number" ? start : 0);
      const [picked, setPicked] = useState({
        open: initial.open,
        entry: initial.entry,
        sidebar: initial.sidebar,
        strip: initial.strip === true,
        stripMode: initial.stripMode === "opened" ? "opened" : "recent",
        dim: initial.dim,
        wallpaper: initial.wallpaper === true,
      });
      const [busy, setBusy] = useState("");
      const [error, setError] = useState("");
      const step = GUIDE_STEPS[index];
      const total = GUIDE_STEPS.length;

      /** Write one answer: the local copy follows the store only after the write lands, so a failed save shows the error and leaves the previous choice standing instead of claiming a state the document does not have. */
      const choose = useCallback(
        async (field, value) => {
          setBusy(field);
          setError("");
          try {
            if (field === "sidebar") {
              await setSidebarMode(value);
            } else if (field === "open") {
              await writeGuideSetting({ shell: { open: { mode: value } } });
              openMode.mode = normalizeOpenMode(value);
            } else if (field === "entry") {
              await writeGuideSetting({ shell: { entry: { mode: value } } });
              entryMode.set(value);
            } else if (field === "dim") {
              await writeGuideSetting({ shell: { modal: { dim: value } } });
            } else if (field === "strip") {
              await writeGuideSetting({ shell: { strip: { enabled: value } } });
              // The row above the conversation reads this store, not the settings document: without the
              // local set, turning the switch on in the tour leaves a panel that is already open showing
              // nothing, which reads as "the switch does nothing".
              stripPrefs.set({ ...stripPrefs.snapshot(), enabled: value });
            } else if (field === "stripMode") {
              await writeGuideSetting({ shell: { strip: { mode: value } } });
              stripPrefs.set({ ...stripPrefs.snapshot(), mode: value });
            } else if (field === "wallpaper") {
              await writeGuideSetting({ wallpaper: { enabled: value } });
            }
            setPicked((previous) => ({ ...previous, [field]: value }));
          } catch (failure) {
            setError(T("guide.save", { reason: String(failure?.message ?? failure) }));
          } finally {
            setBusy("");
          }
        },
        [],
      );

      const go = useCallback(
        (delta) => {
          setIndex((current) => Math.max(0, Math.min(total - 1, current + delta)));
        },
        [total],
      );

      const head = (title, body) =>
        h(
          "div",
          { className: "se-guide-head" },
          h("span", { className: "se-guide-title" }, title),
          body ? h("p", { className: "se-guide-body" }, body) : null,
        );

      const bodyOf = () => {
        if (step === "welcome") {
          return h(
            "div",
            { className: "se-guide-welcome" },
            h("span", { className: "se-guide-mark" }, h("img", { className: "se-guide-mark-img", src: API + "/ui/icon.png", alt: "", width: 24, height: 24 })),
            head(T("guide.welcomeSessionExplorer")),
            h(GuideScene, { step, picked }),
          );
        }
        if (step === "open") {
          const options = [
            ["panel", T("guide.overlayPanel"), T("guide.showsInsideDshWindow")],
            ["detached", T("guide.separateWindow"), T("guide.separateWindowProcessWindows")],
            ["docked", T("guide.dockedRight"), T("guide.opensRightSidebar")],
          ];
          return h(
            "div",
            null,
            head(T("guide.opens"), T("guide.opensDefault")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-choices" },
              options.map(([value, title, hint]) =>
                h(GuideChoice, {
                  key: value,
                  active: picked.open === value,
                  title: title,
                  hint: hint,
                  busy: busy === "open",
                  onPick: () => void choose("open", value),
                }),
              ),
            ),
          );
        }
        if (step === "entry") {
          const options = [
            ["sidebar", T("guide.bottomLeftSidebar")],
            ["ball", T("guide.floatingBall")],
            ["both", T("guide.both")],
            ["off", T("common.close")],
          ];
          return h(
            "div",
            null,
            head(T("guide.entrySits"), T("guide.configurableEntryPoint")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-grid" },
              options.map(([value, title]) =>
                h(GuideChoice, {
                  key: value,
                  active: picked.entry === value,
                  title: title,
                  busy: busy === "entry",
                  onPick: () => void choose("entry", value),
                }),
              ),
            ),
            h("p", { className: "se-guide-note" }, T("guide.stillWorksCtrlShiftEOpensPanel")),
          );
        }
        if (step === "sidebar") {
          return h(
            "div",
            null,
            head(T("guide.workspaceSidebar"), T("guide.replacesHostListWorkspacesTreeWorkspaceFolders")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-choices" },
              h(GuideChoice, {
                active: picked.sidebar === "native",
                title: T("guide.keepNativeList"),
                hint: T("guide.workspaceListStaysExactly"),
                busy: busy === "sidebar",
                onPick: () => void choose("sidebar", "native"),
              }),
              h(GuideChoice, {
                active: picked.sidebar === "tree",
                title: T("guide.useFolderTree"),
                busy: busy === "sidebar",
                onPick: () => void choose("sidebar", "tree"),
              }),
            ),
          );
        }
        if (step === "switch") {
          return h(
            "div",
            null,
            head(T("guide.switch")),
            h(GuideScene, { step, picked }),
          );
        }
        if (step === "dim") {
          // The only step whose answer is a number, not a word.
          return h(
            "div",
            null,
            head(T("guide.transparencyFix"), T("guide.usePluginTransparencySeeThroughWindowGlassBackground")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-choices" },
              h(GuideChoice, {
                active: picked.dim >= GUIDE_DIM,
                title: T("guide.turnScrim"),
                busy: busy === "dim",
                onPick: () => void choose("dim", picked.dim >= GUIDE_DIM ? 0 : GUIDE_DIM),
              }),
            ),
          );
        }
        if (step === "strip") {
          return h(
            "div",
            null,
            head(T("guide.sessionsStrip"), T("guide.switchSessionsRowTabsTopConversationLike")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-choices" },
              h(GuideChoice, {
                active: picked.strip === true,
                title: T("guide.enableTabStrip"),
                hint: T("guide.aboveConversationHeaderOneTabPerSession"),
                busy: busy === "strip",
                onPick: () => void choose("strip", true),
              }),
              h(GuideChoice, {
                active: picked.strip === false,
                title: T("guide.notNowTabStrip"),
                hint: T("guide.turnLaterSessionTabsSettings"),
                busy: busy === "strip",
                onPick: () => void choose("strip", false),
              }),
            ),
            // the second question only exists once the row is on: "recent" keeps a fixed count of the sessions
            // touched last, "opened" appends a tab per conversation opened in this window, the way a browser does.
            picked.strip === true
              ? h(
                  "div",
                  { className: "se-guide-choices" },
                  h(GuideChoice, {
                    active: picked.stripMode !== "opened",
                    title: T("guide.recentSessionFixedCount"),
                    busy: busy === "stripMode",
                    onPick: () => void choose("stripMode", "recent"),
                  }),
                  h(GuideChoice, {
                    active: picked.stripMode === "opened",
                    title: T("guide.appendOpened"),
                    busy: busy === "stripMode",
                    onPick: () => void choose("stripMode", "opened"),
                  }),
                )
              : null,
          );
        }
        if (step === "wallpaper") {
          return h(
            "div",
            null,
            head(T("guide.wallpaper"), T("guide.dynamicWallpaperBehindDetachedWindowWallpaperEngine")),
            h(
              "div",
              { className: "se-guide-choices" },
              h(GuideChoice, {
                active: picked.wallpaper === true,
                title: T("guide.turnOnWallpaper"),
                busy: busy === "wallpaper",
                onPick: () => void choose("wallpaper", true),
              }),
              h(GuideChoice, {
                active: picked.wallpaper === false,
                title: T("guide.notNowWallpaper"),
                busy: busy === "wallpaper",
                onPick: () => void choose("wallpaper", false),
              }),
            ),
          );
        }
        // The closing page: two lines and nothing to answer. Every choice was written the moment it was clicked,
        // so a recap here would repeat a settings page the footer already offers one click away.
        return h("div", null, head(T("guide.basicSetupDoneStartExploringFreely"), T("guide.featuresSettings")));
      };

      const last = index === total - 1;
      const footer = [
        last
          ? null
          : h("button", { key: "skip", type: "button", className: "se-guide-chip quiet", onClick: onClose }, T("guide.skipTour")),
        h("span", { key: "gap", className: "se-guide-gap" }),
        index > 0
          ? h("button", { key: "back", type: "button", className: "se-guide-chip", onClick: () => go(-1) }, T("guide.back"))
          : null,
        last
          ? h(
              "button",
              {
                key: "settings",
                type: "button",
                className: "se-guide-chip",
                onClick: () => {
                  onClose();
                  void openNativeSettings("session-navigator", slotT(null)("navLabel"));
                },
              },
              T("guide.finishOpenSettings"),
            )
          : null,
        h(
          "button",
          {
            key: "next",
            type: "button",
            className: "se-guide-chip primary",
            disabled: busy !== "",
            onClick: last ? onClose : () => go(1),
          },
          last ? T("guide.got") : index === 0 ? T("guide.startTour") : T("guide.next"),
        ),
      ];

      return h(
        SeModal,
        { title: T("guide.gettingStarted"), wide: true, onClose, footer },
        h(
          "div",
          { className: "se-guide" },
          h(
            "div",
            {
              className: "se-guide-dots",
              role: "progressbar",
              "aria-valuemin": 1,
              "aria-valuemax": total,
              "aria-valuenow": index + 1,
              "aria-label": T("guide.step", { index: index + 1, total }),
            },
            GUIDE_STEPS.map((name, dot) =>
              h("span", { key: name, className: "se-guide-dot" + (dot <= index ? " is-on" : "") }),
            ),
          ),
          bodyOf(),
          error ? h("p", { className: "se-guide-err" }, error) : null,
        ),
      );
    }

    /** The tour, mounted with the sidebar entry (see FooterAction): it is about the plugin, not the panel, so it has to land at startup for a user who never opened the explorer at all. Decision rides on one small settings read and a failed read is silent — a startup modal about a broken settings file would be worse than the silence. @param {{ t: (key: string, params?: any) => string }} props */
    function GuideGate() {
      const [setup, setSetup] = useState(null);

      useEffect(() => {
        if (guideLayer.asked) return undefined;
        let cancelled = false;
        const timer = setTimeout(() => {
          if (cancelled || guideLayer.asked) return;
          guideLayer.asked = true;
          apiGet("/settings")
            .then((payload) => {
              if (cancelled) return;
              const shell = payload?.settings?.shell ?? {};
              const wallpaper = payload?.settings?.wallpaper ?? {};
              if (guideDecision(shell?.guide?.seen) === "idle") {
                guideLayer.settled = true;
                return;
              }
              guideLayer.open = true;
              setSetup({
                open: normalizeOpenMode(shell?.open?.mode),
                entry: ENTRY_MODES.includes(shell?.entry?.mode) ? shell.entry.mode : "sidebar",
                sidebar: shell?.sidebar?.mode === "tree" ? "tree" : "native",
                strip: shell?.strip?.enabled === true,
                stripMode: shell?.strip?.mode === "opened" ? "opened" : "recent",
                dim: Number(shell?.modal?.dim) || 0,
                wallpaper: wallpaper?.enabled === true,
                start: guideStartStep(shell?.guide?.seen),
              });
            })
            .catch(() => {
              /* nothing recorded: the next launch asks again */
              guideLayer.settled = true;
            });
        }, GUIDE_DELAY_MS);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, []);

      /** Close the tour and record this version: skipping and finishing land here alike, because the tour is a one-time offer and a user who skipped asked not to be asked again; the write is fire-and-forget, since a failure only costs one more offer on the next launch. */
      const close = useCallback(() => {
        guideLayer.open = false;
        guideLayer.settled = true;
        setSetup(null);
        writeGuideSetting({ shell: { guide: { seen: GUIDE_VERSION } } }).catch(() => {});
      }, []);

      if (!setup) return null;
      return portalFragment([h(GuideWizard, { initial: setup, start: setup.start, onClose: close })]);
    }
