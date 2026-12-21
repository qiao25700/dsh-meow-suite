// src/prompt-loader.ts
import { join as join2, dirname as dirname2 } from "node:path";
import { fileURLToPath } from "node:url";

// src/home-dir.ts
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
var DEFAULT_HOME_DIR = join(homedir(), ".dsh-meow");
function envHomeDir() {
  const v = process.env.MEOW_MEMORY_HOME?.trim();
  if (v === void 0 || v === "") return void 0;
  const r = resolve(v);
  if (r === dirname(r) || r === resolve(homedir())) return void 0;
  return r;
}
function homePointerFile() {
  return join(dshHomeDir(), "storages", "meow-memory-home.json");
}
function readHomePointer() {
  try {
    const parsed = JSON.parse(readFileSync(homePointerFile(), "utf8"));
    if (typeof parsed.homeDir !== "string") return void 0;
    const r = resolve(parsed.homeDir.trim());
    if (!isAbsolute(r) || r === dirname(r) || r === resolve(homedir()) || !existsSync(r)) return void 0;
    return r;
  } catch {
    return void 0;
  }
}
function fallbackHomeDir() {
  return envHomeDir() ?? readHomePointer() ?? DEFAULT_HOME_DIR;
}
var active = fallbackHomeDir();
function dshHomeDir() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}

// src/prompt-loader.ts
var PROMPTS_DIR = join2(dirname2(fileURLToPath(import.meta.url)), "prompts");
var DEFAULT_LANG = "zh";
var currentLang = DEFAULT_LANG;
function getPromptLang() {
  return currentLang;
}

// src/bm25.ts
var CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3005\u30fc]/u;
var WORD = /[\p{L}\p{N}]/u;
function classify(cp) {
  if (CJK.test(cp)) return "cjk";
  if (WORD.test(cp)) return "word";
  return "skip";
}
function tokenize(text) {
  const lang = getPromptLang().toLowerCase().split(/[-_]/)[0];
  const cps = Array.from(text.normalize("NFKC"));
  const out = [];
  let i = 0;
  while (i < cps.length) {
    const cls = classify(cps[i]);
    if (cls === "skip") {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < cps.length && classify(cps[j]) === cls) j++;
    const run = cps.slice(i, j);
    if (cls === "cjk") {
      if (run.length >= 2) {
        for (let k = 0; k + 1 < run.length; k++) out.push(run[k] + run[k + 1]);
      }
    } else {
      out.push(run.join("").toLowerCase());
    }
    i = j;
  }
  return lang === "en" ? normalizeEn(out) : out;
}
var EN_STOPWORDS = /* @__PURE__ */ new Set([
  "a",
  "about",
  "above",
  "after",
  "again",
  "against",
  "all",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "below",
  "between",
  "both",
  "but",
  "by",
  "can",
  "cannot",
  "could",
  "d",
  "did",
  "do",
  "does",
  "doing",
  "don",
  "down",
  "during",
  "each",
  "few",
  "for",
  "from",
  "further",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "itself",
  "just",
  "ll",
  "m",
  "me",
  "more",
  "most",
  "my",
  "myself",
  "no",
  "nor",
  "not",
  "now",
  "of",
  "off",
  "on",
  "once",
  "only",
  "or",
  "other",
  "ought",
  "our",
  "ours",
  "ourselves",
  "out",
  "over",
  "own",
  "re",
  "s",
  "same",
  "she",
  "should",
  "so",
  "some",
  "such",
  "t",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "ve",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves"
]);
function normalizeEn(tokens) {
  const out = [];
  for (const t of tokens) {
    if (EN_STOPWORDS.has(t)) continue;
    out.push(/^[a-z]+$/.test(t) ? stemEn(t) : t);
  }
  return out;
}
var PORTER_STEP2 = {
  ational: "ate",
  tional: "tion",
  enci: "ence",
  anci: "ance",
  izer: "ize",
  bli: "ble",
  alli: "al",
  entli: "ent",
  eli: "e",
  ousli: "ous",
  ization: "ize",
  ation: "ate",
  ator: "ate",
  alism: "al",
  iveness: "ive",
  fulness: "ful",
  ousness: "ous",
  aliti: "al",
  iviti: "ive",
  biliti: "ble",
  logi: "log"
};
var PORTER_STEP3 = {
  icate: "ic",
  ative: "",
  alize: "al",
  iciti: "ic",
  ical: "ic",
  ful: "",
  ness: ""
};
var CONS = "[^aeiou]";
var VOW = "[aeiouy]";
var CONS_SEQ = `${CONS}[^aeiouy]*`;
var VOW_SEQ = `${VOW}[aeiou]*`;
var MGR0 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}`);
var MEQ1 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}(${VOW_SEQ})?$`);
var MGR1 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}${VOW_SEQ}${CONS_SEQ}`);
var HAS_VOWEL = new RegExp(`^(${CONS_SEQ})?${VOW}`);
function stemEn(word) {
  let w = word;
  if (w.length <= 2) return w;
  if (/(ss|i)es$/.test(w)) w = w.replace(/(ss|i)es$/, "$1");
  else if (/([^s])s$/.test(w)) w = w.replace(/([^s])s$/, "$1");
  if (/eed$/.test(w)) {
    const stem = w.slice(0, -3);
    if (MGR0.test(stem)) w = w.slice(0, -1);
  } else if (/(ed|ing)$/.test(w)) {
    const stem = w.replace(/(ed|ing)$/, "");
    if (HAS_VOWEL.test(stem)) {
      w = stem;
      if (/(at|bl|iz)$/.test(w)) w += "e";
      else if (/([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1);
      else if (new RegExp(`^${CONS_SEQ}${VOW}[^aeiouwxy]$`).test(w)) w += "e";
    }
  }
  if (/y$/.test(w)) {
    const stem = w.slice(0, -1);
    if (HAS_VOWEL.test(stem)) w = `${stem}i`;
  }
  for (const [suffix, repl] of Object.entries(PORTER_STEP2)) {
    if (w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length);
      if (MGR0.test(stem)) w = stem + repl;
      break;
    }
  }
  for (const [suffix, repl] of Object.entries(PORTER_STEP3)) {
    if (w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length);
      if (MGR0.test(stem)) w = stem + repl;
      break;
    }
  }
  const step4 = /(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;
  if (step4.test(w)) {
    const stem = w.replace(step4, "");
    if (MGR1.test(stem)) w = stem;
  } else if (/(s|t)(ion)$/.test(w)) {
    const stem = w.replace(/(s|t)(ion)$/, "$1");
    if (MGR1.test(stem)) w = stem;
  }
  if (/e$/.test(w)) {
    const stem = w.slice(0, -1);
    if (MGR1.test(stem) || MEQ1.test(stem) && !new RegExp(`^${CONS_SEQ}${VOW}[^aeiouwxy]$`).test(stem)) w = stem;
  }
  if (/ll$/.test(w) && MGR1.test(w)) w = w.slice(0, -1);
  return w;
}

// src/dedup.ts
var DEDUP_COS = 0.55;
var DEDUP_KW = 3;
var DEDUP_STRONG_COS = 0.72;
var DEDUP_STRONG_COV = 0.6;
var DEDUP_COV_ONLY = 0.78;
function dupTfMap(tokens) {
  const m = /* @__PURE__ */ new Map();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}
function dupCos(ta, tb) {
  const ma = dupTfMap(ta);
  const mb = dupTfMap(tb);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [t, c] of ma) {
    na += c * c;
    const d = mb.get(t);
    if (d) dot += c * d;
  }
  for (const c of mb.values()) nb += c * c;
  return !na || !nb ? 0 : dot / Math.sqrt(na * nb);
}
function dupCov(target, against) {
  if (!target.size) return 0;
  let inter = 0;
  for (const t of target) if (against.has(t)) inter++;
  return inter / target.size;
}
function dupKwOverlap(a, b) {
  const A = (a ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  const B = (b ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  let n = 0;
  for (const x of A) {
    for (const y of B) {
      if (x === y || x.length >= 4 && y.includes(x) || y.length >= 4 && x.includes(y)) {
        n++;
        break;
      }
    }
  }
  return n;
}
function dupPairScore(oldContent, newContent, oldKeywords, newKeywords) {
  const la = tokenize(oldContent);
  const lb = tokenize(newContent);
  const ta = new Set(la);
  const tb = new Set(lb);
  const cos = dupCos(la, lb);
  const covOld = dupCov(ta, tb);
  const covNew = dupCov(tb, ta);
  const kw = dupKwOverlap(oldKeywords, newKeywords);
  const hit = cos >= DEDUP_COS && kw >= DEDUP_KW || cos >= DEDUP_STRONG_COS && Math.max(covOld, covNew) >= DEDUP_STRONG_COV || Math.max(covOld, covNew) >= DEDUP_COV_ONLY;
  return { hit, cos, covOld, covNew, kw };
}
function dupMergedContent(oldContent, newContent) {
  const ta = new Set(tokenize(oldContent));
  const tb = new Set(tokenize(newContent));
  const covOld = dupCov(ta, tb);
  const covNew = dupCov(tb, ta);
  if (covOld >= 0.9) return newContent;
  if (covNew >= 0.5) return oldContent;
  if (oldContent.includes(newContent)) return oldContent;
  const head = String(oldContent).replace(/[\u3002\uFF1B;\uFF0C,\s]+$/, "");
  const joined = `${head}\uFF1B\u53E6\uFF1A${newContent}`;
  return joined.length <= 700 ? joined : `${head}\uFF1B\u53E6\uFF1A${newContent.slice(0, 180)}\u2026`;
}
function dupMergeKeywords(a, b) {
  const out = [];
  for (const k of [...a ?? [], ...b ?? []]) {
    const v = String(k).trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, 13);
}
export {
  DEDUP_COS,
  DEDUP_COV_ONLY,
  DEDUP_KW,
  DEDUP_STRONG_COS,
  DEDUP_STRONG_COV,
  dupCos,
  dupCov,
  dupKwOverlap,
  dupMergeKeywords,
  dupMergedContent,
  dupPairScore,
  dupTfMap
};
//# sourceMappingURL=dedup.js.map
