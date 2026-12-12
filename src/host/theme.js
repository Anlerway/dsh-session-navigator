/**
 * The panel runs in the DSH document, so `getComputedStyle` resolves every
 * `--dsw-alias-*`; the detached window has no such stylesheet. The panel reports
 * its tokens here, the window asks for them, and only whitelisted strings pass.
 */

/** Tokens the detached window's stylesheet consumes; `--dsw-alias-*` is DSH's palette. */
export const THEME_TOKENS = Object.freeze([
  "--dsw-alias-bg-layer-1",
  "--dsw-alias-bg-layer-2",
  "--dsw-alias-bg-layer-3",
  "--dsw-alias-label-primary",
  "--dsw-alias-label-secondary",
  "--dsw-alias-label-tertiary",
  "--dsw-alias-border-l1",
  "--dsw-alias-border-l2",
  "--dsw-alias-state-business-primary",
  "--dsw-alias-brand-primary",
  "--dsw-alias-state-error-primary",
  "--dsw-alias-interactive-bg-hover",
  "--dsw-alias-state-success-primary",
  "--dsw-alias-state-warning-primary",
]);

/** Longest accepted token value: a colour or a small colour-mix expression. */
const VALUE_MAX = 160;

/**
 * Reject anything that could break out of a declaration: written through
 * `style.setProperty`, `;`/`}` do not escape, but `url()` and `expression()` can.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isSafeTokenValue(value) {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!text || text.length > VALUE_MAX) return false;
  if (/[;{}]/.test(text)) return false;
  if (/url\(|expression\(|@import|javascript:/i.test(text)) return false;
  return /^[#\w\s.,%()\-+/'"*]+$/.test(text);
}

/**
 * @param {{ now?: () => number }} [options]
 */
export function createThemeStore(options = {}) {
  const now = () => (typeof options.now === "function" ? options.now() : Date.now());
  /** @type {{ mode: string, tokens: Record<string, string>, at: number } | null} */
  let current = null;

  return {
    /**
     * Record what the panel reports; only whitelisted, safe string tokens survive.
     * @param {{ mode?: string, tokens?: Record<string, string> }} input
     * @returns {{ mode: string, tokens: Record<string, string>, at: number }}
     */
    record(input) {
      const mode = input?.mode === "light" ? "light" : "dark";
      /** @type {Record<string, string>} */
      const tokens = {};
      const source = input?.tokens && typeof input.tokens === "object" ? input.tokens : {};
      for (const name of THEME_TOKENS) {
        const value = source[name];
        if (isSafeTokenValue(value)) tokens[name] = String(value).trim();
      }
      current = { mode, tokens, at: now() };
      return current;
    },

    /** The last palette, or `null` before the panel ever reported one. */
    snapshot() {
      return current;
    },

    /** Drop the stored palette (a data-directory migration, tests). */
    clear() {
      current = null;
    },
  };
}
