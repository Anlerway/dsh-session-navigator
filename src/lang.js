/**
 * The languages this plugin can draw: one `assets/i18n/<code>.json` each, inlined wholesale by the client — not a
 * preference list, since check-i18n.mjs and test/lang-chain.test.mjs pin this array, that directory and the copies
 * below; the copies exist because src/detached/main.cjs, assets/detached/shim.js and lib/client.js cannot import this.
 */

/** The order does not matter; the list itself does. */
export const LANGS = ["zh", "en", "ja", "ko", "de", "fr", "es", "ru", "pt", "zh-hant"];

/**
 * A regional code (`zh-CN`, `pt-BR`) resolves to its base language when that base is one we can draw; otherwise it
 * resolves to nothing. `normalizeLang` answers "" rather than guessing, so callers keep their own defaults.
 *
 * @param {unknown} value
 * @returns {string} one of `LANGS`, or "" when the value names no such language
 */
export function normalizeLang(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, "-") : "";
  // Traditional Chinese: DSH has no traditional-script switch of its own, so what reaches the panel is zh-TW / zh-HK /
  // zh-MO / zh-Hant (a plugin override or a detached window's URL) — all of them name the one traditional table.
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(raw) && LANGS.includes("zh-hant")) return "zh-hant";
  const base = raw.split("-")[0];
  return LANGS.includes(base) ? base : "";
}
