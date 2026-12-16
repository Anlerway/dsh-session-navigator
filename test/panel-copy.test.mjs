/**
 * The panel's English copy: every panel key the render tree draws has a line in
 * `panelDict`. Keys are semantic English ids, so a missed lookup shows a key or
 * an unwrapped Chinese literal in an English window.
 * @module test/panel-copy
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadClientBundle } from "./support/client-bundle.mjs";

const here = (path) => new URL("../" + path, import.meta.url);
const read = (path) => readFileSync(here(path), "utf8");

const CLIENT = read("lib/client.js");
const { test: internals } = loadClientBundle({ expose: ["panelDict", "T", "FIXED_META", "DICTS"] });

/** @returns {Map<string, string>} */
const dictionary = () => internals.panelDict();

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

/**
 * Every string literal in the source with its offset; comments are skipped.
 * @param {string} code
 * @returns {{ start: number, text: string, quote: string }[]}
 */
function literals(code) {
  const found = [];
  let i = 0;
  while (i < code.length) {
    const char = code[i];
    const next = code[i + 1];
    if (char === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      i = end === -1 ? code.length : end + 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      let j = i + 1;
      let text = "";
      while (j < code.length && code[j] !== quote) {
        if (code[j] === "\\") {
          text += code[j];
          j += 1;
          if (j < code.length) text += code[j];
          j += 1;
          continue;
        }
        text += code[j];
        j += 1;
      }
      found.push({ start: i, text, quote });
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return found;
}

/**
 * The ranges the dictionaries occupy: their values may be Chinese by design.
 * @param {string} code
 * @returns {{ start: number, end: number }[]}
 */
function dictionaryRanges(code) {
  const opener = "const DICTS = {";
  const at = code.indexOf(opener);
  assert.notEqual(at, -1, "the dictionaries " + opener + " are still inlined");
  // The inlined object closes on the indentation its marker opened on.
  const end = code.indexOf("\n    };", at);
  assert.notEqual(end, -1, "the dictionaries " + opener + " are closed");
  return [{ start: at, end }];
}

const inRanges = (offset, ranges) => ranges.some((range) => offset >= range.start && offset <= range.end);


test("every label the panel draws has an English line", () => {
  const table = dictionary();
  const keys = new Set([...CLIENT.matchAll(/\bT\("((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]));
  assert.ok(keys.size > 300, "the panel draws a few hundred labels, and they are all T()-wrapped");

  const badKeys = [...keys].filter((key) => !/^[a-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/.test(key));
  assert.deepEqual(badKeys, [], "every T() key must be a semantic area.name id");
  const missing = [...keys].filter((key) => typeof table[key] !== "string");
  assert.deepEqual(missing, [], "untranslated labels: an English window would show the key for these");
});

test("no English line is a Chinese line", () => {
  for (const [key, value] of Object.entries(dictionary())) {
    assert.ok(value.trim().length > 0, "an empty translation: " + key);
    assert.ok(!CJK.test(value), "still Chinese: " + key + " → " + value);
  }
});

test("a translated line keeps every placeholder the Chinese line has", () => {
  const table = dictionary();
  const chinese = internals.DICTS.zh.panel;
  for (const [key, value] of Object.entries(table)) {
    const of = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    assert.deepEqual(of(value), of(chinese[key]), "placeholders drifted: " + key + " → " + value);
  }
});


test("no Chinese literal is left standing in the panel", () => {
  const ranges = dictionaryRanges(CLIENT);
  const bare = [];
  for (const literal of literals(CLIENT)) {
    if (inRanges(literal.start, ranges)) continue;
    if (!CJK.test(literal.text)) continue;
// Chinese belongs only in the inlined dictionaries; any literal in code would render as Chinese in an English window.
// Only a single-line literal is policed: multi-line stylesheets and markup keep Chinese in comments a user never sees.
    if (literal.text.includes("\n")) {
      assert.match(literal.text, /[{;]/, "a multi-line Chinese literal that is not a stylesheet: " + literal.text.slice(0, 60));
      continue;
    }
    const line = CLIENT.slice(0, literal.start).split("\n").length;
    bare.push("lib/client.js:" + line + " " + literal.text.slice(0, 40));
  }
  assert.deepEqual(bare, [], "these would render as Chinese in an English window");
});

test("the fixed folders and the default workspace use translated semantic ids", () => {
// Fixed rows are named by the host, and the panel does not print those names: it
// looks the label up in FIXED_META, getters over T() that would freeze at
// whatever language the module loaded in. Their keys are semantic ids shared by
// all ten tables.
  const table = dictionary();
  const getters = [...CLIENT.matchAll(/\[FIXED\.[A-Za-z]+\]: \{ get label\(\) \{ return T\("([^"]+)"\); \}/g)].map(
    (match) => match[1],
  );
  assert.equal(getters.length, 6, "all six fixed folders read their label through T()");
  for (const key of getters) {
    assert.match(key, /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/, "a fixed folder's label uses a semantic id");
    assert.ok(typeof table[key] === "string" && table[key].length > 0, "no English line for the fixed folder " + key);
  }
// The default workspace has no fixed id — the registry titles it — so the node travels with a flag.
  assert.equal(table["presentation.defaultWorkspace"], "Default workspace");
  assert.match(CLIENT, /if \(node\.fixed && fixed\) return fixed\.label;/);
  assert.match(CLIENT, /if \(node\.default === true\) return T\("presentation\.defaultWorkspace"\);/);
});

test("no Chinese literal is left standing in the detached window's shim", () => {
  const shim = read("assets/detached/shim.js");
  const bare = [];
  for (const literal of literals(shim)) {
    if (!CJK.test(literal.text)) continue;
    const before = shim.slice(Math.max(0, literal.start - 3), literal.start);
    if (/\bL\($/.test(before)) continue;
    const line = shim.slice(0, literal.start).split("\n").length;
    bare.push("shim.js:" + line + " " + literal.text.slice(0, 40));
  }
  assert.deepEqual(bare, [], "the shim says these before the panel can translate them");
});

test("the window's static page is rewritten, not translated twice", () => {
  const page = read("assets/detached/index.html");
// The page ships Chinese: HTML is parsed before any script runs, so the shim rewrites the title and boot line.
  assert.match(page, /<title>[^<]+<\/title>/);
  const shim = read("assets/detached/shim.js");
  assert.match(shim, /document\.title = "Session Navigator"/);
  assert.match(shim, /querySelector\("\.boot-title"\)/);
  assert.match(shim, /note\("Starting…"\)|note\(L\(/);
});
