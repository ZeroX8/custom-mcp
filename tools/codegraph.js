import { z } from "zod";
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";
import {
  loadIndex, findSymbols, findMatchingFiles, readSource, callersOf, calleesOf,
  findReferences, callPath, impactOf, statsOf, tokensOf,
} from "./_codegraph.js";

const ACTIONS = ["explore", "search", "node", "callers", "callees", "impact", "files", "status", "index", "sync"];

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function symLine(s) {
  const parent = s.qualname && s.qualname !== s.name ? ` q=${s.qualname}` : "";
  return `${s.name} [${s.kind}] ${s.file}:${s.start}${parent}`;
}

async function resolveRoot(p) {
  if (!p) throw new Error("codegraph requires path = current project root (e.g. \"/path/to/repo\")");
  const root = resolveSafePath(p);
  const st = await fsp.stat(root);
  if (!st.isDirectory()) throw new Error(`not a directory: ${root}`);
  return root;
}

function targetSymbol(index, symbol) {
  if (!symbol) return null;
  const hits = findSymbols(index, symbol, 6);
  if (!hits.length) return null;
  // Prefer exact name/qualname match.
  const q = symbol.trim().toLowerCase();
  const exact = hits.find((h) => h.sym.name.toLowerCase() === q || h.sym.qualname.toLowerCase() === q);
  return (exact || hits[0]).sym;
}

async function renderNode(root, index, sym, maxLines) {
  const out = [];
  out.push(`## ${sym.qualname} [${sym.kind}] — ${sym.file}:${sym.start}-${sym.end}`);
  if (sym.parent) out.push(`parent: ${sym.parent}`);
  out.push("```");
  out.push(await readSource(root, sym, maxLines));
  out.push("```");
  const callees = calleesOf(index, sym);
  if (callees.length) {
    out.push(`Callees (${callees.length}):`);
    for (const c of callees.slice(0, 20)) out.push(`- ${c.name} → ${c.sym.file}:${c.sym.start} (${c.sym.qualname})`);
  }
  const callers = callersOf(index, sym);
  if (callers.length) {
    out.push(`Callers (${callers.length}):`);
    for (const c of callers.slice(0, 20)) out.push(`- ${c.caller.qualname} (${c.caller.file}:${c.line})`);
  }
  return out.join("\n");
}

function renderImpact(index, sym, file) {
  const res = impactOf(index, sym, file, 3);
  const out = [];
  out.push(`Impact of ${sym ? sym.qualname + " (" + sym.file + ")" : file}:`);
  out.push(`Dependent files via imports (transitive, ≤3): ${res.importers.length}`);
  for (const imp of res.importers.slice(0, 30))
    out.push(`- [depth ${imp.depth}] ${imp.file} (imports ${imp.via})`);
  if (sym) {
    out.push(`Transitive callers (≤3): ${res.callers.length}`);
    for (const c of res.callers.slice(0, 30))
      out.push(`- [depth ${c.depth}] ${c.sym.qualname} (${c.sym.file}:${c.sym.start}) calls ${c.calls}`);
  }
  return out.join("\n");
}

async function renderExplore(root, index, args) {
  const query = String(args.query || args.symbol || "").trim();
  if (!query) return "explore needs query (symbol, file, natural-language question, or identifier).";
  const maxResults = Math.min(Number(args.maxResults) || 6, 20);
  const maxLines = Math.min(Number(args.maxLines) || 80, 300);
  const maxChars = Math.min(Number(args.maxChars) || 24_000, 100_000);
  const out = [];
  const hits = findSymbols(index, query, maxResults);
  const fileHits = findMatchingFiles(index, query).filter((f) => !hits.some((h) => h.sym.file === f));

  if (!hits.length && !fileHits.length) {
    // Fallback: lexical line hits for query tokens.
    const tokens = tokensOf(query);
    if (!tokens.length) return `No symbols or files matched "${query}".`;
    const re = new RegExp(tokens.map((t) => `\\b${escapeRe(t)}\\b`).join("|"), "i");
    out.push(`No symbol name matched; lexical hits for ${JSON.stringify(tokens)}:`);
    let shown = 0;
    for (const rel of Object.keys(index.files).sort()) {
      if (shown >= 40) break;
      let text;
      try { text = await fsp.readFile(path.join(root, rel), "utf8"); } catch { continue; }
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && shown < 40; i++) {
        if (!re.test(lines[i])) continue;
        const sym = (index.files[rel].symbols || []).map((id) => index.symbols[id]).find((s) => s && s.start <= i + 1 && s.end >= i + 1);
        out.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 180)}${sym ? `  [in ${sym.qualname}]` : ""}`);
        shown++;
      }
    }
    return out.join("\n");
  }

  out.push(`# codegraph: ${query}`);
  if (hits.length) {
    out.push(`Top matches: ${hits.map((h) => h.sym.qualname).join(", ")}`);
  }
  const shownFiles = new Set();
  const blocks = [];
  for (let i = 0; i < hits.length; i++) {
    const sym = hits[i].sym;
    blocks.push(await renderNode(root, index, sym, i === 0 ? Math.max(maxLines, 120) : maxLines));
    shownFiles.add(sym.file);
  }
  // Call path between the top two distinct symbols (either direction).
  if (hits.length >= 2) {
    const a = hits[0].sym, b = hits[1].sym;
    let p = callPath(index, a.id, b.id, 5);
    if (!p) p = callPath(index, b.id, a.id, 5);
    if (p && p.length > 1) {
      const names = p.map((id) => index.symbols[id]?.qualname || id);
      blocks.push(`Call path (${p.length - 1} hop(s)):\n${names.join(" → ")}`);
    }
  }
  // Exact-name usages/references for the top match.
  if (hits.length) {
    const top = hits[0].sym;
    const refs = await findReferences(index, root, top, 25);
    if (refs.length) {
      blocks.push(
        `Usages of ${top.name} (${refs.length}):\n` +
        refs.map((r) => `- ${r.file}:${r.line}: ${r.text.slice(0, 180)}${r.inSymbol ? `  [in ${r.inSymbol}]` : ""}`).join("\n")
      );
    }
    const imp = impactOf(index, top, top.file, 2);
    if (imp.importers.length || imp.callers.length) {
      const files = [...new Set([...imp.importers.map((x) => x.file), ...imp.callers.map((c) => c.sym.file)])].filter((f) => f !== top.file);
      blocks.push(
        `Blast radius of ${top.qualname}: ${files.length} other file(s)` +
        (files.length ? `\n${files.slice(0, 15).join("\n")}` : "")
      );
    }
  }
  for (const rel of fileHits.slice(0, 3)) {
    const syms = (index.files[rel].symbols || []).map((id) => index.symbols[id]).filter(Boolean);
    blocks.push(`File ${rel} (${index.files[rel].lang}, ${index.files[rel].lines} lines): ${syms.map((s) => s.qualname).join(", ") || "(no symbols)"}`);
    try {
      const text = await fsp.readFile(path.join(root, rel), "utf8");
      const lines = text.split("\n").slice(0, Math.min(maxLines, 120));
      blocks.push(lines.map((l, i) => `${String(i + 1).padStart(5)}| ${l}`).join("\n"));
    } catch {}
  }
  let text = out.concat(blocks).join("\n\n");
  if (text.length > maxChars) text = text.slice(0, maxChars) + "\n…[codegraph output truncated]";
  return text;
}

async function statusText(root, index, cachePath, rebuilt) {
  const st = statsOf(index);
  return (
    `codegraph index ${rebuilt ? "built/updated" : "fresh"} for ${root}\n` +
    `files: ${st.files}, symbols: ${st.symbols}, calls: ${st.calls} (resolved: ${st.resolved_calls})\n` +
    `languages: ${Object.entries(st.languages).map(([k, v]) => `${k}=${v}`).join(", ")}\n` +
    `built: ${st.builtAt}\ncache: ${cachePath}`
  );
}

export default {
  name: "codegraph",
  description:
    "Project code knowledge graph — use FIRST for code navigation/exploration instead of grep_files/read_file/find_files. Heuristic local index (JS/TS, Python, Rust, Go, Java, C#, C/C++, GDScript), auto-syncs when files change; cache in ~/.local/share/mcp-memory/codegraph. Always pass path = your current project root. Actions: explore (default; query → matching symbols' line-numbered source grouped by file + callers/callees + usages + call paths + blast radius), search, node, callers, callees, impact, files, status, index, sync. For full details on one symbol use node/symbol or explore with its name; call combinations answer 'how does X work', 'X reaches Y', 'who calls X', 'what breaks if I change X' in one call.",
  inputSchema: z.object({
    action: z.enum(ACTIONS).optional().describe("Action (default: explore)"),
    path: z.string().min(1).max(2000).describe("Project root path (always pass current working directory)"),
    query: z.string().max(2000).optional().describe("Symbol / file / natural-language question for explore/search"),
    symbol: z.string().max(500).optional().describe("Symbol name or qualified name for node/callers/callees/impact"),
    file: z.string().max(2000).optional().describe("File (relative to path) for impact/files"),
    maxResults: z.number().int().min(1).max(50).optional().describe("Max matches for explore/search/node lookup (default 6)"),
    maxLines: z.number().int().min(1).max(500).optional().describe("Max source lines per symbol in explore/node (default 80; top explore match gets ≥120)"),
    maxChars: z.number().int().min(1000).max(100000).optional().describe("Output character cap for explore (default 24000)"),
  }),
  handler: async (args) => {
    try {
      const action = args.action ?? "explore";
      const root = await resolveRoot(args.path);
      const { index, rebuilt, cachePath } = await loadIndex(root, { force: action === "index" });
      if (action === "status" || action === "index" || action === "sync") {
        return ok(await statusText(root, index, cachePath, rebuilt));
      }
      if (action === "files") {
        const filter = (args.file || args.query || "").toLowerCase();
        const rows = Object.entries(index.files)
          .filter(([rel]) => !filter || rel.toLowerCase().includes(filter))
          .sort(([a], [b]) => a.localeCompare(b));
        const lines = [
          `Index: ${root} (${rows.length} of ${Object.keys(index.files).length} files; built ${index.builtAt})`,
          ...rows.slice(0, 300).map(([rel, f]) => `${rel} [${f.lang}, ${f.lines} lines, ${f.symbols.length} symbols]`),
        ];
        if (rows.length > 300) lines.push(`... ${rows.length - 300} more`);
        return ok(lines.join("\n"));
      }
      if (action === "search") {
        if (!args.query) return fail("search requires query");
        const hits = findSymbols(index, args.query, args.maxResults ?? 15);
        const fileHits = findMatchingFiles(index, args.query);
        if (!hits.length && !fileHits.length) return ok(`No symbols/files matched ${JSON.stringify(args.query)} in ${root}`);
        const lines = hits.map(({ score, sym: s }) => `${symLine(s)}  score=${score}`);
        if (fileHits.length) lines.push(`Files: ${fileHits.slice(0, 20).join(", ")}`);
        return ok(lines.join("\n"));
      }
      if (action === "explore") {
        return ok(await renderExplore(root, index, args));
      }
      const sym = targetSymbol(index, args.symbol || args.query || args.file);
      if (action === "node") {
        if (!sym) return fail(`symbol not found: ${JSON.stringify(args.symbol || args.query)} (try action:"search")`);
        return ok(await renderNode(root, index, sym, Math.min(args.maxLines ?? 200, 500)));
      }
      if (action === "callers") {
        if (!sym) return fail(`symbol not found: ${JSON.stringify(args.symbol || args.query)}`);
        const callers = callersOf(index, sym);
        const refs = callers.length < 3 ? await findReferences(index, root, sym, 30) : [];
        const lines = [`Callers of ${sym.qualname} (${sym.file}:${sym.start}) — ${callers.length} resolved call edge(s):`];
        for (const c of callers.slice(0, 50)) lines.push(`- ${c.caller.qualname} (${c.caller.file}:${c.line})`);
        if (refs.length) {
          lines.push(`Usages (${refs.length}):`);
          for (const r of refs) lines.push(`- ${r.file}:${r.line}: ${r.text.slice(0, 180)}${r.inSymbol ? `  [in ${r.inSymbol}]` : ""}`);
        }
        return ok(lines.join("\n"));
      }
      if (action === "callees") {
        if (!sym) return fail(`symbol not found: ${JSON.stringify(args.symbol || args.query)}`);
        const callees = calleesOf(index, sym);
        const resolved = new Set(callees.map((c) => c.sym.id));
        const unresolved = [...new Set((sym.calls || []).filter((c) => !c.to && !resolved.has(c.to)).map((c) => c.name))];
        const lines = [`Callees of ${sym.qualname} (${sym.file}:${sym.start}) — ${callees.length} resolved:`];
        for (const c of callees.slice(0, 60)) lines.push(`- ${c.name} → ${c.sym.file}:${c.sym.start} (${c.sym.qualname})`);
        if (unresolved.length) lines.push(`Unresolved call names (${unresolved.length}, maybe builtins/external): ${unresolved.slice(0, 40).join(", ")}`);
        return ok(lines.join("\n"));
      }
      if (action === "impact") {
        let file = args.file || null;
        if (file && !index.files[file]) {
          // maybe absolute or prefixed path
          const rel = path.relative(root, resolveSafePath(file)).split(path.sep).join("/");
          if (index.files[rel]) file = rel;
        }
        if (!file && sym) file = sym.file;
        if (!sym && !file) return fail("impact requires symbol or file");
        if (!file && /[/.]/.test(args.file || args.query || "")) file = args.file;
        return ok(renderImpact(index, sym, file));
      }
      return fail(`Unknown codegraph action: ${action}`);
    } catch (err) {
      return fail(`codegraph error: ${err.message}`);
    }
  },
};
