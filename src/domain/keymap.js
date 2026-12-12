/**
 * dsh-session-navigator — the keyboard keymap: every shortcut named once, read by the panel's
 * dispatcher and the settings page; the document keeps only *overrides*, so a later build's new
 * shortcut appears with its default and an unknown binding is dropped on the next write.
 */

/**
 * The sections the settings page draws the keymap in: what opens and closes the panel, and what
 * the panel does to the thing under the cursor (grouped by command, not by surface).
 */
export const KEYMAP_GROUPS = Object.freeze(["panel", "action"]);

/**
 * Every bindable command, in the order the settings page lists them. The defaults are the shortcuts this
 * build shipped before the keymap was editable, so a document with no overrides behaves exactly like the
 * version that hard-coded them.
 */
export const KEY_ACTIONS = Object.freeze([
  // Open panel — the one command that works while the panel is shut, so "off" is a real entry choice.
  Object.freeze({ id: "panel.open", group: "panel", chord: "mod+shift+e" }),
  Object.freeze({ id: "panel.close", group: "panel", chord: "Escape" }),
  Object.freeze({ id: "panel.search", group: "panel", chord: "mod+e" }),
  Object.freeze({ id: "session.detach", group: "panel", chord: "shift+d" }),
  // Actions — the verbs the panel performs; new folder keeps the file manager's mod+shift+n.
  Object.freeze({ id: "folder.new", group: "action", chord: "mod+shift+n" }),
  Object.freeze({ id: "session.new", group: "action", chord: "mod+n" }),
  Object.freeze({ id: "session.rename", group: "action", chord: "F2" }),
  Object.freeze({ id: "session.undo", group: "action", chord: "mod+z" }),
  Object.freeze({ id: "list.selectAll", group: "action", chord: "mod+a" }),
  Object.freeze({ id: "list.cut", group: "action", chord: "mod+x" }),
  Object.freeze({ id: "list.copy", group: "action", chord: "mod+c" }),
  Object.freeze({ id: "list.paste", group: "action", chord: "mod+v" }),
]);

/** The modifier words a chord may start with, in written order: `[mod+][ctrl+][alt+][shift+]<key>`. */
export const CHORD_MODIFIERS = Object.freeze(["mod", "ctrl", "alt", "shift"]);

/** The longest chord text a document may carry, so a hand-edit stays bounded. */
export const MAX_CHORD_LENGTH = 40;

/** Spellings that all mean one modifier; `cmd`/`meta` are the primary one. */
const MODIFIER_ALIASES = Object.freeze({
  mod: "mod",
  cmd: "mod",
  command: "mod",
  meta: "mod",
  super: "mod",
  win: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
});

/** Named keys, lower-cased spelling to canonical token. */
const NAMED_KEYS = Object.freeze({
  escape: "Escape",
  esc: "Escape",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  space: "Space",
  spacebar: "Space",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  comma: "Comma",
  ",": "Comma",
  period: "Period",
  ".": "Period",
  slash: "Slash",
  "/": "Slash",
  backslash: "Backslash",
  "\\": "Backslash",
  semicolon: "Semicolon",
  ";": "Semicolon",
  quote: "Quote",
  "'": "Quote",
  backquote: "Backquote",
  "`": "Backquote",
  bracketleft: "BracketLeft",
  "[": "BracketLeft",
  bracketright: "BracketRight",
  "]": "BracketRight",
  minus: "Minus",
  "-": "Minus",
  equal: "Equal",
  "=": "Equal",
});

/** `event.code` values that name the same keys as `event.key`, for shifted punctuation. */
const CODE_KEYS = Object.freeze({
  Minus: "Minus",
  Equal: "Equal",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Backquote: "Backquote",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Space: "Space",
});

/** How a key token is drawn in a chip. */
const KEY_LABELS = Object.freeze({
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backspace: "Backspace",
  Delete: "Del",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
});

// `event.key` carries no character while an IME composes (`Process`), for a dead key, or on some
// layouts; `event.code` still names the physical key, which keeps a shortcut recordable.
/**
 * @param {any} code
 * @returns {string | null}
 */
function keyFromCode(code) {
  if (typeof code !== "string" || code === "") return null;
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return null;
}

/** The keys that may be bound on their own: navigation keys and function keys. */
const BARE_KEYS = Object.freeze([
  "Escape",
  "Tab",
  "Enter",
  "Backspace",
  "Delete",
  "Insert",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

// Anything unrepresentable — a media key, a bare dead key, a word this table does not know —
// returns null, so a hand-edited document cannot bind a key the panel never sees.
/**
 * @param {any} token
 * @returns {string | null}
 */
function keyToken(token) {
  if (typeof token !== "string" || token === "") return null;
  const lower = token.toLowerCase();
  const named = NAMED_KEYS[lower];
  if (named) return named;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  if (/^[a-z0-9]$/.test(lower)) return lower;
  return null;
}

/**
 * The canonical text for a chord, or null when it is not a chord at all.
 *
 * @param {any} text
 * @returns {string | null}
 */
export function normalizeChord(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > MAX_CHORD_LENGTH) return null;
  const parts = trimmed.split("+").map((part) => part.trim());
  if (parts.some((part) => part === "")) return null;
  const key = keyToken(parts.pop());
  if (!key) return null;
  const mods = new Set();
  for (const part of parts) {
    const mod = MODIFIER_ALIASES[part.toLowerCase()];
    if (!mod) return null;
    mods.add(mod);
  }
  return [...CHORD_MODIFIERS.filter((mod) => mods.has(mod)), key].join("+");
}

/**
 * Expand `mod` for one platform: two chords that resolve to the same text are the same
 * keystroke there, which is the only equality conflict detection needs.
 *
 * @param {any} chord
 * @param {boolean} mac
 * @returns {string | null}
 */
export function resolveChord(chord, mac = false) {
  const canonical = normalizeChord(chord);
  if (!canonical) return null;
  const parts = canonical.split("+");
  const key = parts.pop();
  const expanded = parts.map((mod) => (mod === "mod" ? (mac ? "meta" : "ctrl") : mod));
  const order = ["meta", "ctrl", "alt", "shift"];
  return [...order.filter((mod) => expanded.includes(mod)), key].join("+");
}

/**
 * Whether a chord is a keystroke the panel should claim. Without a modifier only keys that
 * cannot be typed into a field are allowed — navigation, function, and single letters or digits
 * (the bare `t` / `w` / `1`–`9` this panel has always answered); a bare Space would swallow
 * scrolling the list.
 *
 * @param {any} chord
 * @returns {boolean}
 */
export function isBindableChord(chord) {
  const canonical = normalizeChord(chord);
  if (!canonical) return false;
  const parts = canonical.split("+");
  const key = parts[parts.length - 1];
  if (parts.length > 1) return true;
  if (BARE_KEYS.includes(key)) return true;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  return /^[a-z0-9]$/.test(key);
}

/**
 * The chord a keyboard event spells, or null when the press is not a chord (a lone modifier,
 * an OS key, IME composition, a media key).
 *
 * @param {{ key?: string, code?: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean } | null | undefined} event
 * @param {boolean} mac
 * @returns {string | null}
 */
export function chordFromEvent(event, mac = false) {
  if (!event) return null;
  const raw = typeof event.key === "string" ? event.key : "";
  let key = null;
  const lower = raw.toLowerCase();
  if (NAMED_KEYS[lower]) key = NAMED_KEYS[lower];
  else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) key = lower.toUpperCase();
  else if (/^[a-z0-9]$/.test(lower)) key = lower;
  // Shift turns `1` into `!`, and an IME that is composing turns `e` into `Process`; `code`
  // still names the physical key in both cases.
  if (!key) key = keyFromCode(event.code);
  if (!key) return null;

  const primary = mac ? event.metaKey === true : event.ctrlKey === true;
  // On Windows Meta belongs to the OS; on a Mac a literal Control is bindable, so ⌃ and ⌘ differ.
  if (!mac && event.metaKey === true) return null;
  const mods = new Set();
  if (primary) mods.add("mod");
  if (mac && event.ctrlKey === true) mods.add("ctrl");
  if (event.altKey === true) mods.add("alt");
  if (event.shiftKey === true) mods.add("shift");
  return [...CHORD_MODIFIERS.filter((mod) => mods.has(mod)), key].join("+");
}

/**
 * Whether a keyboard event presses this chord on this platform.
 *
 * @param {any} event
 * @param {any} chord
 * @param {boolean} mac
 * @returns {boolean}
 */
export function chordMatches(event, chord, mac = false) {
  const pressed = resolveChord(chordFromEvent(event, mac), mac);
  return pressed !== null && pressed === resolveChord(chord, mac);
}

/**
 * The chip label for a chord: `Ctrl+Shift+K`, or `⌘⇧K` on a Mac.
 *
 * @param {any} chord
 * @param {boolean} mac
 * @returns {string}
 */
export function formatChord(chord, mac = false) {
  const canonical = normalizeChord(chord);
  if (!canonical) return "";
  const parts = canonical.split("+");
  const key = parts.pop();
  const labels = { mod: mac ? "⌘" : "Ctrl", ctrl: "Ctrl", alt: mac ? "⌥" : "Alt", shift: mac ? "⇧" : "Shift" };
  const drawn = parts.map((mod) => labels[mod]);
  drawn.push(KEY_LABELS[key] ?? key.toUpperCase());
  return drawn.join(mac ? "" : "+");
}

/**
 * The bindings in force, given the overrides a settings document carries.
 *
 * Catalog order decides ties: the first action that claims a keystroke keeps it, and every later
 * one is reported as a conflict and left unbound — deterministic, so a user who binds one
 * keystroke to two commands sees the second go dark instead of a race between handlers.
 *
 * @param {any} overrides
 * @param {boolean} mac
 * @returns {{ map: Record<string, string | null>, resolved: Record<string, string | null>, conflicts: { id: string, chord: string, resolved: string, owner: string }[] }}
 */
export function resolveBindings(overrides, mac = false) {
  const source = overrides && typeof overrides === "object" ? overrides : {};
  /** @type {Record<string, string | null>} */
  const map = {};
  /** @type {Record<string, string | null>} */
  const resolved = {};
  /** @type {{ id: string, chord: string, resolved: string, owner: string }[]} */
  const conflicts = [];
  const owner = new Map();

  for (const action of KEY_ACTIONS) {
    let chord = action.chord;
    if (Object.prototype.hasOwnProperty.call(source, action.id)) {
      const value = source[action.id];
      if (value === null) {
        map[action.id] = null;
        resolved[action.id] = null;
        continue;
      }
      const canonical = typeof value === "string" ? normalizeChord(value) : null;
      // A corrupted override falls back to the shipped chord, not to a command nobody can reach.
      chord = canonical && isBindableChord(canonical) ? canonical : action.chord;
    }
    const pressed = resolveChord(chord, mac);
    if (pressed !== null) {
      const previous = owner.get(pressed);
      if (previous) {
        map[action.id] = null;
        resolved[action.id] = null;
        conflicts.push({ id: action.id, chord, resolved: pressed, owner: previous });
        continue;
      }
      owner.set(pressed, action.id);
    }
    map[action.id] = chord;
    resolved[action.id] = pressed;
  }

  return { map, resolved, conflicts };
}

/**
 * Coerce a stored override map into the exact shape the document may keep: known commands only,
 * chords the panel can see, and no override that repeats the shipped chord — storing it would
 * hide a later build's new default from that user.
 *
 * @param {any} raw
 * @returns {Record<string, string | null>}
 */
export function normalizeKeyBindings(raw) {
  /** @type {Record<string, string | null>} */
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const action of KEY_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(raw, action.id)) continue;
    const value = raw[action.id];
    if (value === null) {
      out[action.id] = null;
      continue;
    }
    if (typeof value !== "string") continue;
    const chord = normalizeChord(value);
    if (!chord || !isBindableChord(chord)) continue;
    if (chord === action.chord) continue;
    out[action.id] = chord;
  }
  return out;
}
