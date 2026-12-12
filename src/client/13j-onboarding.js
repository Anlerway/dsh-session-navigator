    // ── 使用引导 (first run) ────────────────────────────────────────────────
    // A new install — and any install upgrading from a build that had no tour —
    // is asked the three questions that decide where the plugin lives: 默认打开
    // 方式, 入口位置 and whether it takes the left sidebar over. It then shows
    // the one thing the settings page cannot show (where the switch hides in the
    // host's own 工作区 header) and offers the 透明校正 that only matters over a
    // wallpaper.
    //
    // The tour asks and gets out of the way: every answer is written the moment
    // it is clicked, so 跳过引导 never loses a choice already made, and the only
    // thing 完成 does is record that this version has been seen.

    /**
     * The version this tour belongs to.
     *
     * Recorded as `shell.guide.seen` in the settings document (see
     * src/domain/settings.js). A document written before the key existed reads
     * as "", so both a fresh install and a 1.2.x upgrade see the tour once; a
     * later build raising this number asks again, which is the only way a new
     * first-run question can be introduced without a second settings page.
     */
    const GUIDE_VERSION = "1.3.0";

    /**
     * 遮罩拉满: the scrim's ceiling, repeated from MAX_DIM in
     * src/domain/settings.js. The client bundle cannot import the domain module,
     * and the tour writes the number rather than asking for "the maximum" —
     * the host clamps it anyway.
     */
    const GUIDE_DIM = 0.8;

    /** The steps, in the order they are walked. */
    const GUIDE_STEPS = Object.freeze(["welcome", "open", "entry", "sidebar", "switch", "dim"]);

    /**
     * Is `seen` older than `current`? A dotted-numeric compare small enough to
     * read: anything that is not a number counts as 0, and missing parts are 0,
     * so "1.3" < "1.3.1" and a hand-edited "abc" < every real version.
     *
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
     * Offer the tour, or leave the user alone.
     *
     *   - `offer` — nothing recorded, or a version older than this build's:
     *     both are "this install has never been walked through".
     *   - `idle` — this version or a newer one was already finished.
     *
     * @param {string} seen
     * @returns {"offer" | "idle"}
     */
    function guideDecision(seen) {
      const recorded = String(seen ?? "").trim();
      if (!recorded) return "offer";
      return guideVersionLess(recorded, GUIDE_VERSION) ? "offer" : "idle";
    }

    /**
     * The tour layer: whether it is on screen, and whether this page load has
     * already asked about it.
     *
     * Module scope for the same reason as `notesLayer`: the layer is mounted
     * with the sidebar entry, which the host remounts on every layout switch, and
     * a tour the user closed must not come back on the next render. `open` is
     * also what the panel's keyboard guard reads.
     *
     * `settled` is the hand-off the notes are waiting for: it flips once the tour
     * has made up its mind — closed by the user, decided there is nothing to ask,
     * or given up on a settings read that failed. Until then the notes stay quiet,
     * because the answer "show it" may still be in flight.
     */
    const guideLayer = { open: false, asked: false, settled: false };

    /**
     * How long after startup the tour appears.
     *
     * Shorter than the notes' 3 s: this one is a question, not an announcement,
     * and it is the first thing a new user should see. The host's own shell, the
     * sidebar and the entry still land in the first second, so it waits just
     * long enough not to paint over a window that is still assembling.
     */
    const GUIDE_DELAY_MS = 1400;

    /** One settings write, fire-and-forget by the caller's choice. */
    function writeGuideSetting(patch) {
      return apiSend("PUT", "/settings", patch, { ifMatch: false });
    }

    /**
     * 如何切换, drawn rather than photographed.
     *
     * A screenshot would go stale the moment the host moves its header, and it
     * would be ten files for ten languages. The picture is the point — the tour
     * has to show *where* the switch sits — so it is drawn from the same tokens
     * as the panel and labelled by the same dictionary.
     *
     */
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
            h("span", { className: "se-guide-art-caption" }, T("工作区")),
            h("span", { className: "se-guide-art-btn is-hot" }, h(Icon, { name: "list", size: 12 })),
          ),
          h(
            "div",
            { className: "se-guide-art-row" },
            h(Icon, { name: "folder", size: 11 }),
            h("span", { className: "se-guide-art-name" }, T("前端")),
          ),
          h(
            "div",
            { className: "se-guide-art-row is-active" },
            h(Icon, { name: "chat", size: 11 }),
            h("span", { className: "se-guide-art-name" }, T("会话")),
          ),
        ),
        h(
          "div",
          { className: "se-guide-art-legend" },
          h("span", { className: "se-guide-art-item" }, dot(1), h("span", null, T("「工作区」标题行右侧的按钮：点击即可原生列表和文件夹树之间切换"))),
        ),
      );
    }

    /** A grey stand-in for a line of text inside an illustration. */
    function guideLine(width) {
      return h("span", { className: "se-guide-line", style: { width } });
    }

    /** The host's 工作区 rail, drawn small: a caption bar and a few rows. */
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

    /**
     * The picture for each step.
     *
     * Drawn, never photographed: a screenshot is one file per theme and would go
     * stale the first time the host moves a button, and a picture that carries
     * words would need ten of it. Shapes plus the labels the step already owns
     * say the same thing in the reader's own language and follow the accent.
     *
     * @param {{ step: string, picked: { open: string, entry: string,
     *   sidebar: string, dim: number } }} props
     */
    function GuideScene({ step, picked }) {
      if (step === "switch") return h(GuideSwitchArt);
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
            ["panel", T("浮层面板"), "is-over", [guideWindow("is-host"), guideWindow("is-inner")]],
            ["detached", T("独立窗口"), "is-pair", [guideWindow(), guideWindow("is-second")]],
            ["docked", T("停靠右侧"), "is-dock", null],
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
            ["sidebar", T("左侧边栏下部"), "is-entry is-rail"],
            ["ball", T("悬浮球"), "is-entry is-ballpit"],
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
            ["native", T("保持原生"), "is-list"],
            ["tree", T("换成工作区文件夹树"), "is-list is-tree"],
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
      // 透明校正 — the same panel over the same wallpaper, twice.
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

    /**
     * One answer in a tour step: a card the user presses, which writes itself
     * immediately.
     *
     * @param {{ active: boolean, title: string, hint?: string, busy?: boolean,
     *   onPick: () => void }} props
     */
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

    /**
     * The tour itself.
     *
     * @param {{
     *   initial: { open: string, entry: string, sidebar: string, dim: number },
     *   onClose: () => void }} props
     */
    function GuideWizard({ initial, onClose }) {
      const [index, setIndex] = useState(0);
      const [picked, setPicked] = useState(initial);
      const [busy, setBusy] = useState("");
      const [error, setError] = useState("");
      const step = GUIDE_STEPS[index];
      const total = GUIDE_STEPS.length;

      /**
       * Write one answer.
       *
       * The local copy follows the store only after the write lands, so a failed
       * save shows the error and leaves the previous choice standing instead of
       * claiming a state the document does not have.
       */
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
            }
            setPicked((previous) => ({ ...previous, [field]: value }));
          } catch (failure) {
            setError(T("保存失败：{reason}", { reason: String(failure?.message ?? failure) }));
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
            head(T("欢迎使用「会话资源管理器」")),
            h(GuideScene, { step, picked }),
          );
        }
        if (step === "open") {
          const options = [
            ["panel", T("浮层面板"), T("显示在DSH窗口上")],
            ["detached", T("独立窗口"), T("Windows模式下的独立窗口进程")],
            ["docked", T("停靠右侧"), T("打开于右侧侧边栏")],
          ];
          return h(
            "div",
            null,
            head(T("默认打开方式"), T("默认的打开方式")),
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
            ["sidebar", T("左侧边栏下部")],
            ["ball", T("悬浮球")],
            ["both", T("两个都要")],
            ["off", T("关闭")],
          ];
          return h(
            "div",
            null,
            head(T("打开入口"), T("可配置的打开入口")),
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
            h("p", { className: "se-guide-note" }, T("选「关闭」仍可以通过快捷键 Ctrl+Shift+E 打开")),
          );
        }
        if (step === "sidebar") {
          return h(
            "div",
            null,
            head(T("第三方侧边栏"), T("把 DSH 左侧的「工作区」列表换成按会话组织的工作区文件夹树；随时可以在两者之间切换。")),
            h(GuideScene, { step, picked }),
            h(
              "div",
              { className: "se-guide-choices" },
              h(GuideChoice, {
                active: picked.sidebar === "native",
                title: T("保持原生"),
                hint: T("工作区列表原样不动"),
                busy: busy === "sidebar",
                onPick: () => void choose("sidebar", "native"),
              }),
              h(GuideChoice, {
                active: picked.sidebar === "tree",
                title: T("换成工作区文件夹树"),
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
            head(T("如何切换")),
            h(GuideScene, { step, picked }),
          );
        }
        // 透明校正 — the only step whose answer is a number, not a word.
        return h(
          "div",
          null,
          head(T("透明校正"), T("如果你用 DSH 插件的透明效果（透明窗口或液态玻璃主题），请把插件弹窗背后的遮罩拉满，否则浮窗模式下文字会难以辨认")),
          h(GuideScene, { step, picked }),
          h(
            "div",
            { className: "se-guide-choices" },
            h(GuideChoice, {
              active: picked.dim >= GUIDE_DIM,
              title: T("把遮罩拉满"),
              busy: busy === "dim",
              onPick: () => void choose("dim", picked.dim >= GUIDE_DIM ? 0 : GUIDE_DIM),
            }),
          ),
        );
      };

      const last = index === total - 1;
      const footer = [
        last
          ? null
          : h("button", { key: "skip", type: "button", className: "se-guide-chip quiet", onClick: onClose }, T("跳过引导")),
        h("span", { key: "gap", className: "se-guide-gap" }),
        index > 0
          ? h("button", { key: "back", type: "button", className: "se-guide-chip", onClick: () => go(-1) }, T("上一步"))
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
              T("完成并打开设置"),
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
          last ? T("知道了") : index === 0 ? T("开始引导") : T("下一步"),
        ),
      ];

      return h(
        SeModal,
        { title: T("使用引导"), wide: true, onClose, footer },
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
              "aria-label": T("第 {index} 步，共 {total} 步", { index: index + 1, total }),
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

    /**
     * 使用引导, mounted with the sidebar entry (see FooterAction): the tour is
     * about the plugin, not about the panel, so it has to land at startup for a
     * user who has never opened the explorer at all.
     *
     * The decision rides on one small settings read — the same document the
     * launch path already fetches — and a failed read is silent: a startup modal
     * about a broken settings file would be worse than the silence, and nothing
     * is recorded, so the next launch asks again.
     *
     * @param {{ t: (key: string, params?: any) => string }} props
     */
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
              if (guideDecision(shell?.guide?.seen) === "idle") {
                guideLayer.settled = true;
                return;
              }
              guideLayer.open = true;
              setSetup({
                open: normalizeOpenMode(shell?.open?.mode),
                entry: ENTRY_MODES.includes(shell?.entry?.mode) ? shell.entry.mode : "sidebar",
                sidebar: shell?.sidebar?.mode === "tree" ? "tree" : "native",
                dim: Number(shell?.modal?.dim) || 0,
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

      /**
       * Close the tour and record this version.
       *
       * 跳过引导 and 完成 land here alike: the tour is a one-time offer, and a
       * user who skipped it asked not to be asked again. The write is
       * fire-and-forget — a failure only costs one more offer on the next launch,
       * which is not worth a message.
       */
      const close = useCallback(() => {
        guideLayer.open = false;
        guideLayer.settled = true;
        setSetup(null);
        writeGuideSetting({ shell: { guide: { seen: GUIDE_VERSION } } }).catch(() => {});
      }, []);

      if (!setup) return null;
      return portalFragment([h(GuideWizard, { initial: setup, onClose: close })]);
    }
