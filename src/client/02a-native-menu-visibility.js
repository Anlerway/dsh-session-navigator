    // DSH's official delete is a native footer row, not a plugin slot row: the plugin can append rows but cannot
    // unregister a host action. When the setting asks for it, the row is hidden by presentation only; the row stays
    // owned by DSH and the native API is never replaced. The marker rendered by SessionMenuItems scopes this to a
    // session menu, so workspace and folder menus keep their own delete entries.
    const nativeMenuHider = { buttons: new Map(), observer: null, scheduled: false };

    /** CSS-module local names carry a build hash; match the local part, never a fixed prefix. */
    function nativeMenuClass(element, local) {
      return String(element?.className ?? "")
        .split(/\s+/)
        .some((token) => token === local || token.endsWith("_" + local) || token.includes("_" + local + "_"));
    }

    function nativeMenuRoots() {
      if (typeof document === "undefined" || !document.querySelectorAll) return [];
      return Array.from(document.querySelectorAll("[data-context-menu]")).filter((root) => root.querySelector?.("[data-se-session-menu]") != null);
    }

    function nativeMenuOfficialButtons(root) {
      if (!root?.querySelectorAll) return [];
      return Array.from(root.querySelectorAll('button[role="menuitem"]')).filter(
        (button) =>
          !button.classList?.contains("se-menuItem") &&
          nativeMenuClass(button, "danger") &&
          // Our own delete is also a native danger row now; its icon wrapper carries the ownership marker.
          nativeMenuRowWrapper(button, root).querySelector?.("[data-se-native-menu-own]") == null,
      );
    }

    function nativeMenuRowWrapper(button, root) {
      for (let node = button.parentElement; node && node !== root; node = node.parentElement) {
        if (nativeMenuClass(node, "itemWrap")) return node;
      }
      return button;
    }

    function restoreNativeMenuButton(button, entry) {
      button.removeAttribute?.("data-se-native-menu-hidden");
      if (entry.wrapper !== button) entry.wrapper?.removeAttribute?.("data-se-native-menu-hidden");
      // Only undo the disabled state this hider added; a row DSH disabled itself stays disabled.
      if (!entry.originalDisabled && button.disabled) button.disabled = false;
    }

    /** Apply the last known preference to menus currently in the DOM. Safe to call without a browser (smoke tests). */
    function syncNativeMenuVisibility() {
      const targets = new Map();
      if (menuPrefs.hideOfficialDelete === true) {
        for (const root of nativeMenuRoots()) {
          for (const button of nativeMenuOfficialButtons(root)) targets.set(button, root);
        }
      }
      for (const [button, entry] of nativeMenuHider.buttons) {
        if (targets.has(button) && button.isConnected !== false) continue;
        restoreNativeMenuButton(button, entry);
        nativeMenuHider.buttons.delete(button);
      }
      for (const [button, root] of targets) {
        let entry = nativeMenuHider.buttons.get(button);
        if (!entry) {
          entry = { wrapper: button, originalDisabled: button.disabled === true };
          nativeMenuHider.buttons.set(button, entry);
        }
        const wrapper = nativeMenuRowWrapper(button, root);
        if (entry.wrapper !== wrapper) {
          entry.wrapper.removeAttribute?.("data-se-native-menu-hidden");
          entry.wrapper = wrapper;
        }
        button.setAttribute?.("data-se-native-menu-hidden", "true");
        if (wrapper !== button) wrapper.setAttribute?.("data-se-native-menu-hidden", "true");
        // The menu's arrow-key order asks for buttons that are not disabled and does not test display:none.
        // Disabling the hidden row keeps it out of that order as well as out of sight.
        if (!button.disabled) button.disabled = true;
      }
    }

    function scheduleNativeMenuVisibility() {
      if (nativeMenuHider.scheduled) return;
      nativeMenuHider.scheduled = true;
      queueMicrotask(() => {
        nativeMenuHider.scheduled = false;
        syncNativeMenuVisibility();
      });
    }

    /** Keep native menus in step with the store while the plugin is applied; returns the effect cleanup. */
    function installNativeMenuVisibility() {
      syncNativeMenuVisibility();
      let root = null;
      try {
        root = typeof document !== "undefined" ? document.documentElement : null;
      } catch {
        root = null;
      }
      if (!root?.querySelectorAll || typeof MutationObserver !== "function") {
        return () => {
          for (const [button, entry] of nativeMenuHider.buttons) restoreNativeMenuButton(button, entry);
          nativeMenuHider.buttons.clear();
        };
      }
      const observer = new MutationObserver(scheduleNativeMenuVisibility);
      // Menus mount and unmount with the overlay; disabled/class only catches React restoring the native button.
      observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "class"] });
      nativeMenuHider.observer = observer;
      return () => {
        observer.disconnect();
        if (nativeMenuHider.observer === observer) nativeMenuHider.observer = null;
        for (const [button, entry] of nativeMenuHider.buttons) restoreNativeMenuButton(button, entry);
        nativeMenuHider.buttons.clear();
      };
    }
