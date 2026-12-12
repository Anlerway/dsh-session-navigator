    // ── Locale ─────────────────────────────────────────────────────────────
    // The dictionaries are data: one JSON file per language under assets/i18n/, inlined by
    // scripts/build-client.mjs as DICTS[code]. `settings` is the named-key table registered with
    // DSH's locale service; `panel` maps the Chinese labels the panel draws to their line in each
    // language (zh has no panel section — its key already is the text). scripts/check-i18n.mjs
    // holds the files against each other, and the build fails rather than ship a language with a hole.
    const DICTS = /* @inline assets/i18n/*.json */ {};
    const LANGS = Object.keys(DICTS).sort();
    const ZH = DICTS.zh.settings;
    const EN = DICTS.en.settings;

    /** What the locale service receives: one table per language, keyed by code. */
    const LOCALE_TABLES = Object.fromEntries(LANGS.map((code) => [code, DICTS[code].settings]));

    /** The language a code names, or "" when it names none of ours — answering "" lets the caller
     * keep its own default instead of rendering a dictionary it does not have.
     * @param {unknown} value a language code, from DSH or from a window's URL
     * @returns {string} one of LANGS, or "" */
    function normalizeLang(value) {
      const raw = typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, "-") : "";
      // DSH's own switch has no Traditional Chinese, so zh-TW / zh-HK / zh-MO / zh-Hant — from
      // the plugin's override or a detached window's URL — all mean the one traditional table.
      if (/^zh-(hant|tw|hk|mo)(-|$)/.test(raw) && LANGS.includes("zh-hant")) return "zh-hant";
      const base = raw.split("-")[0];
      return LANGS.includes(base) ? base : "";
    }
