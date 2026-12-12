    exports.apply = apply;
    // DSH 0.3.0 enforces this list: a property read on a service that is not
    // declared here throws `cannot get property "…" without inject`, which is
    // what made the plugin fail to load on that build. Optional services
    // (shortcuts, sessions, sidebarRightTabs) stay out of it on purpose — an
    // absent one would hold the whole plugin in PENDING — and are probed at
    // runtime through `serviceProperty()` instead.
    exports.inject = ["slots", "locale", "uiWorkspace", "uiSession"];
    exports.panelStore = panelStore;
    exports.SettingsSection = SettingsSection;
    // 挂载容器: the third-party contract for a host-owned pane or container.
    exports.mountPanel = mountPanel;
    exports.unmountPanel = unmountPanel;
    return module.exports;
  },
});
