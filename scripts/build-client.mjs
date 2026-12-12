#!/usr/bin/env node
/**
 * Rebuild lib/client.js from the src/client/ fragments: concatenate bytes in manifest order, put the GENERATED marker
 * first, and make one transform (`@inline` becomes the asset it names). No wrapper, no imports — what a fragment reads
 * is what the browser runs. `--check` reports the first differing byte; "stale" alone would be useless.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ASSET_DIR = join(ROOT, "assets");
const SRC_DIR = join(ROOT, "src", "client");
const MANIFEST = join(SRC_DIR, "manifest.json");
const OUTPUT = join(ROOT, "lib", "client.js");

/** First line of every artefact: one line, so it survives a paste into an issue and a real edit still opens the diff. */
const HEADER = "// GENERATED FILE — edit src/client/ then run `node scripts/build-client.mjs`. Do not edit by hand.\n";

/** `/* @inline <path> *\/ ""` or `/* @inline <dir>/*.json *\/ {}`. */
const INLINE_RE = /\/\* @inline ([A-Za-z0-9_./*-]+) \*\/ (""|\{\})/g;

/** A fragment over this many lines means the split drifted; warn only, never fail. */
const FRAGMENT_WARN_LINES = 2000;

const USAGE = [
  "usage: node scripts/build-client.mjs [--check | --list]",
  "",
  "  (no flag)  concatenate src/client/ into lib/client.js",
  "  --check    rebuild in memory and compare with the file on disk; exit 1 on drift",
  "  --list     print the fragment table (order, lines, bytes) and exit",
].join("\n");

/** Read and validate the ordered manifest: one that silently misses a file is the worst failure mode — the app runs
 * with less code and every test still passes — so unlisted, missing and duplicate entries are hard errors.
 * @returns {{ file: string, note: string }[]} */
function readManifest() {
  const raw = readFileSync(MANIFEST, "utf8");
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch (cause) {
    throw new Error("src/client/manifest.json is not valid JSON: " + cause.message);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("src/client/manifest.json must be a non-empty array");
  }
  const seen = new Set();
  for (const entry of entries) {
    const file = entry?.file;
    if (typeof file !== "string" || !file.endsWith(".js")) {
      throw new Error("manifest entry without a .js `file`: " + JSON.stringify(entry));
    }
    if (file !== file.replace(/[\\/]/g, "") || file === "." || file === "..") {
      throw new Error("manifest entry must be a bare file name: " + file);
    }
    if (seen.has(file)) throw new Error("manifest lists " + file + " twice");
    seen.add(file);
  }
  const stray = readdirSync(SRC_DIR)
    .filter((name) => name.endsWith(".js") && !seen.has(name))
    .sort();
  if (stray.length > 0) {
    throw new Error("src/client/ has fragments the manifest does not list: " + stray.join(", "));
  }
  return entries;
}

/** @param {Buffer} buffer */
function countLines(buffer) {
  let lines = 0;
  for (const byte of buffer) if (byte === 0x0a) lines += 1;
  if (buffer.length > 0 && buffer[buffer.length - 1] !== 0x0a) lines += 1;
  return lines;
}

/** @param {Buffer} buffer */
function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

/** Concatenate in manifest order. Every piece is read and appended as bytes, never decoded, so no line ending appears or
 * vanishes on the way; this script's only added bytes are the marker line, which lives in no fragment on purpose.
 * @returns {{ output: Buffer, parts: { file: string, bytes: number, lines: number }[] }} */
function build() {
  const entries = readManifest();
  const parts = [];
  const chunks = [];
  for (const entry of entries) {
    let chunk;
    try {
      chunk = readFileSync(join(SRC_DIR, entry.file));
    } catch (cause) {
      throw new Error("cannot read fragment " + entry.file + ": " + cause.message);
    }
    parts.push({ file: entry.file, bytes: chunk.length, lines: countLines(chunk) });
    chunks.push(chunk);
  }
  const output = Buffer.concat([Buffer.from(HEADER, "utf8"), ...chunks]);
  const inlined = Buffer.from(applyInlines(output.toString("utf8")), "utf8");
  assertContract(inlined);
  return { output: inlined, parts };
}

/** Expand every `@inline` marker: `""` inlines one file as a template literal (so quotes, backslashes, newlines and
 * `${}` in the asset need no escaping), `{}` inlines a directory of .json as an object keyed by name. Both forms must sit
 * in expression position and may only read assets/.
 * @param {string} text
 * @returns {string}
 * @throws {Error} on a marker */
function applyInlines(text) {
  const expanded = text.replace(INLINE_RE, (whole, spec, placeholder, offset) => {
    const glob = spec.includes("*");
    if (glob !== (placeholder === "{}")) {
      throw new Error('@inline ' + spec + " must end with " + (glob ? '{} for a directory' : '"" for a single file'));
    }
    if (!glob) {
      let bytes;
      try {
        bytes = readAsset(spec);
      } catch (cause) {
        throw new Error("@inline " + spec + " could not be read: " + cause.message);
      }
      return templateLiteral(bytes.toString("utf8"), spec);
    }
    const slash = spec.lastIndexOf("/");
    const dir = resolve(ROOT, spec.slice(0, slash));
    const tail = spec.slice(slash + 1);
    const suffix = tail.slice(tail.lastIndexOf("."));
    if (relative(ASSET_DIR, dir).startsWith("..")) {
      throw new Error("@inline may only read assets/, not " + spec);
    }
    let names;
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(suffix)).sort();
    } catch (cause) {
      throw new Error("@inline " + spec + " could not read " + dir + ": " + cause.message);
    }
    if (names.length === 0) throw new Error("@inline " + spec + " matched no files");
    const entries = names.map((name) => {
      const key = name.slice(0, name.length - suffix.length);
      const raw = readFileSync(join(dir, name), "utf8");
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (cause) {
        throw new Error("@inline " + spec + ": " + name + " is not valid JSON: " + cause.message);
      }
      return jsLiteral(key) + ": " + jsLiteral(parsed);
    });
    // The object closes at the marker's own column: the artefact keeps its indent, a column-0 brace still parses, and a
    // reader scanning the bundle sees a fragment boundary.
    const indent = lineIndentAt(text, offset);
    const body = entries.map((entry) => indent + "  " + entry).join(",\n");
    return "{\n" + body + "\n" + indent + "}";
  });
  const leftover = expanded.match(/\/\*\s*@inline[^*]*\*\//);
  if (leftover) {
    throw new Error(
      "a fragment still carries the marker " + JSON.stringify(leftover[0]) + '; the marker must be followed by "" (one file) or {} (a directory)',
    );
  }
  return expanded;
}

/** The leading whitespace of the line `offset` sits on: markers land at the end of an assignment, so the artefact aligns
 * to that column — read back from the text, never a hard-coded indent that is true of one fragment only. @param {string} text
 * @param {number} offset index of the marker's first character
 * @returns {string} */
function lineIndentAt(text, offset) {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(start, offset));
  return match ? match[0] : "";
}

/** Inline one file verbatim as a template literal: one rule per line, so a diff reads and the style tests can check it.
 * Verbatim is only safe when the asset holds none of the sequences that close a template early, so this rejects.
 * @param {string} text
 * @param {string} spec path shown in the error
 * @returns {string} */
function templateLiteral(text, spec) {
  const opener = "$" + "{";
  if (text.includes(String.fromCharCode(96)) || text.includes("\\") || text.includes(opener)) {
    throw new Error("@inline " + spec + " contains a backtick, a backslash or a template opener; it cannot be inlined verbatim");
  }
  return String.fromCharCode(96) + text + String.fromCharCode(96);
}

/** Write one JSON value as a JS literal. Strings, numbers, objects and arrays are already valid JS; the only seam is
 * U+2028 / U+2029 — legal in JSON, a line terminator to older engines — so they are escaped, not dropped.
 * @param {unknown} value
 * @returns {string} */
function jsLiteral(value) {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Read one asset and prove it lives under assets/. @param {string} spec path relative to the repository root
 * @returns {Buffer} */
function readAsset(spec) {
  const target = resolve(ROOT, spec);
  if (relative(ASSET_DIR, target).startsWith("..")) {
    throw new Error("@inline may only read assets/, not " + spec);
  }
  return readFileSync(target);
}

/** The two lines the host looks for, verified on every build: fragments can be reordered while every test stays green,
 * but a package that no longer calls itself `dsh-session-navigator` loads as nothing, so the build fails instead.
 * @param {Buffer} output the assembled bundle
 * @throws {Error} when the loader call or exports are missing */
function assertContract(output) {
  const head = output.subarray(0, 4000).toString("utf8");
  if (!/window\.__ModuleLoader__\.load\(\{\s*id:\s*"dsh-session-navigator"/.test(head)) {
    throw new Error(
      "the bundle no longer opens with window.__ModuleLoader__.load({ id: \"dsh-session-navigator\", factory })",
    );
  }
  const tail = output.subarray(Math.max(0, output.length - 4000)).toString("utf8");
  for (const symbol of ["exports.apply", "exports.inject"]) {
    if (!tail.includes(symbol)) throw new Error("the bundle no longer exports " + symbol);
  }
}

/**
 * At which byte the rebuilt result first differs from the file on disk.
 * @param {Buffer} expected
 * @param {Buffer} actual
 * @returns {{ offset: number, truncated: boolean }}
 */
function firstDifference(expected, actual) {
  const limit = Math.min(expected.length, actual.length);
  let offset = 0;
  while (offset < limit && expected[offset] === actual[offset]) offset += 1;
  return { offset, truncated: offset === limit };
}

/**
 * @param {Buffer} buffer
 * @param {number} offset
 */
function describeAt(buffer, offset) {
  const line = buffer.subarray(0, offset).toString("latin1").split("\n").length;
  const column = offset - buffer.subarray(0, offset).lastIndexOf(0x0a);
  const window = buffer.subarray(offset, offset + 48).toString("utf8");
  const firstLine = window.split("\n")[0];
  return { line, column, text: firstLine.length < window.length ? firstLine : window };
}

/**
 * @param {{ output: Buffer, parts: { file: string, bytes: number, lines: number }[] }} built
 */
function summarize(built) {
  return [
    "fragments " + built.parts.length,
    "lines " + countLines(built.output),
    "bytes " + built.output.length,
    "sha256 " + sha256(built.output),
  ].join(", ");
}

/**
 * @param {{ file: string, bytes: number, lines: number }[]} parts
 */
function printTable(parts) {
  const width = String(parts.length).length;
  for (const [index, part] of parts.entries()) {
    const order = String(index).padStart(width, "0");
    if (part.lines > FRAGMENT_WARN_LINES) {
      console.warn("  ! " + part.file + " is over " + FRAGMENT_WARN_LINES + " lines");
    }
    console.log("  " + order + "  " + part.file.padEnd(42) + String(part.lines).padStart(5) + " L" + String(part.bytes).padStart(8) + " B");
  }
}

function main(argv) {
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const unknown = flags.filter((flag) => flag !== "--check" && flag !== "--list" && flag !== "--help");
  if (unknown.length > 0) {
    console.error("unknown option: " + unknown.join(" ") + "\n\n" + USAGE);
    return 2;
  }
  if (flags.includes("--help")) {
    console.log(USAGE);
    return 0;
  }

  const built = build();
  const tooBig = built.parts.filter((part) => part.lines > FRAGMENT_WARN_LINES);

  if (flags.includes("--list")) {
    printTable(built.parts);
    console.log(summarize(built));
    return 0;
  }

  if (flags.includes("--check")) {
    let onDisk;
    try {
      onDisk = readFileSync(OUTPUT);
    } catch {
      console.error("lib/client.js is not built yet: it is generated, not tracked.");
      console.error("  run node scripts/build-client.mjs first");
      return 1;
    }
    if (onDisk.equals(built.output)) {
      console.log("lib/client.js matches src/client: " + summarize(built));
      for (const part of tooBig) console.warn("  ! " + part.file + " is over " + FRAGMENT_WARN_LINES + " lines");
      return 0;
    }
    const { offset, truncated } = firstDifference(built.output, onDisk);
    const builtAt = describeAt(built.output, Math.min(offset, Math.max(built.output.length - 1, 0)));
    const diskAt = describeAt(onDisk, Math.min(offset, Math.max(onDisk.length - 1, 0)));
    console.error("lib/client.js is stale: run node scripts/build-client.mjs");
    console.error("  first difference at byte " + offset + (truncated ? " (one file is a prefix of the other)" : ""));
    console.error("  rebuilt  " + built.output.length + " B, line " + builtAt.line + " col " + builtAt.column + ": " + JSON.stringify(builtAt.text));
    console.error("  on disk  " + onDisk.length + " B, line " + diskAt.line + " col " + diskAt.column + ": " + JSON.stringify(diskAt.text));
    return 1;
  }

  let current = null;
  try {
    current = readFileSync(OUTPUT);
  } catch {
    // No artefact yet is fine: it gets created.
  }
  if (current !== null && current.equals(built.output)) {
    console.log("lib/client.js unchanged: " + summarize(built));
    return 0;
  }
  // lib/ holds only this artefact and a fresh clone has no such directory: the build creates it, no caller does.
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, built.output);
  console.log("wrote lib/client.js: " + summarize(built));
  for (const part of tooBig) console.warn("  ! " + part.file + " is over " + FRAGMENT_WARN_LINES + " lines");
  return 0;
}

/** A bad manifest is a slip, not a crash: print this line and exit 1 rather than hand a stack trace to whoever missed
 * one entry. */
try {
  process.exitCode = main(process.argv.slice(2));
} catch (cause) {
  console.error("build-client: " + cause.message);
  process.exitCode = 1;
}
