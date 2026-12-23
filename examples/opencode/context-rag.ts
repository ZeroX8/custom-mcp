// Prototype conversation-context RAG for OpenCode V2.
// Runs in session.hook("context") before each model dispatch and compresses
// old, large tool results in the outgoing request only (persisted session
// transcript is untouched). Config: ~/.config/opencode/context-rag.json
// (re-read each call, so toggle "enabled"/"apply" without restart).
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Plugin } from "@opencode/plugin"

const CONFIG_PATH = path.join(os.homedir(), ".config", "opencode", "context-rag.json")
const DATA_DIR = process.env.MCP_MEMORY_DIR
  ? path.join(process.env.MCP_MEMORY_DIR, "context-rag")
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "mcp-memory", "context-rag")
const LOG_PATH = path.join(DATA_DIR, "proto.log")

const DEFAULTS = {
  enabled: true,
  apply: false, // dry-run first
  thresholdChars: 30000,
  minResultChars: 1500,
  keepRecentToolResults: 6,
  maxChunksPerResult: 2,
  retrievalChars: 2500,
  maxChunks: 4,
  debugShape: true,
  stripOldReasoning: true,
  keepRecentReasoning: 6,
  minScore: 0.35,
  recencyBoost: 0.75,
  minTokenLen: 4,
  minQueryTokenLen: 5,
}

const STOP_WORDS = new Set([
  "a","an","the","and","or","but","if","then","else","for","of","to","in","on","at","by","with","from","as","is","are","was","were","be","been","being","it","this","that","these","those","i","you","he","she","we","they","me","him","her","us","them","my","your","our","their","do","does","did","done","so","now","just","very","too","also","always","never","can","could","should","would","will","shall","may","might","must","have","has","had","not","no","yes","sure","ok","okay","please","about","into","over","under","again","once","here","there","when","where","why","how","what","which","who","sent","send","make","made","use","used","using","get","got","up","down","out","off","look","looks","looked","looking","see","show","tell","explain","describe","list","help","need","want","know","think","going","like","work","works","working","thing","things","stuff","way","ways","kind","sort","bit","lot","really","actually","basically","maybe","perhaps","probably","currently","recently","still","already","around","through","check","checking","checked","try","trying","tried"
])

function loadConfig(): typeof DEFAULTS {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) }
  } catch {
    return { ...DEFAULTS }
  }
}

function log(obj: any) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
    fs.appendFileSync(LOG_PATH, JSON.stringify({ t: new Date().toISOString(), ...obj }) + "\n")
  } catch {}
}

function partText(part: any): string {
  if (!part) return ""
  if (typeof part === "string") return part
  if (part.type === "text") return String(part.text ?? "")
  if (part.type === "reasoning") return String(part.text ?? "")
  if (part.type === "tool-result") return resultText(part.result)
  if (part.type === "tool-call") return ""
  if (part.type === "media") return "[media]"
  if (part.type === "compaction") return String(part.text ?? "[compaction]")
  if (part.type === "effort") return ""
  return typeof part.value === "string" ? part.value : ""
}

function resultText(result: any): string {
  if (result == null) return ""
  if (typeof result === "string") return result
  if (result.type === "text") return String(result.value ?? "")
  if (result.type === "json") return JSON.stringify(result.value ?? null)
  if (result.type === "error") return String(result.value ?? "")
  if (result.type === "content") {
    const v = result.value
    if (Array.isArray(v)) return v.map((x: any) => x?.type === "text" ? String(x.text ?? "") : ("[" + (x?.type ?? "part") + "]")).join("\n")
    return JSON.stringify(v ?? null)
  }
  return JSON.stringify(result)
}

function msgText(m: any): string {
  if (!Array.isArray(m.content)) return typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")
  return m.content.map(partText).join("")
}

function latestUserText(messages: any[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== "user") continue
    const t = (Array.isArray(m.content) ? m.content : [])
      .filter((p: any) => p?.type === "text")
      .map((p: any) => String(p.text ?? ""))
      .join("\n")
    if (t.trim()) return t
  }
  return ""
}

function tokenize(s: string): string[] {
  return (String(s).toLowerCase().match(/[a-z0-9_$]{2,}/g) || [])
    .flatMap((w) => [w, ...w.split(/[_-]+/).filter((x) => x.length >= 2)])
    .filter((w, i, a) => a.indexOf(w) === i && !STOP_WORDS.has(w))
}

function chunksOf(text: string, size = 1200, overlap = 150): string[] {
  const out: string[] = []
  if (text.length <= size) return [text]
  for (let pos = 0; pos < text.length && out.length < 40; pos += size - overlap) {
    out.push(text.slice(pos, pos + size))
    if (pos + size >= text.length) break
  }
  return out
}

export default Plugin.define({
  id: "context-rag-prototype",
  async setup(ctx) {
    await ctx.session.hook("context", async (event: any) => {
      const cfg = loadConfig()
      if (!cfg.enabled) return
      try {
        // Work on a shallow-cloned copy of messages/parts so the persisted
        // session transcript can never be modified by outgoing tweaks.
        const rawMessages: any[] = Array.isArray(event.messages) ? event.messages : []
        const messages: any[] = rawMessages.map((m: any) => ({
          ...m,
          content: Array.isArray(m.content)
            ? m.content.map((p: any) => (p && typeof p === "object" ? { ...p } : p))
            : m.content,
        }))
        const roles: Record<string, number> = {}
        const partTypes: Record<string, number> = {}
        const partChars: Record<string, number> = {}
        let msgChars = 0
        const toolResults: any[] = []
        for (let mi = 0; mi < messages.length; mi++) {
          const m = messages[mi]
          roles[m.role] = (roles[m.role] || 0) + 1
          const mt = msgText(m)
          msgChars += mt.length
          for (const [pt, pc] of Object.entries((() => {
            const acc: Record<string, number> = {}
            if (!Array.isArray(m.content)) { acc[m.role] = mt.length; return acc }
            for (const p of m.content) {
              const k = p?.type || "unknown"
              acc[k] = (acc[k] || 0) + partText(p).length
            }
            return acc
          })())) partChars[pt] = (partChars[pt] || 0) + (pc as number)
          if (Array.isArray(m.content)) {
            for (let pi = 0; pi < m.content.length; pi++) {
              const p = m.content[pi]
              partTypes[p?.type] = (partTypes[p?.type] || 0) + 1
              if (p?.type === "tool-result") {
                toolResults.push({ mi, pi, msg: m, part: p, text: resultText(p.result) })
              }
            }
          }
        }
        const query = latestUserText(messages)
        const summary = {
          sessionID: event.sessionID,
          agent: event.agent,
          cfg: { apply: cfg.apply, thresholdChars: cfg.thresholdChars, keepRecent: cfg.keepRecentToolResults },
          messages: messages.length,
          roles,
          partTypes,
          partChars,
          msgChars,
          toolResults: toolResults.length,
          toolResultChars: toolResults.reduce((n, r) => n + r.text.length, 0),
          queryLen: query.length,
        }
        if (cfg.debugShape) {
          const sample = messages.slice(-4).map((m: any) => ({
            role: m.role,
            keys: Object.keys(m),
            content: Array.isArray(m.content)
              ? m.content.map((p: any) => ({
                  type: p?.type,
                  keys: p ? Object.keys(p) : [],
                  resultType: p?.type === "tool-result" ? p.result?.type : undefined,
                  resultValueType: p?.type === "tool-result" ? Array.isArray(p.result?.value) ? "array" : typeof p.result?.value : undefined,
                }))
              : typeof m.content,
          }))
          log({ evt: "shape", sample, ...summary })
        } else {
          log({ evt: "stats", ...summary })
        }

        // Compression prototype: only old, large tool-result messages beyond keep-tail.
        const eligible = toolResults
          .slice(0, Math.max(0, toolResults.length - cfg.keepRecentToolResults))
          .filter((r) => r.text.length >= cfg.minResultChars)
        if (!eligible.length || msgChars < cfg.thresholdChars) {
          log({ evt: "skip", reason: !eligible.length ? "no eligible tool results" : "under threshold", ...summary })
          return
        }

        // Lexical chunk retrieval for the latest user query, weighted toward
        // newer eligible tool results (eligible is ordered oldest -> newest).
        // IDF weighting downweights ubiquitous words; minScore gates noise.
        const qTokens = tokenize(query).filter((t) => t.length >= cfg.minTokenLen)
        const qLower = query.trim().toLowerCase()
        // Retrieval needs at least one reasonably specific word (>= minQueryTokenLen
        // chars). Short filler ("nice", "lol", "sure") must not trigger guesses —
        // e.g. "lol" colliding with a lowercase code identifier like `loL`.
        const queryMeaningful = qTokens.some((t) => t.length >= cfg.minQueryTokenLen)
        const chunkDocs: { r: any; chunk: string; toks: string[]; tokset: Set<string>; posFrac: number }[] = []
        const totalEligible = eligible.length
        for (let ei = 0; ei < totalEligible; ei++) {
          const r = eligible[ei]
          const posFrac = totalEligible <= 1 ? 1 : ei / (totalEligible - 1)
          for (const chunk of chunksOf(r.text)) {
            const toks = tokenize(chunk)
            if (toks.length) chunkDocs.push({ r, chunk, toks, tokset: new Set(toks), posFrac })
          }
        }
        const df = new Map<string, number>()
        for (const doc of chunkDocs) for (const t of doc.tokset) df.set(t, (df.get(t) || 0) + 1)
        const totalDocs = Math.max(1, chunkDocs.length)
        const scored: { r: any; chunk: string; toks: Set<string>; score: number }[] = []
        if (queryMeaningful) {
          for (const doc of chunkDocs) {
            const matched = qTokens.filter((t) => doc.tokset.has(t))
            if (!matched.length) continue
            let idfSum = 0
            for (const t of matched) idfSum += Math.log(1 + totalDocs / (1 + (df.get(t) || 0)))
            const raw = idfSum / Math.sqrt(Math.max(30, doc.toks.length))
            const phraseBoost = qLower.length >= 8 && doc.chunk.toLowerCase().includes(qLower) ? 0.5 : 0
            const recency = 1 + cfg.recencyBoost * doc.posFrac
            scored.push({ r: doc.r, chunk: doc.chunk, toks: doc.tokset, score: (raw + phraseBoost) * recency })
          }
        }
        scored.sort((a, b) => b.score - a.score)
        const picked: { r: any; chunk: string; score: number }[] = []
        let budget = cfg.retrievalChars
        const usedResults = new Set<string>()
        const perResultCount = new Map<string, number>()
        const maxPerResult = cfg.maxChunksPerResult ?? 2
        for (const s of scored) {
          if (s.score < cfg.minScore) break
          if (picked.length >= cfg.maxChunks || budget <= 100) break
          const rk = `${s.r.mi}:${s.r.pi}`
          if ((perResultCount.get(rk) || 0) >= maxPerResult) continue
          // Near-duplicate filter: skip chunks whose token overlap (Jaccard)
          // with an already-picked excerpt is too high.
          let dup = false
          for (const p of picked) {
            let inter = 0
            for (const t of s.toks) if (tokenize(p.chunk).includes(t)) inter++
            const union = s.toks.size + new Set(tokenize(p.chunk)).size - inter
            if (union > 0 && inter / union >= 0.55) { dup = true; break }
          }
          if (dup) continue
          const key = `${s.r.mi}:${s.r.pi}:${s.chunk.slice(0, 40)}`
          if (usedResults.has(key)) continue
          usedResults.add(key)
          perResultCount.set(rk, (perResultCount.get(rk) || 0) + 1)
          picked.push(s)
          budget -= Math.min(s.chunk.length, 900)
        }

        // Optional: strip reasoning parts from older assistant messages in the
        // outgoing request (keeps reasoning for the most recent N assistant
        // messages so the active tool-call loop stays intact).
        let reasoningCharsRemoved = 0
        let reasoningPartsRemoved = 0
        if (cfg.stripOldReasoning) {
          const assistantIdxs = messages.map((m, i) => (m.role === "assistant" ? i : -1)).filter((i) => i >= 0)
          const keepFrom = Math.max(0, assistantIdxs.length - cfg.keepRecentReasoning)
          const oldIdxs = new Set(assistantIdxs.slice(0, keepFrom))
          for (let mi = 0; mi < messages.length; mi++) {
            if (!oldIdxs.has(mi)) continue
            const m = messages[mi]
            if (!Array.isArray(m.content)) continue
            const kept = []
            for (const p of m.content) {
              if (p?.type === "reasoning") {
                reasoningCharsRemoved += partText(p).length
                reasoningPartsRemoved++
              } else kept.push(p)
            }
            if (cfg.apply) m.content = kept
          }
        }

        let savedChars = 0
        let compressed = 0
        const replacements: { mi: number; pi: number; snippet: string }[] = []
        for (const r of eligible) {
          const oldLen = r.text.length
          const name = r.part.name || "tool"
          const newLen = 180 + Math.min(400, r.text.length)
          savedChars += Math.max(0, oldLen - newLen)
          compressed++
          // Stub keeps tool-result part structure; excerpts appended centrally below.
          const stub = `[context-rag: older ${name} result omitted to save context — ${oldLen} chars, indexed for retrieval. Use the retrieved excerpts or re-run ${name} if needed.]\n` + r.text.slice(0, 300)
          replacements.push({ mi: r.mi, pi: r.pi, snippet: stub })
          if (cfg.apply) {
            r.part.result = { type: "text", value: stub }
          }
        }
        // Append top retrieved excerpts to the latest user message (outgoing only).
        let retrievalBlock = ""
        if (picked.length) {
          retrievalBlock = `\n\n[context-rag: retrieved ${picked.length} excerpt(s) from earlier tool results]\n` +
            picked.map((p, i) => `--- excerpt ${i + 1} (score ${p.score.toFixed(2)}; ${p.r.part.name || "tool"}) ---\n${p.chunk.slice(0, 900)}`).join("\n") +
            `\n[end context-rag excerpts]`
          if (cfg.apply) {
            for (let i = messages.length - 1; i >= 0; i--) {
              const m = messages[i]
              if (m.role !== "user" || !Array.isArray(m.content)) continue
              const textPart = m.content.find((p: any) => p?.type === "text")
              if (textPart) { textPart.text = String(textPart.text ?? "") + retrievalBlock; break }
              if (m.content.length === 0) { m.content.push({ type: "text", text: retrievalBlock }); break }
            }
          }
        }
        if (cfg.apply) {
          // Hand OpenCode the cloned (modified) messages for this request only.
          event.messages = messages
        }
        log({
          evt: cfg.apply ? "applied" : "planned",
          compressed,
          savedChars,
          reasoningPartsRemoved,
          reasoningCharsRemoved,
          afterEstimatedChars: msgChars - savedChars - reasoningCharsRemoved + retrievalBlock.length,
          retrievalExcerpts: picked.length,
          retrievalChars: retrievalBlock.length,
          queryTokens: qTokens.length,
          minScore: cfg.minScore,
          topCandidateScore: scored.length ? +scored[0].score.toFixed(2) : null,
          picks: picked.map((p) => ({ tool: p.r.part.name, score: +p.score.toFixed(2), chars: p.chunk.length })),
          ...summary,
        })
      } catch (err: any) {
        log({ evt: "error", error: err?.message || String(err) })
      }
    })
  },
})
