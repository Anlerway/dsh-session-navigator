#!/usr/bin/env node
// i18n gate: one file per language, with identical key sets, placeholders and langCode/aiLang. Reads assets/i18n/*.json
// and locale/*.json, depends on no third-party package. Usage: node scripts/check-i18n.mjs [--json], exit 1 on problems.
import fs from "node:fs";
import path from "node:path";

// The language list has one authority: src/lang.js. This imports it rather than copying it — a copy is exactly how the
// gate itself gets missed when a language is added, after which it checks only the languages it already knew.
import { LANGS } from "../src/lang.js";

const DIR = "assets/i18n";
// All languages have settings and panel sections; panel keys are semantic English ids shared by every table. The server writes
// summaries in Chinese and English only (src/host/summarize.js and src/domain/summaries.js both branch on
// lang === "en"), so Simplified and Traditional both tell the AI to speak Chinese and everything else says "en".
const AI_ZH = new Set(["zh", "zh-hant"]);

const asJson = process.argv.includes("--json");
const problems = [];
const notes = [];

function fail(lang, kind, detail) {
  problems.push({ lang, kind, detail });
}

function placeholders(text) {
  return (String(text).match(/\{(?:\w+|\d+)\}/g) || []).sort().join(",");
}

if (!fs.existsSync(DIR)) {
  console.error("check-i18n: " + DIR + " does not exist");
  process.exit(1);
}

const onDisk = fs.readdirSync(DIR).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
const unexpected = onDisk.filter((code) => !LANGS.includes(code));
const missing = LANGS.filter((code) => !onDisk.includes(code));
for (const code of unexpected) fail(code, "unexpected-file", code + ".json is not one of the languages src/lang.js lists");
for (const code of missing) fail(code, "missing-file", code + ".json is missing");

const dicts = new Map();
for (const code of LANGS) {
  const file = path.join(DIR, code + ".json");
  if (!fs.existsSync(file)) continue;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(code, "bad-json", file + ": " + error.message);
    continue;
  }
  const settings = raw?.settings;
  const panel = raw?.panel;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    fail(code, "bad-shape", "missing settings object");
    continue;
  }
  if (settings.langCode !== code) fail(code, "bad-lang-code", "settings.langCode is " + JSON.stringify(settings.langCode) + ", expected " + JSON.stringify(code));
  const wantAi = AI_ZH.has(code) ? "zh" : "en";
  if (settings.aiLang !== wantAi) fail(code, "bad-ai-lang", "settings.aiLang is " + JSON.stringify(settings.aiLang) + ", expected " + JSON.stringify(wantAi));
  if (!panel || typeof panel !== "object" || Array.isArray(panel)) {
    fail(code, "bad-shape", "missing panel object");
    continue;
  }
  for (const [section, table] of [["settings", settings], ["panel", panel || {}]]) {
    for (const [key, value] of Object.entries(table)) {
      if (typeof value !== "string") fail(code, "non-string", section + "." + key + " is " + typeof value);
      else if (value.trim() === "") fail(code, "empty-string", section + "." + key + " is empty");
    }
  }
  dicts.set(code, { settings, panel: panel || {} });
  notes.push({ lang: code, settings: Object.keys(settings).length, panel: Object.keys(panel || {}).length, bytes: fs.statSync(file).size });
}

const base = dicts.get("zh");
const ref = dicts.get("en");
if (base) {
  for (const [code, dict] of dicts) {
    if (code === "zh") continue;
    const a = new Set(Object.keys(base.settings));
    const b = new Set(Object.keys(dict.settings));
    for (const key of a) if (!b.has(key)) fail(code, "missing-key", "settings." + key);
    for (const key of b) if (!a.has(key)) fail(code, "extra-key", "settings." + key);
    for (const [key, value] of Object.entries(dict.settings)) {
      const zhValue = base.settings[key];
      if (typeof zhValue !== "string") continue;
      const want = placeholders(zhValue);
      const got = placeholders(value);
      if (want !== got) fail(code, "placeholder-mismatch", "settings." + key + ": expected {" + want + "}, got {" + got + "}");
    }
  }
}
if (ref) {
  const refKeys = new Set(Object.keys(ref.panel));
  for (const [code, dict] of dicts) {
    if (code === "zh") continue;
    const keys = new Set(Object.keys(dict.panel));
    for (const key of refKeys) if (!keys.has(key)) fail(code, "missing-key", "panel." + key);
    for (const key of keys) if (!refKeys.has(key)) fail(code, "extra-key", "panel." + key + " (panel keys must be the semantic ids en.json defines)");
    for (const [key, value] of Object.entries(dict.panel)) {
      const want = placeholders(ref.panel[key]);
      const got = placeholders(value);
      if (want !== got) fail(code, "placeholder-mismatch", "panel." + key + ": expected {" + want + "}, got {" + got + "}");
    }
  }
}

// locale/<code>.json is a different thing: the name and one-liner the DSH plugin market lists, read by the host and
// never shipped in the client bundle. It must cover the same languages as the panel dictionary, or the market shows a
// language with a UI and no title (or, the other way round, one we cannot draw).
const META_DIR = "locale";
if (!fs.existsSync(META_DIR)) {
  fail("*", "missing-locale-dir", META_DIR + "/ does not exist");
} else {
  const metaOnDisk = fs.readdirSync(META_DIR).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
  for (const code of LANGS) {
    if (!metaOnDisk.includes(code)) fail(code, "missing-locale-meta", META_DIR + "/" + code + ".json is missing");
  }
  for (const code of metaOnDisk) {
    if (!LANGS.includes(code)) fail(code, "unexpected-locale-meta", META_DIR + "/" + code + ".json is not one of the " + LANGS.length + " supported languages");
  }
  for (const code of LANGS) {
    const file = path.join(META_DIR, code + ".json");
    if (!fs.existsSync(file)) continue;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      fail(code, "bad-json", file + ": " + error.message);
      continue;
    }
    const meta = raw?.meta;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      fail(code, "bad-shape", file + ": missing meta object");
      continue;
    }
    for (const key of ["title", "description"]) {
      const value = meta[key];
      if (typeof value !== "string" || value.trim() === "") fail(code, "bad-locale-meta", file + ": meta." + key + " is " + JSON.stringify(value));
    }
  }
}

if (asJson) {
  console.log(JSON.stringify({ languages: notes, problems }, null, 2));
} else {
  for (const note of notes) console.log("  " + note.lang + ": settings " + note.settings + ", panel " + note.panel + ", " + note.bytes + " B");
  const shown = problems.slice(0, 40);
  for (const p of shown) console.log("  " + p.lang + " " + p.kind + ": " + p.detail);
  if (problems.length > shown.length) console.log("  … " + (problems.length - shown.length) + " more");
  console.log("check-i18n: " + notes.length + "/" + LANGS.length + " language(s), " + problems.length + " problem(s)");
}
process.exit(problems.length === 0 ? 0 : 1);
