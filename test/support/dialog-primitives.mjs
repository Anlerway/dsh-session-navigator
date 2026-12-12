/**
 * DSH's dialog primitives as the host lends them: Modal and RiskConfirmation stubs that
 * render real elements (a host without the package falls back, as the dialog check shows).
 * @param {{ createElement: (type: any, props: any, ...children: any[]) => any }} React
 */
export function dialogPrimitives(React) {
  const { createElement } = React;
  return {
    Modal: (props) =>
      createElement(
        "div",
        { className: "dsh-modal-stub", "data-title": props.title, "data-open": String(props.open) },
        createElement("h2", { className: "dsh-modal-stub-title" }, props.title),
        props.description ? createElement("p", { className: "dsh-modal-stub-desc" }, props.description) : null,
        createElement("div", { className: "dsh-modal-stub-body" }, props.children),
        props.footer ? createElement("div", { className: "dsh-modal-stub-footer" }, props.footer) : null,
      ),
    RiskConfirmation: (props) =>
      createElement(
        "div",
        { className: "dsh-modal-stub dsh-risk-stub", "data-title": props.title },
        props.description ? createElement("p", { className: "dsh-risk-desc" }, props.description) : null,
        createElement(
          "label",
          { className: "dsh-risk-ack" },
          createElement("input", {
            type: "checkbox",
            checked: props.acknowledged === true,
            onChange: (event) => props.onAcknowledgedChange?.(event.target.checked),
          }),
          createElement("span", null, props.acknowledgeLabel),
        ),
        createElement(
          "div",
          { className: "dsh-modal-stub-footer" },
          createElement("button", { type: "button", className: "act", onClick: props.onCancel }, props.cancelLabel),
          createElement(
            "button",
            { type: "button", className: "act primary", disabled: props.acknowledged !== true, onClick: props.onConfirm },
            props.confirmLabel,
          ),
        ),
      ),
  };
}
