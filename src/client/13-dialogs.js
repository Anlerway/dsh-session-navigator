    // ── Dialogs ────────────────────────────────────────────────────────────
    // window.confirm and window.prompt are not usable: `prompt` does not exist in Electron
    // (disabled in the renderer, returns null) and `confirm` is a browser box that ignores the DSH
    // theme and blocks the renderer. Every dialog goes through `useDialogs` and is drawn by DSH's
    // Modal, whose z-index 1000 lands above the panel's 900; `.fmodal` is only the fallback.

    /** The plugin's one dialog channel, promise-based. A store rather than panel state because a
     * dialog outlives the subtree that asked (a delete from DSH's row menu closes that menu), and
     * exactly one host draws it, so two dialogs can never stack. */
    const dialogStore = (() => {
      /** @type {any} */
      let current = null;
      const listeners = new Set();
      const emit = () => {
        for (const listener of listeners) listener();
      };
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        getSnapshot: () => current,
        /** Ask. Whatever was pending is answered "no" and replaced. */
        open(request) {
          const replaced = current;
          current = request;
          emit();
          if (replaced) replaced.resolve?.(replaced.kind === "prompt" ? null : false);
        },
        /** Answer the pending request, if there still is one. */
        settle(value) {
          const answered = current;
          if (!answered) return;
          current = null;
          emit();
          answered.resolve?.(value);
        },
      };
    })();

    /** Ask one yes/no question, React-free on purpose: the row menu asks from a click handler that
     * is already tearing its own subtree down. @returns {Promise<boolean>} */
    function askConfirm(options) {
      return new Promise((resolve) => {
        dialogStore.open({
          kind: "confirm",
          title: options?.title ?? T("dialogs.confirm"),
          message: options?.message ?? "",
          confirmLabel: options?.confirmLabel ?? T("dialogs.ok"),
          cancelLabel: options?.cancelLabel ?? T("common.cancel"),
          danger: options?.danger === true,
          // `acknowledge` turns a destructive confirm into DSH's RiskConfirmation shape, which
          // requires ticking a box first.
          acknowledge:
            options?.acknowledge === true ? options.acknowledgeLabel ?? T("common.understandCannotUndone") : null,
          resolve,
        });
      });
    }

    /** The panel's view of the same channel. */
    function useDialogs() {
      const dialog = useSyncExternalStore(
        dialogStore.subscribe,
        dialogStore.getSnapshot,
        dialogStore.getSnapshot,
      );
      const confirm = useCallback((options) => askConfirm(options), []);

      const ask = useCallback(
        (options) =>
          new Promise((resolve) => {
            dialogStore.open({
              kind: "prompt",
              title: options?.title ?? T("common.input"),
              message: options?.message ?? "",
              placeholder: options?.placeholder ?? "",
              value: options?.value ?? "",
              confirmLabel: options?.confirmLabel ?? T("dialogs.ok"),
              cancelLabel: options?.cancelLabel ?? T("common.cancel"),
              maxLength: Number.isFinite(options?.maxLength) ? options.maxLength : 64,
              validate: typeof options?.validate === "function" ? options.validate : null,
              resolve,
            });
          }),
        [],
      );

      // `open` lets the panel stand its own shortcuts down while a dialog owns the keyboard; the
      // host itself is DialogChannel's, mounted with the sidebar entry so a question outlives
      // whatever asked it. The object is memoised because callers put `dialogs` in dependency
      // arrays, and a fresh literal per render would rebuild every one of them.
      return useMemo(() => ({ confirm, ask, open: dialog !== null }), [confirm, ask, dialog]);
    }

    /** The channel's own host, mounted beside the sidebar entry so it exists whether or not the
     * panel does. The dialog rules and tokens are scoped to `.se-shell`, so it renders inside one
     * with `display: contents` — the scope is inherited without painting the shell's frame. */
    function DialogChannel() {
      const dialog = useSyncExternalStore(
        dialogStore.subscribe,
        dialogStore.getSnapshot,
        dialogStore.getSnapshot,
      );
      if (!dialog) return null;
      return portalFragment([
        h(
          "div",
          { className: "se-shell", style: { display: "contents" } },
          h(DialogHost, { dialog, promptRef: null, onSettle: (value) => dialogStore.settle(value) }),
        ),
      ]);
    }

    /** One dialog frame, drawn by DSH's Modal (the app's mask, focus trap, Escape and stacking) or
     * else the local `.fmodal` layer; only the frame differs, the `.se-shell` wrapper is what lets
     * both inherit the dialog rules and tokens. The footer stays right-aligned like the app's. @param {{ title: string, icon?: string, wide?: boolean, description?: string, onClose: () => void, footer?: any, children?: any, label?: string }} props */
    function SeModal({ title, icon, wide, description, onClose, footer, children, label }) {
      const kit = dshPrimitives();
      const Modal = kit?.Modal;
      /** Keep the plugin's class scope without adding a box to the layout. */
      const scope = (nodes) => h("div", { className: "se-shell", style: { display: "contents" } }, nodes);
      if (typeof Modal === "function") {
        return h(
          Modal,
          {
            open: true,
            onClose,
            title,
            closeLabel: T("common.close"),
            description,
            footer: footer == null ? undefined : scope(footer),
            className: "se-dsh-dialog" + (wide ? " wide" : ""),
          },
          scope(h("div", { className: "se-dlg-stack" }, children)),
        );
      }
      // The fallback carries its own .se-shell scope: a dialog is drawn from a mount that may sit
      // anywhere (the sidebar entry, the settings window), so it cannot rely on an ancestor.
      return scope(h(
        "div",
        {
          className: "fmodal open",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": label ?? title,
          onMouseDown: (event) => {
            // Only a press that starts on the backdrop dismisses: a drag that
            // ends outside the card must not throw the dialog away.
            if (event.target === event.currentTarget) onClose();
          },
        },
        h(
          "div",
          { className: wide ? "fdlg wide" : "fdlg" },
          h(
            "div",
            { className: "fhead" },
            icon ? h("span", { className: "fic" }, h(Icon, { name: icon, size: 13 })) : null,
            h("span", { className: "ftitle" }, title),
            h("span", { className: "spacer" }),
            h("button", { type: "button", className: "wbtn", title: T("common.close"), onClick: onClose }, h(Icon, { name: "x", size: 13 })),
          ),
          h(
            "div",
            { className: "fbody" },
            description ? h("p", { className: "se-dlg-msg" }, description) : null,
            h("div", { className: "se-dlg-stack" }, children),
          ),
          // The actions sit at the right edge, where every other dialog in the app puts them: a
          // left-aligned cancel/confirm pair reads as one more paragraph of the message.
          h("div", { className: "ffoot se-dlg-foot" }, footer ?? null),
        ),
      ));
    }

    /** The dialog itself: a destructive confirm with a native RiskConfirmation (the app's own
     * warning layout), else a native Modal (mask, focus trap, Escape, stacking), else the local
     * fallback for a host that exposes no primitives. */
    function DialogHost({ dialog, promptRef, onSettle }) {
      const [acknowledged, setAcknowledged] = useState(false);
      const [value, setValue] = useState("");
      const [error, setError] = useState("");

      useEffect(() => {
        // A new dialog always starts clean: a stale acknowledgement or a half-typed name must
        // never leak from the previous one.
        setAcknowledged(false);
        setValue(dialog?.kind === "prompt" ? dialog.value ?? "" : "");
        setError("");
      }, [dialog]);

      if (!dialog) return null;

      const close = () => onSettle(dialog.kind === "prompt" ? null : false);
      const submit = () => {
        if (dialog.kind === "prompt") {
          const text = value.trim();
          if (dialog.validate) {
            const verdict = dialog.validate(text);
            if (verdict !== true) {
              setError(typeof verdict === "string" ? verdict : T("dialogs.invalidInput"));
              return;
            }
          }
          onSettle(text);
          return;
        }
        onSettle(true);
      };

      const kit = dshPrimitives();

      // A destructive confirm that insists on a tick first *is* DSH's RiskConfirmation: the
      // warning row, the acknowledgement and the disabled confirm button are the app's own, so
      // this borrows them instead of drawing a lookalike in the panel's colours.
      if (dialog.acknowledge && typeof kit?.RiskConfirmation === "function") {
        return h(kit.RiskConfirmation, {
          open: true,
          title: dialog.title,
          description: dialog.message,
          acknowledgeLabel: dialog.acknowledge,
          cancelLabel: dialog.cancelLabel,
          closeLabel: T("common.close"),
          confirmLabel: dialog.confirmLabel,
          acknowledged,
          onAcknowledgedChange: setAcknowledged,
          onCancel: close,
          onConfirm: submit,
        });
      }

      const body = [
        dialog.message ? h("p", { key: "msg", className: "se-dlg-msg" }, dialog.message) : null,
        // A panel brings its own body: closing is the only verb this layer still owns, and the
        // body keeps its own buttons and state.
        dialog.kind === "panel" ? h("div", { key: "panel", className: "se-dlg-body" }, dialog.render?.()) : null,
        dialog.kind === "prompt"
          ? h("input", {
              key: "input",
              ref: promptRef,
              className: "se-dlg-input",
              value,
              placeholder: dialog.placeholder,
              maxLength: dialog.maxLength,
              autoFocus: true,
              spellCheck: false,
              onChange: (event) => {
                setValue(event.target.value);
                setError("");
              },
              onKeyDown: (event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              },
            })
          : null,
        error ? h("p", { key: "err", className: "se-dlg-err" }, error) : null,
        // Only reachable when the host lends no RiskConfirmation: the tick row then belongs to
        // this body, worded exactly as the app words it.
        dialog.acknowledge
          ? h(
              "label",
              { key: "ack", className: "se-dlg-ack" },
              h("input", {
                type: "checkbox",
                checked: acknowledged,
                onChange: (event) => setAcknowledged(event.target.checked),
              }),
              h("span", null, dialog.acknowledge),
            )
          : null,
      ];

      const footer =
        dialog.kind === "panel"
          ? h("button", { type: "button", className: "act", onClick: close }, dialog.closeLabel ?? T("common.close"))
          : [
              h("button", { key: "cancel", type: "button", className: "act", onClick: close }, dialog.cancelLabel),
              h(
                "button",
                {
                  key: "confirm",
                  type: "button",
                  className: "act" + (dialog.danger ? " danger-solid" : " primary"),
                  disabled: dialog.acknowledge ? !acknowledged : false,
                  onClick: submit,
                },
                dialog.confirmLabel,
              ),
            ];

      return h(SeModal, { title: dialog.title, wide: dialog.wide, onClose: close, footer }, body);
    }
