/**
 * DSH's dialog primitives as the host lends them. Modal and RiskConfirmation render real
 * elements; Button and Checkbox are forwardRef/function components as installed.
 */
export function dialogPrimitives(React) {
  const { createElement: h, forwardRef } = React;
  const Button = forwardRef(function Button({ variant = "ghost", size = "md", icon, className, children, type, ...rest }, ref) {
    return h("button", { ...rest, ref, type: type ?? "button", className: ["dsh-button", "dsh-button-" + variant, "dsh-button-" + size, className].filter(Boolean).join(" "), "data-dsh-button": variant },
      ...(icon === null || icon === undefined ? [] : [h("span", { className: "dsh-button-icon" }, icon)]), children);
  });
  return {
    Button,
    Checkbox: function Checkbox({ checked, onChange, label, disabled = false, title, className, modalAutofocus = false }) {
      return h("label", { title, className: ["dsh-checkbox", className].filter(Boolean).join(" "), "data-dsh-checkbox": "true" },
        h("span", { className: "dsh-checkbox-control" }, h("input", { type: "checkbox", className: "dsh-checkbox-input", checked, disabled, "data-modal-autofocus": modalAutofocus || undefined, onChange: (event) => onChange(event.target.checked) }), h("span", { className: "dsh-checkbox-mark" })),
        h("span", null, label));
    },
    Modal: (props) => h("div", { className: ["dsh-modal-stub", props.className].filter(Boolean).join(" "), "data-title": props.title, "data-open": String(props.open) },
      h("h2", { className: "dsh-modal-stub-title" }, props.title),
      props.description ? h("p", { className: "dsh-modal-stub-desc" }, props.description) : null,
      h("div", { className: "dsh-modal-stub-body" }, props.children),
      props.footer ? h("div", { className: "dsh-modal-stub-footer" }, props.footer) : null),
    RiskConfirmation: (props) => h("div", { className: "dsh-modal-stub dsh-risk-stub", "data-title": props.title },
      props.description ? h("p", { className: "dsh-risk-desc" }, props.description) : null,
      h("label", { className: "dsh-risk-ack" }, h("input", { type: "checkbox", checked: props.acknowledged === true, onChange: (event) => props.onAcknowledgedChange?.(event.target.checked) }), h("span", null, props.acknowledgeLabel)),
      h("div", { className: "dsh-modal-stub-footer" }, h("button", { type: "button", className: "act", onClick: props.onCancel }, props.cancelLabel), h("button", { type: "button", className: "act primary", disabled: props.acknowledged !== true, onClick: props.onConfirm }, props.confirmLabel))),
  };
}
