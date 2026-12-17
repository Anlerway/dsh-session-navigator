    exports.apply = apply;
    // DSH 0.3.0 enforces this list: reading a service that is not declared here throws
    // `cannot get property "…" without inject`. Optional services (shortcuts, sessions,
    // sidebarRightTabs) stay out on purpose — an absent one holds the plugin in PENDING — and
    // are probed at runtime through `serviceProperty()` instead.
    exports.inject = ["slots", "locale", "uiWorkspace", "uiSession", "uiSession.sessionStatus"];
    exports.panelStore = panelStore;
    exports.SettingsSection = SettingsSection;
    // The mount/unmount pair is the third-party contract for a host-owned pane or container.
    exports.mountPanel = mountPanel;
    exports.unmountPanel = unmountPanel;
    return module.exports;
  },
});
