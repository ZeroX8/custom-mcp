// Lightweight heuristic code knowledge graph for the `codegraph` tool.
// No external parser dependencies: file listing via ripgrep (fs fallback),
// regex/brace/indentation symbol extraction for common languages, call/import
// resolution, and a per-project JSON cache under $MCP_MEMORY_DIR/codegraph.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const CACHE_VERSION = 1;
const MAX_FILE_BYTES = 800_000;
const MAX_FILES = 20_000;
const IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "target", ".venv", "venv",
  "__pycache__", "coverage", "vendor", ".next", ".nuxt", ".cache",
  ".codegraph", ".codegraph-wsl", ".idea", ".vscode", ".turbo",
]);
const STOP_WORDS = new Set([
  "the", "and", "for", "how", "does", "what", "where", "when", "why", "who",
  "which", "that", "this", "with", "from", "into", "about", "work", "works",
  "use", "used", "using", "call", "calls", "called", "find", "show", "explain",
  "code", "function", "functions", "method", "methods", "file", "files",
  "class", "classes", "are", "is", "in", "on", "of", "to", "a", "an", "it",
  "all", "path", "paths", "reach", "reaches", "between", "via", "through",
]);

const LANGS = {
  js: { exts: [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"] },
  python: { exts: [".py"] },
  rust: { exts: [".rs"] },
  go: { exts: [".go"] },
  java: { exts: [".java"] },
  csharp: { exts: [".cs"] },
  cpp: { exts: [".c", ".h", ".cpp", ".hpp", ".cc", ".hh", ".cxx"] },
  gdscript: { exts: [".gd"] },
};
const EXT_LANG = new Map();
for (const [lang, info] of Object.entries(LANGS)) {
  for (const ext of info.exts) EXT_LANG.set(ext, lang);
}

const CONTROL = new Set([
  "if", "for", "while", "switch", "catch", "function", "return", "typeof",
  "sizeof", "new", "delete", "throw", "else", "do", "try", "finally", "case",
  "when", "unless", "until", "match", "select", "with", "assert", "in", "and",
  "or", "not", "yield", "await", "super", "this", "self", "print", "println",
]);

// ---------- generic text helpers ----------

function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}
function lineOfOffset(starts, off) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1; // 1-based
}
function indentOf(line) {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0].replace(/\t/g, "    ").length : 0;
}
function splitIdentifiers(s) {
  return String(s)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9_$]+|_+/)
    .filter((t) => t && t.length >= 2);
}
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clip(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** Index of matching closing brace for text[start] === "{" (rough state machine). */
function braceEnd(text, openIdx) {
  let depth = 0;
  let mode = null; // "//", "/*", "'", '"', "`"
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (mode === "//") {
      if (c === "\n") mode = null;
      continue;
    }
    if (mode === "/*") {
      if (c === "*" && n === "/") { mode = null; i++; }
      continue;
    }
    if (mode) {
      if (c === "\\") { i++; continue; }
      if ((mode === '"' && c === '"') || (mode === "'" && c === "'") || (mode === "`" && c === "`")) mode = null;
      continue;
    }
    if (c === "/" && n === "/") { mode = "//"; i++; continue; }
    if (c === "/" && n === "*") { mode = "/*"; i++; continue; }
    if (c === "#" && text[openIdx] === "{" && (i === openIdx || text[i - 1] === "\n" || /\s/.test(text[i - 1]))) {
      // Python-ish? Braces languages shouldn't treat # comments except property; skip
    }
    if (c === '"' || c === "'" || c === "`") { mode = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function braceRange(text, starts, fromIdx) {
  const brace = text.indexOf("{", fromIdx);
  if (brace === -1) return [lineOfOffset(starts, fromIdx), lineOfOffset(starts, fromIdx)];
  return [lineOfOffset(starts, Math.min(fromIdx, brace)), lineOfOffset(starts, brace)];
}

function braceBlock(text, starts, fromIdx) {
  const open = text.indexOf("{", fromIdx);
  if (open === -1) {
    const line = lineOfOffset(starts, fromIdx);
    return [line, line];
  }
  const close = braceEnd(text, open);
  if (close === -1) return [lineOfOffset(starts, fromIdx), lineOfOffset(starts, text.length)];
  return [lineOfOffset(starts, fromIdx), lineOfOffset(starts, close)];
}

function indentationRange(lines, startLine, baseIndent) {
  let end = startLine;
  for (let i = startLine; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.trim()) { continue; }
    const trimmed = ln.trim();
    if (trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("@")) continue;
    if (indentOf(ln) <= baseIndent) break;
    end = i + 1;
  }
  return end;
}

// ---------- calls and imports ----------

const CALL_KEYWORDS = new Set([...CONTROL, "if", "for", "while", "switch", "catch", "return", "new", "typeof", "sizeof", "function", "def", "class", "struct", "enum", "match", "print", "println", "assert", "super", "this", "self"]);

function extractCalls(text, startLine, endLine, lang) {
  const lines = text.split("\n");
  const calls = [];
  const seen = new Set();
  const ident = lang === "js" ? "[A-Za-z_$][\\w$]*" : "[A-Za-z_]\\w*";
  const re = new RegExp(`\\b(${ident})\\s*(?:<[^>{}]*>)?\\s*\\(`, "g");
  for (let ln = startLine; ln <= endLine && ln <= lines.length; ln++) {
    const line = lines[ln - 1] ?? "";
    if (/^\s*(\/\/|\/\*|\*|#)/.test(line)) continue;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) {
      const name = m[1];
      if (CALL_KEYWORDS.has(name)) continue;
      // Skip the declaration line itself for `foo(` defining a function.
      if (ln === startLine && ln === endLine && /^\s*(?:function|def|fn|func|class|struct|enum|interface|trait|impl)\b/.test(line)) continue;
      const key = `${name}:${ln}`;
      if (!seen.has(key)) {
        seen.add(key);
        calls.push({ name, line: ln });
      }
    }
  }
  return calls;
}

function resolveRelativeFile(fromRel, spec, files) {
  if (!spec) return null;
  let clean = spec.split("?")[0].split("#")[0];
  if (clean.startsWith("res://")) clean = clean.slice(6);
  const fromDir = path.posix.dirname(fromRel);
  let base;
  if (clean.startsWith(".")) base = path.posix.normalize(path.posix.join(fromDir, clean));
  else if (spec.startsWith("res://") || spec.startsWith("/")) base = clean.replace(/^\/+/, "");
  else return null;
  const candidates = [base];
  if (!path.posix.extname(base)) {
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".gd", ".rs", ".go", ".json", ".css"]) candidates.push(base + ext);
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".gd"]) candidates.push(path.posix.join(base, "index" + ext));
  }
  for (const c of candidates) if (files[c]) return c;
  return null;
}

function jsImports(text, rel, files) {
  const raw = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!/^(?:import\b|export\b.*\bfrom\b|const\s+.*=\s*require\()/.test(t) && !/\brequire\s*\(/.test(t) && !/\bimport\s*\(/.test(t)) continue;
    const re = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(line))) raw.push(m[1]);
    const side = /^\s*import\s*["']([^"']+)["']/.exec(line);
    if (side) raw.push(side[1]);
  }
  const resolved = [...new Set(raw.map((s) => resolveRelativeFile(rel, s, files)).filter(Boolean))];
  return { raw: [...new Set(raw)], resolved };
}

function pythonModuleCandidates(fromRel, mod, level) {
  const fromDir = path.posix.dirname(fromRel);
  let base;
  if (level > 0) {
    const parts = fromDir === "." ? [] : fromDir.split("/");
    const up = Math.max(0, level - 1);
    base = parts.slice(0, parts.length - up).join("/");
    const suffix = mod ? mod.replace(/\./g, "/") : "";
    base = [base, suffix].filter(Boolean).join("/");
  } else {
    base = mod.replace(/\./g, "/");
  }
  return [base + ".py", path.posix.join(base, "__init__.py")];
}

function pythonImports(text, rel, files) {
  const raw = [], resolved = [];
  for (const line of text.split("\n")) {
    let m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+/.exec(line);
    if (m) {
      const dotted = `${m[1] ? "." : ""}${m[2]}`;
      raw.push(dotted);
      const level = m[1].length;
      for (const c of pythonModuleCandidates(rel, m[2], level)) if (files[c]) resolved.push(c);
      continue;
    }
    m = /^\s*import\s+([\w.,\s]+)/.exec(line);
    if (m) {
      for (const part of m[1].split(",")) {
        const mod = part.trim().split(/\s+as\s+/)[0].trim();
        if (!mod) continue;
        raw.push(mod);
        for (const c of pythonModuleCandidates(rel, mod, 0)) if (files[c]) resolved.push(c);
      }
    }
  }
  return { raw: [...new Set(raw)], resolved: [...new Set(resolved)] };
}

function rustImports(text, rel, files) {
  const raw = [], resolved = [];
  for (const line of text.split("\n")) {
    const m = /^\s*use\s+([^;]+);/.exec(line);
    if (!m) continue;
    const spec = m[1].trim();
    raw.push(spec);
    const parts = spec.replace(/[{}*]/g, "").split("::").map((s) => s.trim()).filter(Boolean);
    let candidates = [];
    if (parts[0] === "crate") candidates = [parts.slice(1).join("/")];
    else if (parts[0] === "super") candidates = [path.posix.join(path.posix.dirname(rel), parts.slice(1).join("/"))];
    else if (parts[0] === "self") candidates = [path.posix.join(path.posix.dirname(rel), parts.slice(1).join("/"))];
    else candidates = [parts.join("/"), "src/" + parts.join("/")];
    for (const base of candidates) {
      for (const c of [base + ".rs", path.posix.join(base, "mod.rs")]) {
        if (files[c]) resolved.push(c);
      }
      // A use path may name a module followed by an item; try parent prefixes.
      const parent = path.posix.dirname(base);
      if (parent && parent !== ".") for (const c of [parent + ".rs", path.posix.join(parent, "mod.rs")]) if (files[c]) resolved.push(c);
    }
  }
  return { raw: [...new Set(raw)], resolved: [...new Set(resolved)] };
}

function goImports(text, rel, files) {
  const raw = [];
  const re = /import\s*(?:\(([\s\S]*?)\)|(?:[A-Za-z_.]\w*\s+)?"([^"]+)")/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) {
      for (const q of m[1].matchAll(/"([^"]+)"/g)) raw.push(q[1]);
    } else if (m[2]) raw.push(m[2]);
  }
  const resolved = [];
  for (const spec of raw) {
    const seg = spec.split("/").filter(Boolean);
    if (!seg.length) continue;
    const suffix = seg.join("/");
    for (const f of Object.keys(files)) {
      if (f === suffix || f.startsWith(suffix + "/") || f.endsWith("/" + suffix + ".go")) { resolved.push(f); break; }
      if (path.posix.dirname(f).endsWith(seg[seg.length - 1]) && f.endsWith(".go")) { resolved.push(f); break; }
    }
  }
  return { raw: [...new Set(raw)], resolved: [...new Set(resolved)] };
}

function cImports(text, rel, files) {
  const raw = [], resolved = [];
  for (const line of text.split("\n")) {
    const inc = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/.exec(line);
    if (inc) {
      raw.push(inc[1]);
      const r = resolveRelativeFile(rel, inc[1].startsWith(".") ? inc[1] : "./" + inc[1], files);
      if (r) resolved.push(r);
      continue;
    }
    const using = /^\s*using\s+([\w.]+)\s*;/.exec(line);
    if (using) raw.push(using[1]);
    const imp = /^\s*import\s+([\w.*]+)\s*;/.exec(line);
    if (imp) raw.push(imp[1]);
  }
  return { raw: [...new Set(raw)], resolved: [...new Set(resolved)] };
}

function gdImports(text, rel, files) {
  const raw = [], resolved = [];
  for (const line of text.split("\n")) {
    const re = /(?:preload|load)\s*\(\s*["']([^"']+)["']\s*\)|extends\s+["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(line))) {
      const spec = m[1] ?? m[2];
      if (!spec || !spec.startsWith("res://")) continue;
      raw.push(spec);
      const r = resolveRelativeFile(rel, spec, files);
      if (r) resolved.push(r);
    }
  }
  return { raw: [...new Set(raw)], resolved: [...new Set(resolved)] };
}

// ---------- symbol parsers ----------

function addDef(defs, start, end) {
  const key = `${start.startLine}:${start.name}:${start.kind}`;
  if (!start.name || defs.some((d) => `${d.startLine}:${d.name}:${d.kind}` === key)) return;
  defs.push({ ...start, endLine: Math.max(start.startLine, end) });
}

function parseJs(text, rel, files) {
  const defs = [];
  const starts = lineStartsOf(text);
  let m, re;
  re = /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = re.exec(text))) {
    const [s, e] = braceBlock(text, starts, m.index);
    addDef(defs, { name: m[1], kind: "class", startLine: s }, e);
  }
  re = /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = re.exec(text))) addDef(defs, { name: m[1], kind: "interface", startLine: lineOfOffset(starts, m.index) }, braceBlock(text, starts, m.index)[1]);
  re = /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/gm;
  while ((m = re.exec(text))) {
    const s = lineOfOffset(starts, m.index);
    const semi = text.indexOf(";", m.index);
    const e = semi === -1 ? s : Math.min(lineOfOffset(starts, semi), s + 30);
    addDef(defs, { name: m[1], kind: "type", startLine: s }, e);
  }
  re = /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = re.exec(text))) addDef(defs, { name: m[1], kind: "enum", startLine: lineOfOffset(starts, m.index) }, braceBlock(text, starts, m.index)[1]);
  re = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm;
  while ((m = re.exec(text))) {
    const [s, e] = braceBlock(text, starts, m.index);
    addDef(defs, { name: m[1], kind: "function", startLine: s, exported: /export/.test(m[0]) }, e);
  }
  re = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g;
  while ((m = re.exec(text))) {
    const s = lineOfOffset(starts, m.index + (m[0].startsWith("\n") ? 1 : 0));
    const arrow = text.indexOf("=>", m.index);
    let brace = -1;
    if (arrow !== -1) brace = text.indexOf("{", arrow);
    else {
      const fn = text.indexOf("function", m.index);
      const paren = fn === -1 ? -1 : text.indexOf(")", fn);
      brace = paren === -1 ? -1 : text.indexOf("{", paren);
    }
    const nl = text.indexOf("\n", m.index);
    let e = s;
    if (brace !== -1 && (nl === -1 || brace < nl)) e = lineOfOffset(starts, braceEnd(text, brace) === -1 ? brace : braceEnd(text, brace));
    else {
      const semi = text.indexOf(";", m.index);
      if (semi !== -1) e = Math.min(lineOfOffset(starts, semi), s + 20);
    }
    addDef(defs, { name: m[1], kind: "function", startLine: s, exported: /export/.test(m[0]) }, e);
  }
  // Methods inside class bodies.
  const classDefs = defs.filter((d) => d.kind === "class");
  const lines = text.split("\n");
  for (const cls of classDefs) {
    const bodyStart = cls.startLine + 1;
    const bodyEnd = cls.endLine;
    let mm;
    const methodRe = /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set|declare)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>{}]*>)?\s*\([^;{}]*\)\s*(?::[^{;]+)?\{/gm;
    const chunk = lines.slice(bodyStart - 1, bodyEnd).join("\n");
    const chunkStarts = lineStartsOf(chunk);
    while ((mm = methodRe.exec(chunk))) {
      const name = mm[1];
      if (CONTROL.has(name) || name === "if" || name === "for" || name === "while" || name === "switch" || name === "catch") continue;
      const s = bodyStart + lineOfOffset(chunkStarts, mm.index) - 1;
      const absOpen = (text.split("\n").slice(0, s - 1).join("\n").length) + (s > 1 ? 1 : 0);
      void absOpen;
      const localOpen = chunk.indexOf("{", mm.index);
      let e = s;
      if (localOpen !== -1) {
        const close = braceEnd(chunk, localOpen);
        if (close !== -1) e = bodyStart + lineOfOffset(chunkStarts, close) - 1;
      }
      addDef(defs, { name, kind: "method", startLine: s, classHint: cls.name }, e);
    }
    const arrowFieldRe = /^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/gm;
    while ((mm = arrowFieldRe.exec(chunk))) {
      const s = bodyStart + lineOfOffset(chunkStarts, mm.index + (mm[0].startsWith("\n") ? 1 : 0)) - 1;
      const arrow = chunk.indexOf("=>", mm.index);
      const open = arrow === -1 ? -1 : chunk.indexOf("{", arrow);
      const close = open === -1 ? -1 : braceEnd(chunk, open);
      addDef(defs, { name: mm[1], kind: "method", startLine: s, classHint: cls.name }, close === -1 ? s : bodyStart + lineOfOffset(chunkStarts, close) - 1);
    }
  }
  // Object-literal functions (e.g. exported tool `handler: async (...) => { ... }`).
  re = /(?:^|\n)[ \t]*(?:async\s+)?([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(?:function\s*\*?\s*[A-Za-z_$]*\s*\([^)]*\)\s*\{|\([^)]*\)\s*(?::[^={]+\s*)?=>\s*\{|[A-Za-z_$][\w$]*\s*=>\s*\{)/g;
  while ((m = re.exec(text))) {
    const s = lineOfOffset(starts, m.index + (m[0].startsWith("\n") ? 1 : 0));
    const arrow = text.indexOf("=>", m.index);
    let brace = -1;
    if (arrow !== -1) brace = text.indexOf("{", arrow);
    else {
      const fn = text.indexOf("function", m.index);
      const paren = fn === -1 ? -1 : text.indexOf(")", text.indexOf("(", fn));
      brace = paren === -1 ? -1 : text.indexOf("{", paren);
    }
    const close = brace === -1 ? -1 : braceEnd(text, brace);
    addDef(defs, { name: m[1], kind: "function", startLine: s }, close === -1 ? s : lineOfOffset(starts, close));
  }
  const imports = jsImports(text, rel, files);
  return { defs, imports };
}

function parsePython(text, rel, files) {
  const defs = [];
  const lines = text.split("\n");
  const imports = pythonImports(text, rel, files);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m = /^([ \t]*)class\s+(\w+)\s*(?:\([^)]*\))?\s*:/.exec(line);
    if (m) {
      const base = indentOf(line);
      addDef(defs, { name: m[2], kind: "class", startLine: i + 1 }, indentationRange(lines, i + 1, base));
      continue;
    }
    m = /^([ \t]*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(line);
    if (m) {
      const base = indentOf(line);
      addDef(defs, { name: m[2], kind: "function", startLine: i + 1 }, indentationRange(lines, i + 1, base));
    }
  }
  return { defs, imports };
}

function parseGDScript(text, rel, files) {
  const defs = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m = /^([ \t]*)class\s+(\w+)/.exec(line);
    if (m) {
      addDef(defs, { name: m[2], kind: "class", startLine: i + 1 }, indentationRange(lines, i + 1, indentOf(line)));
      continue;
    }
    m = /^([ \t]*)(?:static\s+)?func\s+(\w+)\s*\(/.exec(line);
    if (m) {
      addDef(defs, { name: m[2], kind: "function", startLine: i + 1 }, indentationRange(lines, i + 1, indentOf(line)));
      continue;
    }
    m = /^\s*signal\s+(\w+)/.exec(line);
    if (m) addDef(defs, { name: m[1], kind: "signal", startLine: i + 1 }, i + 1);
    m = /^\s*class_name\s+(\w+)/.exec(line);
    if (m) addDef(defs, { name: m[1], kind: "class", startLine: i + 1 }, i + 1);
  }
  return { defs, imports: gdImports(text, rel, files) };
}

function parseRust(text, rel, files) {
  const defs = [];
  const starts = lineStartsOf(text);
  let m, re;
  re = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/gm;
  while ((m = re.exec(text))) {
    const [s, e] = braceBlock(text, starts, m.index);
    addDef(defs, { name: m[1], kind: "function", startLine: s }, e);
  }
  re = /^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+(\w+)/gm;
  while ((m = re.exec(text))) addDef(defs, { name: m[2], kind: m[1], startLine: lineOfOffset(starts, m.index) }, braceBlock(text, starts, m.index)[1]);
  re = /^\s*impl(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?(\w+)/gm;
  while ((m = re.exec(text))) addDef(defs, { name: m[1], kind: "impl", startLine: lineOfOffset(starts, m.index) }, braceBlock(text, starts, m.index)[1]);
  return { defs, imports: rustImports(text, rel, files) };
}

function parseGo(text, rel, files) {
  const defs = [];
  const starts = lineStartsOf(text);
  let m, re;
  re = /^\s*func\s+(?:\(\s*\w*\s*\*?([A-Za-z_]\w*)\s*\)\s*)?([A-Za-z_]\w*)\s*\(/gm;
  while ((m = re.exec(text))) {
    const [s, e] = braceBlock(text, starts, m.index);
    addDef(defs, { name: m[2] || m[1], kind: "function", startLine: s, classHint: m[1] || undefined }, e);
  }
  re = /^\s*type\s+(\w+)\s+(struct|interface|enum|func|map|slice)/gm;
  while ((m = re.exec(text))) {
    const kind = m[2] === "struct" ? "struct" : m[2] === "interface" ? "interface" : "type";
    addDef(defs, { name: m[1], kind, startLine: lineOfOffset(starts, m.index) }, kind === "type" ? lineOfOffset(starts, m.index) : braceBlock(text, starts, m.index)[1]);
  }
  return { defs, imports: goImports(text, rel, files) };
}

function parseCLike(text, rel, files, lang) {
  const defs = [];
  const starts = lineStartsOf(text);
  const lines = text.split("\n");
  const typeKind = { class: "class", struct: "struct", interface: "interface", enum: "enum", record: "class", namespace: "namespace" };
  let m, re;
  re = /^\s*(?:(?:public|private|protected|static|final|abstract|sealed|partial|unsafe|internal|export|extern|typedef)\s+)*(class|struct|interface|enum|record|namespace)\s+([A-Za-z_]\w*)/gm;
  while ((m = re.exec(text))) {
    const kind = typeKind[m[1]] || m[1];
    addDef(defs, { name: m[2], kind, startLine: lineOfOffset(starts, m.index) }, m[1] === "namespace" ? braceBlock(text, starts, m.index)[1] : braceBlock(text, starts, m.index)[1]);
  }
  // Methods inside type bodies (constructors, overloads, methods).
  const typeDefs = defs.filter((d) => ["class", "struct", "interface", "namespace"].includes(d.kind));
  for (const cls of typeDefs) {
    const chunk = lines.slice(cls.startLine, cls.endLine).join("\n");
    const chunkStarts = lineStartsOf(chunk);
    let mm;
    const methodRe = /^\s*(?:(?:public|private|protected|internal|static|final|abstract|virtual|override|async|extern|inline|constexpr|unsafe|synchronized|native|sealed|new|readonly|const)\s+)*([A-Za-z_]\w*)\s*(?:<[^>{}]*>)?\s*\([^;{}]*\)\s*(?:const\s*)?(?:(?:noexcept|override|final)\s*)*\{/gm;
    while ((mm = methodRe.exec(chunk))) {
      const name = mm[1];
      if (CONTROL.has(name) || ["if", "for", "while", "switch", "catch", "return", "sizeof"].includes(name)) continue;
      const s = cls.startLine + lineOfOffset(chunkStarts, mm.index);
      const open = chunk.indexOf("{", mm.index);
      const close = open === -1 ? -1 : braceEnd(chunk, open);
      const e = close === -1 ? s : cls.startLine + lineOfOffset(chunkStarts, close);
      if (s <= cls.endLine) addDef(defs, { name, kind: "method", startLine: s, classHint: cls.name }, e);
    }
  }
  // Free functions (C/C++/C# top-level functions, Java static? mostly C-like).
  if (lang === "cpp" || lang === "csharp" || lang === "java") {
    re = /^\s*(?:template\s*<[^>]*>\s*)?(?:(?:public|private|protected|static|final|abstract|virtual|inline|extern|async|constexpr|unsafe|internal|const|unsigned|signed|long|short)\s+)*(?:[A-Za-z_][\w:<>,.*&\[\]]*\s+)+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:throws\s+[\w, ]+)?(?:->\s*[\w:<>&*\s]+)?\{/gm;
    while ((m = re.exec(text))) {
      const name = m[1];
      if (CONTROL.has(name)) continue;
      const [s, e] = braceBlock(text, starts, m.index);
      // skip methods already captured inside a type range
      if (defs.some((d) => d.startLine === s && d.name === name)) continue;
      if (typeDefs.some((t) => s > t.startLine && s <= t.endLine)) continue;
      addDef(defs, { name, kind: "function", startLine: s }, e);
    }
  }
  return { defs, imports: cImports(text, rel, files) };
}

async function parseFile(rel, abs, lang, files) {
  let text;
  try { text = await fsp.readFile(abs, "utf8"); } catch { return null; }
  let parsed;
  if (lang === "js") parsed = parseJs(text, rel, files);
  else if (lang === "python") parsed = parsePython(text, rel, files);
  else if (lang === "rust") parsed = parseRust(text, rel, files);
  else if (lang === "go") parsed = parseGo(text, rel, files);
  else if (lang === "gdscript") parsed = parseGDScript(text, rel, files);
  else parsed = parseCLike(text, rel, files, lang);
  const { defs, imports } = parsed;
  const lines = text.split("\n");
  return { text, lines, defs, imports };
}

// ---------- project scan / index build ----------

function listFilesFallback(root) {
  const out = [];
  const walk = (dir, relDir = "") => {
    if (out.length >= MAX_FILES) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name)) continue;
        walk(path.join(dir, e.name), relDir ? relDir + "/" + e.name : e.name);
      } else if (e.isFile()) {
        const rel = relDir ? relDir + "/" + e.name : e.name;
        out.push(rel);
      }
    }
  };
  walk(root);
  return out;
}

function listProjectFiles(root) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("rg", ["--files", "--hidden", "--glob", "!**/.git/**", "--glob", "!**/node_modules/**"], { cwd: root });
    } catch {
      return resolve(listFilesFallback(root));
    }
    let stdout = "", stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", () => { clearTimeout(timer); resolve(listFilesFallback(root)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) return resolve(listFilesFallback(root));
      resolve(stdout.split("\n").map((l) => l.trim().replace(/^\.\//, "")).filter(Boolean));
    });
  });
}

function hashRoot(root) {
  return crypto.createHash("sha1").update(root).digest("hex").slice(0, 16);
}
function cacheDir() {
  const base = process.env.MCP_MEMORY_DIR ||
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "mcp-memory");
  return path.join(base, "codegraph");
}
function cacheFile(root) {
  return path.join(cacheDir(), hashRoot(root) + ".json");
}

async function scanSourceFiles(root) {
  const listed = await listProjectFiles(root);
  const files = [];
  for (const rel of listed) {
    if (files.length >= MAX_FILES) break;
    const ext = path.posix.extname(rel).toLowerCase();
    const lang = EXT_LANG.get(ext);
    if (!lang) continue;
    if (rel.endsWith(".min.js") || rel.includes("/.")) {
      // allow .github? source rarely; skip segment starting with dot
    }
    const segments = rel.split("/");
    if (segments.some((s) => IGNORE_DIRS.has(s) || (s.startsWith(".") && s !== ".github"))) continue;
    const abs = path.join(root, rel);
    let st;
    try { st = await fsp.stat(abs); } catch { continue; }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
    files.push({ rel, abs, lang, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) });
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function fingerprintOf(files) {
  return crypto.createHash("sha1").update(files.map((f) => `${f.rel}|${f.size}|${f.mtimeMs}`).join("\n")).digest("hex");
}

function assignParentsAndIds(defs, rel, fileSymbols) {
  defs.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  for (const d of defs) {
    let best = null;
    for (const other of defs) {
      if (other === d) continue;
      if (other.startLine <= d.startLine && other.endLine >= d.endLine &&
          (other.startLine < d.startLine || other.endLine > d.endLine || other.name !== d.name)) {
        if (d.classHint && other.kind === "class" && other.name === d.classHint) { best = other; break; }
        if (!best || (other.startLine >= best.startLine && other.endLine <= best.endLine)) best = other;
      }
    }
    let parent = null;
    if (best && best.name !== d.name) {
      // Avoid arbitrary overlap of same-line declarations unless classHint; allow nested function.
      if (best.startLine < d.startLine || best.endLine > d.endLine) parent = best;
    }
    d.parentName = parent ? parent.name : (d.classHint || null);
    d.qualname = parent ? `${parent.qualname || parent.name}.${d.name}` : (d.classHint ? `${d.classHint}.${d.name}` : d.name);
    const id = `${rel}:${d.startLine}:${d.name}`;
    const sym = {
      id, name: d.name, qualname: d.qualname, kind: d.kind === "function" && parent && ["class", "interface", "struct", "trait", "impl"].includes(parent.kind) ? "method" : d.kind,
      file: rel, start: d.startLine, end: d.endLine,
      parent: parent ? parent.qualname : (d.classHint || null),
      exported: d.exported || false,
    };
    let uniqueId = id, n = 2;
    while (fileSymbols[uniqueId]) uniqueId = `${id}~${n++}`;
    sym.id = uniqueId;
    fileSymbols[uniqueId] = sym;
    d._id = uniqueId;
  }
}

function resolveImports(allImports, files) {
  const resolvedSet = new Set();
  for (const imp of allImports) for (const r of imp.resolved || []) resolvedSet.add(r);
  return [...resolvedSet];
}

function resolveCalls(symbols, files) {
  const byName = new Map();
  for (const s of Object.values(symbols)) {
    const arr = byName.get(s.name) || [];
    arr.push(s);
    byName.set(s.name, arr);
  }
  for (const s of Object.values(symbols)) {
    const imported = new Set(files[s.file]?.resolvedImports || []);
    const parentClass = s.parent ? s.parent.split(".").pop() : null;
    for (const call of s.calls || []) {
      if (CONTROL.has(call.name)) continue;
      const cands = (byName.get(call.name) || []).filter((c) => c.id !== s.id);
      if (!cands.length) continue;
      let pick = null;
      pick = cands.find((c) => c.file === s.file && c.parent && parentClass && c.parent.split(".").pop() === parentClass) || null;
      if (!pick) pick = cands.find((c) => c.file === s.file) || null;
      if (!pick) pick = cands.find((c) => imported.has(c.file)) || null;
      if (!pick) {
        const inSameDir = cands.filter((c) => path.posix.dirname(c.file) === path.posix.dirname(s.file));
        if (inSameDir.length === 1) pick = inSameDir[0];
      }
      if (!pick && cands.length === 1) pick = cands[0];
      if (!pick) pick = cands.find((c) => c.exported) || null;
      if (pick) call.to = pick.id;
    }
  }
}

async function buildIndex(root, scanned) {
  const files = {};
  for (const f of scanned) files[f.rel] = { lang: f.lang, size: f.size, mtimeMs: f.mtimeMs, lines: 0, rawImports: [], resolvedImports: [], symbols: [] };
  const allDefsByFile = {};
  const parsedText = {};
  for (const f of scanned) {
    const p = await parseFile(f.rel, f.abs, f.lang, files);
    if (!p) continue;
    parsedText[f.rel] = p;
    files[f.rel].lines = p.lines.length;
    files[f.rel].rawImports = p.imports.raw || [];
    allDefsByFile[f.rel] = p.defs;
  }
  // second pass: resolve imports now that full file map exists
  for (const f of scanned) {
    const p = parsedText[f.rel];
    if (!p) continue;
    files[f.rel].resolvedImports = [...new Set(p.imports.resolved || [])];
  }
  const symbols = {};
  for (const f of scanned) {
    const defs = allDefsByFile[f.rel] || [];
    const fileSymbols = {};
    assignParentsAndIds(defs, f.rel, fileSymbols);
    const text = parsedText[f.rel]?.text || "";
    for (const d of defs) {
      const sym = fileSymbols[d._id];
      if (!sym) continue;
      const container = ["class", "interface", "struct", "enum", "trait", "impl", "namespace", "module", "type"].includes(sym.kind);
      sym.calls = container ? [] : extractCalls(text, sym.start, sym.end, f.lang);
      symbols[sym.id] = sym;
      files[f.rel].symbols.push(sym.id);
    }
  }
  resolveCalls(symbols, files);
  return { version: CACHE_VERSION, root, builtAt: new Date().toISOString(), files, symbols };
}

export async function loadIndex(root, opts = {}) {
  const force = !!opts.force;
  const scanned = await scanSourceFiles(root);
  const fp = fingerprintOf(scanned);
  const cf = cacheFile(root);
  if (!force) {
    try {
      const raw = await fsp.readFile(cf, "utf8");
      const cached = JSON.parse(raw);
      if (cached && cached.version === CACHE_VERSION && cached.root === root && cached.fingerprint === fp)
        return { index: cached, rebuilt: false, cachePath: cf, scanned };
    } catch {}
  }
  const index = await buildIndex(root, scanned);
  index.fingerprint = fp;
  try {
    await fsp.mkdir(path.dirname(cf), { recursive: true, mode: 0o700 });
    const tmp = cf + ".tmp-" + process.pid;
    await fsp.writeFile(tmp, JSON.stringify(index));
    await fsp.chmod(tmp, 0o600);
    await fsp.rename(tmp, cf);
  } catch {}
  return { index, rebuilt: true, cachePath: cf, scanned };
}

// ---------- query helpers ----------

export function splitQueryTokens(query) {
  const words = String(query || "").match(/[A-Za-z_$][\w$]*/g) || [];
  const out = new Set();
  for (const w of words) {
    const lw = w.toLowerCase();
    if (lw.length >= 2 && !STOP_WORDS.has(lw)) out.add(lw);
    for (const part of splitIdentifiers(w)) {
      const lp = part.toLowerCase();
      if (lp.length >= 2 && !STOP_WORDS.has(lp)) out.add(lp);
    }
  }
  return [...out];
}

function scoreSymbol(sym, qLower, tokens, fileHint) {
  const name = sym.name.toLowerCase();
  const qual = sym.qualname.toLowerCase();
  const file = sym.file.toLowerCase();
  const stem = path.posix.basename(file).replace(/\.[^.]+$/, "");
  let score = 0;
  if (qLower && (name === qLower || qual === qLower || stem === qLower)) score += 100;
  if (fileHint && file === fileHint) score += 80;
  if (qLower && (name.includes(qLower) || qual.includes(qLower))) score += 40;
  let tokenHits = 0;
  for (const t of tokens) {
    let hit = 0;
    if (name === t) hit = 35;
    else if (name.startsWith(t)) hit = 22;
    else if (name.includes(t)) hit = 14;
    else if (qual.includes(t)) hit = 18;
    else if (stem === t) hit = 16;
    else if (file.includes(t)) hit = 8;
    if (hit) { tokenHits++; score += hit; }
  }
  if (tokens.length && tokenHits === tokens.length) score += 20;
  if (sym.kind === "function" || sym.kind === "method" || sym.kind === "class") score += 2;
  if (["if", "for", "while", "return", "catch", "switch"].includes(name)) score -= 50;
  return score;
}

export function findSymbols(index, query, limit = 10) {
  const qLower = String(query || "").trim().toLowerCase();
  const tokens = splitQueryTokens(query);
  // Allow explicit file mention ("src/foo.ts bar"): use longest file path substring hit.
  let fileHint = null;
  for (const rel of Object.keys(index.files)) {
    const lr = rel.toLowerCase();
    if (qLower.includes(lr) || (tokens.length && lr === tokens.join("/"))) { fileHint = rel; break; }
  }
  const scored = [];
  for (const sym of Object.values(index.symbols)) {
    const sc = scoreSymbol(sym, qLower, tokens, fileHint);
    if (sc > 0) scored.push([sc, sym]);
  }
  scored.sort((a, b) => (b[0] - a[0]) || a[1].file.localeCompare(b[1].file) || (a[1].start - b[1].start));
  return scored.slice(0, limit).map(([score, sym]) => ({ score, sym }));
}

export function findMatchingFiles(index, query) {
  const tokens = splitQueryTokens(query);
  const qLower = String(query || "").toLowerCase();
  return Object.keys(index.files).filter((rel) => {
    const lr = rel.toLowerCase();
    return (qLower && (lr.includes(qLower) || path.posix.basename(lr).replace(/\.[^.]+$/, "") === qLower)) ||
      (tokens.length && tokens.every((t) => lr.includes(t)));
  });
}

export async function readSource(root, sym, maxLines = 120) {
  try {
    const text = await fsp.readFile(path.join(root, sym.file), "utf8");
    const lines = text.split("\n");
    const start = Math.max(1, sym.start), end = Math.min(lines.length, sym.end);
    const sliceEnd = Math.min(end, start + maxLines - 1);
    const out = [];
    for (let i = start; i <= sliceEnd; i++) out.push(`${String(i).padStart(5)}| ${lines[i - 1]}`);
    if (sliceEnd < end) out.push(`... (${end - sliceEnd} more lines; file ${sym.file}:${start}-${end})`);
    return out.join("\n");
  } catch (err) {
    return `(could not read ${sym.file}: ${err.message})`;
  }
}

export function callersOf(index, target) {
  const all = [];
  for (const s of Object.values(index.symbols)) {
    for (const c of s.calls || []) if (c.to === target.id) all.push({ caller: s, line: c.line, name: c.name });
  }
  const seen = new Set();
  return all.filter((x) => {
    const k = x.caller.id + ":" + x.line;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function calleesOf(index, target) {
  const out = [];
  const seen = new Set();
  for (const c of target.calls || []) {
    if (!c.to) continue;
    const k = c.to + ":" + c.name;
    if (seen.has(k)) continue;
    seen.add(k);
    const sym = index.symbols[c.to];
    if (sym) out.push({ sym, line: c.line, name: c.name });
  }
  return out;
}

/** Scan indexed files for word-boundary occurrences of a symbol name. */
export async function findReferences(index, root, sym, max = 40) {
  const re = new RegExp(`\\b${escapeRe(sym.name)}\\b`, "g");
  const out = [];
  const filesWithSym = Object.keys(index.files).sort((a, b) => {
    // Prefer same file first, then imported files, then alphabetical.
    if (a === sym.file) return -1;
    if (b === sym.file) return 1;
    return a.localeCompare(b);
  });
  for (const rel of filesWithSym) {
    if (out.length >= max) break;
    let text;
    try { text = await fsp.readFile(path.join(root, rel), "utf8"); } catch { continue; }
    const lines = text.split("\n");
    const fileSymIds = index.files[rel]?.symbols || [];
    const syms = fileSymIds.map((id) => index.symbols[id]).filter(Boolean);
    for (let i = 0; i < lines.length && out.length < max; i++) {
      const line = lines[i];
      if (!line.includes(sym.name)) continue;
      re.lastIndex = 0;
      if (!re.test(line)) continue;
      // Skip pure definition line itself.
      if (rel === sym.file && i + 1 === sym.start) continue;
      const enclosing = syms
        .filter((s) => s.start <= i + 1 && s.end >= i + 1 && s.id !== sym.id)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
      out.push({ file: rel, line: i + 1, text: line.trim(), inSymbol: enclosing ? `${enclosing.qualname} (${enclosing.file}:${enclosing.start})` : null });
    }
  }
  return out;
}

export function dependentsOfFile(index, rel, depth = 3) {
  const seen = new Set([rel]);
  let frontier = [rel];
  const results = [];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    for (const f of Object.keys(index.files)) {
      if (seen.has(f)) continue;
      if ((index.files[f].resolvedImports || []).some((r) => frontier.includes(r))) {
        seen.add(f);
        next.push(f);
        results.push({ file: f, depth: d, via: frontier.filter((r) => index.files[f].resolvedImports.includes(r))[0] });
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return results;
}

export function callPath(index, fromId, toId, maxDepth = 5) {
  if (fromId === toId) return [fromId];
  const adj = new Map();
  for (const s of Object.values(index.symbols)) {
    for (const c of s.calls || []) {
      if (!c.to) continue;
      if (!adj.has(s.id)) adj.set(s.id, []);
      if (!adj.get(s.id).includes(c.to)) adj.get(s.id).push(c.to);
    }
  }
  let frontier = [[fromId]];
  const visited = new Set([fromId]);
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next = [];
    for (const pathIds of frontier) {
      const last = pathIds[pathIds.length - 1];
      for (const cand of adj.get(last) || []) {
        if (visited.has(cand)) continue;
        const np = [...pathIds, cand];
        if (cand === toId) return np;
        visited.add(cand);
        next.push(np);
      }
    }
    frontier = next.slice(0, 200);
  }
  return null;
}

export function impactOf(index, targetSym, targetFile, depth = 3) {
  const importers = targetFile ? dependentsOfFile(index, targetFile, depth) : [];
  const callers = [];
  if (targetSym) {
    const seenSym = new Set([targetSym.id]);
    let frontier = [targetSym.id];
    for (let d = 1; d <= depth; d++) {
      const next = [];
      for (const id of frontier) {
        const sym = index.symbols[id];
        if (!sym) continue;
        for (const c of callersOf(index, sym)) {
          if (seenSym.has(c.caller.id)) continue;
          seenSym.add(c.caller.id);
          callers.push({ sym: c.caller, depth: d, calls: sym.qualname });
          next.push(c.caller.id);
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }
  }
  return { importers, callers };
}

export function statsOf(index) {
  const langs = {};
  let calls = 0, resolvedCalls = 0;
  for (const f of Object.values(index.files)) langs[f.lang] = (langs[f.lang] || 0) + 1;
  for (const s of Object.values(index.symbols)) for (const c of s.calls || []) { calls++; if (c.to) resolvedCalls++; }
  return {
    root: index.root, builtAt: index.builtAt, files: Object.keys(index.files).length,
    symbols: Object.keys(index.symbols).length, calls, resolved_calls: resolvedCalls,
    languages: langs,
  };
}

export { cacheDir, cacheFile, splitQueryTokens as tokensOf };
