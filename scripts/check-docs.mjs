#!/usr/bin/env node
/**
 * Docs may not carry line numbers: "see src/index.js:2184" goes wrong the moment someone inserts a line and nobody
 * notices, while a symbol reference survives a rename. Counts drift too, so each one is read from the repository itself
 * (test directory, fragment manifest, ROUTES, ERROR_CODES); only path+number and number-only parens are caught.
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The repository root: scripts/ always sits one level below it. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Files checked in every repository, plus every docs/*.md on disk. */
const ROOT_FILES = ["README.md", "README.en.md"];

/** Counts docs may quote, each read from the thing it counts. Importing the module beats grepping it: the gate stays
 * honest as the tables grow, because the sentence follows the table, not the other way round. */
const { ROUTES } = await import(pathToFileURL(join(ROOT, "src", "index.js")).href);
const { ERROR_CODES } = await import(pathToFileURL(join(ROOT, "src", "errors.js")).href);

/** @returns {number} fragments the client bundle is built from. */
const fragmentCount = () =>
  JSON.parse(readFileSync(join(ROOT, "src", "client", "manifest.json"), "utf8")).length;

/** @returns {number} node:test files the suite runs. */
const testFileCount = () =>
  readdirSync(join(ROOT, "test")).filter((name) => name.endsWith(".test.mjs")).length;

/** One phrasing plus the count it must carry. Capture group 1 is the numeral alone, so a rewrite replaces just it and
 * leaves the author's wording around it. */
const QUANTITIES = [
  {
    pattern: /(\d+|[零一二三四五六七八九十百]+)(\s*个\s*)测试文件/g,
    count: testFileCount,
    name: "test files",
  },
  {
    pattern: /(\d+|[零一二三四五六七八九十百]+)(\s*个\s*)分片/g,
    count: fragmentCount,
    name: "fragments",
  },
  {
    // "83 HTTP routes"; a bare "nine routes skip the envelope" counts a subset and stays out.
    pattern: /(\d+|[零一二三四五六七八九十百]+)(\s*条\s*HTTP\s*)路由/g,
    count: () => Object.keys(ROUTES).length,
    name: "routes",
  },
  {
    // "the keys of 83 routes" writes the same total the other way round.
    pattern: /(\d+|[零一二三四五六七八九十百]+)(\s*条\s*)路由的键/g,
    count: () => Object.keys(ROUTES).length,
    name: "routes",
  },
  {
    pattern: /(\d+|[零一二三四五六七八九十百]+)(\s*个\s*)错误码/g,
    count: () => Object.keys(ERROR_CODES).length,
    name: "error codes",
  },
];

/** The Han numerals prose uses: digits and place values. */
const HAN_DIGITS = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const HAN_UNITS = { 百: 100, 十: 10 };

/** Read a numeral: "83" and the Han spelling are the same assertion. @param {string} text the numeral as written
 * @returns {number} its value, or NaN when the text is not a numeral */
function numeralValue(text) {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let pending = 0;
  for (const char of text) {
    if (char in HAN_DIGITS) pending = HAN_DIGITS[char];
    else if (char in HAN_UNITS) {
      total += (pending || 1) * HAN_UNITS[char];
      pending = 0;
    } else return Number.NaN;
  }
  return total + pending;
}

/** Write the number the way the sentence already writes it. @param {number} value the true count
 * @param {string} like the numeral being replaced
 * @returns {string} digits for a digit numeral, Han digits for a Han one */
function numeralText(value, like) {
  if (/^\d+$/.test(like) || value >= 100) return String(value);
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (value < 10) return digits[value];
  if (value < 20) return "十" + (value === 10 ? "" : digits[value - 10]);
  const tens = digits[Math.floor(value / 10)] + "十";
  return value % 10 === 0 ? tens : tens + digits[value % 10];
}

/** Collect every drifted count on one line. @param {string} line source line
 * @param {{name: string, written: string, actual: number}[]} found receiver
 * @returns {void} */
function quantityHits(line, found) {
  for (const rule of QUANTITIES) {
    for (const match of line.matchAll(rule.pattern)) {
      const actual = rule.count();
      if (numeralValue(match[1]) !== actual) {
        found.push({ name: rule.name, written: match[0].replace(/\s+/g, " "), actual });
      }
    }
  }
}

/** Rewrite every drifted count on one line. @param {string} line source line
 * @returns {string} the corrected line, or the same string when it was right */
function fixQuantities(line) {
  let fixed = line;
  for (const rule of QUANTITIES) {
    fixed = fixed.replace(rule.pattern, (whole, numeral) => {
      const actual = rule.count();
      if (numeralValue(numeral) === actual) return whole;
      return numeralText(actual, numeral) + whole.slice(numeral.length);
    });
  }
  return fixed;
}

/** Source extensions a path reference may point at. */
const EXTENSIONS = "js|mjs|cjs|ts|tsx|jsx|json|css|scss|md|ya?ml|html|sh";

/** A path with a line-number suffix (src/index.js:2184, lib/client.js:6975-7100); group 1 is the bare path. */
const PATH_WITH_LINE = new RegExp(
  "((?:[A-Za-z0-9_@.~-]+/)*[A-Za-z0-9_@.~-]+" + "\\.(?:" + EXTENSIONS + ")):(\\d+)(?:[-–]\\d+)?",
  "g",
);

/** A bare line number after the path was already given; match 0 carries the leading separator, so both go out together. */
const LIST_CONTINUATION = /、\s*:(?:\d+)(?:[-–]\d+)?/g;

/** The same continuation inside backticks ("(`src/component/manager.js`, `:532`)"); the backticks are markdown, not part
 * of the reference, and go out with it. */
const BACKTICK_CONTINUATION = /、\s*`\s*:(?:\d+)(?:[-–]\d+)?\s*`/g;

/** Parentheses holding nothing but a line number ("(:122-123)", "( :250 nearby)"): the trailing word is the author
 * admitting a guess and goes out with the digits. */
const BARE_REF = /[（(]\s*`?\s*:(?:\d+)(?:[-–]\d+)?(?:\s*(?:附近|起|一带))?\s*`?\s*[)）]/g;

/** The space that should not precede punctuation. */
const SPACE_BEFORE_PUNCTUATION = / +([，。；：、）])/g;
/** Trailing whitespace is trimmed only on lines the rewrite touched: elsewhere that would wash out alignment spaces in
 * fenced code and markdown's two-space hard break. */
const TRAILING_SPACE = /[ \t]+$/;

/** List the docs to check, repository root first. @returns {string[]} absolute paths */
function documents() {
  const files = ROOT_FILES.map((name) => join(ROOT, name));
  const docs = join(ROOT, "docs");
  let entries = [];
  try {
    entries = readdirSync(docs, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && entry.name.endsWith(".md")) files.push(join(docs, entry.name));
  }
  return files;
}

/** @returns {string} one trimmed line of context for the report. */
const excerpt = (line) => line.trim().slice(0, 120);

/** Find every line-number reference on one line. @param {string} line source line
 * @returns {boolean} whether the line carries one */
function hasReference(line) {
  PATH_WITH_LINE.lastIndex = 0;
  LIST_CONTINUATION.lastIndex = 0;
  BACKTICK_CONTINUATION.lastIndex = 0;
  BARE_REF.lastIndex = 0;
  return (
    PATH_WITH_LINE.test(line) ||
    LIST_CONTINUATION.test(line) ||
    BACKTICK_CONTINUATION.test(line) ||
    BARE_REF.test(line)
  );
}

/** Delete the mechanical line-number references from one line. @param {string} line source line
 * @returns {string} the line with paths intact and line numbers gone */
function stripReferences(line) {
  const fixed = line
    .replace(BACKTICK_CONTINUATION, "")
    .replace(LIST_CONTINUATION, "")
    .replace(PATH_WITH_LINE, "$1")
    .replace(BARE_REF, "");
  if (fixed === line) return line;
  return fixed.replace(SPACE_BEFORE_PUNCTUATION, "$1").replace(TRAILING_SPACE, "");
}

/** Entry point. @returns {number} process exit code */
function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--fix" && arg !== "--help" && arg !== "-h");
  if (unknown.length > 0) {
    process.stderr.write("check-docs: unknown argument " + unknown[0] + "\n");
    return 2;
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(
      "node scripts/check-docs.mjs — fail when a doc cites a line number or a\n" +
        "count that no longer matches the repository.\n\n" +
        "  --fix   remove line numbers and correct counts before reporting\n\n" +
        "Exit code: 0 clean, 1 problems remain, 2 bad invocation.\n",
    );
    return 0;
  }

  const fix = args.includes("--fix");
  const files = documents();
  let fixedCount = 0;
  let fixedFiles = 0;
  const hits = [];
  const quantities = [];

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const lines = text.split("\n");
    let touched = 0;
    for (let index = 0; index < lines.length; index += 1) {
      if (!hasReference(lines[index])) continue;
      if (fix) {
        const fixed = stripReferences(lines[index]);
        if (fixed !== lines[index]) {
          lines[index] = fixed;
          touched += 1;
        }
      }
    }
    for (let index = 0; index < lines.length; index += 1) {
      if (!fix) continue;
      const corrected = fixQuantities(lines[index]);
      if (corrected !== lines[index]) {
        lines[index] = corrected;
        touched += 1;
      }
    }
    if (touched > 0 && fix) {
      writeFileSync(file, lines.join("\n"), "utf8");
      fixedCount += touched;
      fixedFiles += 1;
    }
    const reread = fix ? lines : text.split("\n");
    for (let index = 0; index < reread.length; index += 1) {
      if (hasReference(reread[index])) hits.push({ file, line: index + 1, text: reread[index] });
    }
    for (let index = 0; index < reread.length; index += 1) {
      const drifted = [];
      quantityHits(reread[index], drifted);
      for (const claim of drifted) quantities.push({ file, line: index + 1, ...claim });
    }
  }

  if (fix) {
    process.stdout.write(
      "check-docs: rewrote " + fixedCount + " line(s) in " + fixedFiles + " file(s)\n",
    );
  }

  for (const hit of hits) {
    const rel = relative(ROOT, hit.file).replaceAll("\\", "/");
    process.stdout.write(rel + ":" + hit.line + ": line number — " + excerpt(hit.text) + "\n");
  }
  for (const claim of quantities) {
    const rel = relative(ROOT, claim.file).replaceAll("\\", "/");
    process.stdout.write(
      rel + ":" + claim.line + ": " + claim.name + " — " + claim.written + " claimed, repository has " + claim.actual + "\n",
    );
  }

  if (hits.length > 0) {
    process.stderr.write("check-docs: " + hits.length + " reference(s) still cite line numbers\n");
  }
  if (quantities.length > 0) {
    process.stderr.write("check-docs: " + quantities.length + " count(s) drifted from the repository\n");
  }
  if (hits.length > 0 || quantities.length > 0) return 1;
  process.stdout.write("check-docs: " + files.length + " document(s), no line numbers, no drifted counts\n");
  return 0;
}

export { fixQuantities, numeralText, numeralValue, quantityHits };

/** The counts the gate compares against, for callers that want to fake a line that is true today; the gate itself does
 * not depend on this shape.
 * @returns {{testFiles: number, fragments: number, routes: number, codes: number}} */
export function counts() {
  return {
    testFiles: testFileCount(),
    fragments: fragmentCount(),
    routes: Object.keys(ROUTES).length,
    codes: Object.keys(ERROR_CODES).length,
  };
}

// The gate only runs when the script is invoked directly: tests import the helpers above and must not audit the repo.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main();
}
