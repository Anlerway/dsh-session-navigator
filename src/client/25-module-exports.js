    exports.apply = apply;
    exports.inject = ["slots", "locale", "uiWorkspace"];
    exports.panelStore = panelStore;
    exports.SettingsSection = SettingsSection;
    // 挂载容器: the third-party contract for a host-owned pane or container.
    exports.mountPanel = mountPanel;
    exports.unmountPanel = unmountPanel;
    return module.exports;
  },
});
