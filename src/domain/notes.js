/**
 * Update notes — split one release-note document into the blocks the settings window can draw. The document
 * is not a string in the bundle: the maintainer edits `docs/changelog/<language>.md` and the host reads it on
 * every open, so wording changes need no build and the panel never shows stale copy.
 */

/** Past this the file is not a release note: refuse rather than ship a megabyte to a settings window. */
export const NOTES_MAX_BYTES = 200_000;

const HEADING = /^(#{1,6})\s+(.*)$/;

/** One title prefix per language the plugin speaks; the colon is required, or a body line
 * merely starting with "Release notes" would be swallowed as the title. */
const TITLE = /^(?:更新说明|更新說明|Release notes|リリースノート|更新情報|업데이트 안내|Versionshinweise|Notes de version|Notas de la versión|Notas da versão|Примечания к выпуску)\s*[:：]/i;
const RULE = /^(?:={3,}|-{3,}|\*{3,})$/;
const BULLET = /^[*+-]\s+(.*)$/;
const NUMBERED = /^\d{1,3}[.)]\s*(.*)$/;
const INLINE = /(\*\*|\x60)(.+?)\1/g;

/**
 * Split one line into runs of plain / bold / code text.
 *
 * @param {string} text
 * @returns {{ text: string, bold?: true, code?: true }[]}
 */
export function notesRuns(text) {
  const runs = [];
  let last = 0;
  for (const match of String(text).matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) runs.push({ text: String(text).slice(last, at) });
    runs.push(match[1] === "**" ? { text: match[2], bold: true } : { text: match[2], code: true });
    last = at + match[0].length;
  }
  if (last < String(text).length) runs.push({ text: String(text).slice(last) });
  return runs.length ? runs : [{ text: String(text) }];
}

/**
 * Parse a release-note document; the first line is the title when it introduces the document in one of the
 * shipped languages (the localized "update notes:" / "release notes:" prefixes).
 *
 * @param {string} markdown
 * @returns {{ title: string, blocks: any[] }}
 */
export function parseNotes(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  /** @type {any[]} */
  const blocks = [];
  let title = "";
  // A paragraph runs until a blank line or another block starts, the way
  // markdown joins wrapped lines.
  let paragraph = "";

  const flush = () => {
    if (!paragraph) return;
    blocks.push({ kind: "p", runs: notesRuns(paragraph) });
    paragraph = "";
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    if (!blocks.length && !title && !paragraph && !HEADING.test(line) && TITLE.test(line)) {
      title = line;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "hr" });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "h", level: heading[1].length, runs: notesRuns(heading[2].trim()) });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "list" && last.ordered === false) last.items.push(notesRuns(bullet[1].trim()));
      else blocks.push({ kind: "list", ordered: false, items: [notesRuns(bullet[1].trim())] });
      continue;
    }
    const numbered = NUMBERED.exec(line);
    if (numbered) {
      flush();
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "list" && last.ordered === true) last.items.push(notesRuns(numbered[1].trim()));
      else blocks.push({ kind: "list", ordered: true, items: [notesRuns(numbered[1].trim())] });
      continue;
    }
    paragraph = paragraph ? paragraph + " " + line : line;
  }
  flush();
  return { title, blocks };
}
