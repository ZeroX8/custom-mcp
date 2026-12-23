// Native Node memory engine for the MCP memory tools.
// Replaces the Python mem.py CLI: SQLite (node:sqlite, FTS5) + Ollama embeddings.
// Default database lives in the global XDG data dir:
//   $MCP_MEMORY_DIR or ~/.local/share/mcp-memory/{memory.db,backups/}
// Env overrides (also used by tests): MEM_DB, MEM_BACKUP_DIR, MEM_OLLAMA_URL,
// MEM_EMBED_MODEL, MEM_DEDUPE_THRESHOLD.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];
const REVIEW_KINDS = ["project", "note", "preference", "fact"];
const W_BM25 = 0.4, W_COS = 0.6;
const SNIPPET_CHARS = 300;
const LONG_WARN_CHARS = 2000;
const RERANK_CANDIDATES = 10;
const RERANK_CHARS = 2000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function dataHome() {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
}
function memoryDir() {
  return process.env.MCP_MEMORY_DIR || path.join(dataHome(), "mcp-memory");
}
export function defaultDbPath() {
  return process.env.MEM_DB || path.join(memoryDir(), "memory.db");
}
function backupDir() {
  return process.env.MEM_BACKUP_DIR || path.join(memoryDir(), "backups");
}
function ollamaUrl() {
  return process.env.MEM_OLLAMA_URL || "http://127.0.0.1:11434";
}
function embedModel() {
  return process.env.MEM_EMBED_MODEL || "nomic-embed-text";
}
function dedupeThreshold() {
  const v = Number(process.env.MEM_DEDUPE_THRESHOLD);
  return Number.isFinite(v) ? v : 0.95;
}
function rerankPython() {
  if (process.env.MEM_RERANK_PYTHON) return process.env.MEM_RERANK_PYTHON;
  return path.join(memoryDir(), "venv", "bin", "python");
}
function rerankScript() {
  if (process.env.MEM_RERANK_SCRIPT) return process.env.MEM_RERANK_SCRIPT;
  return path.join(REPO_ROOT, "scripts", "rerank.py");
}

// ---------- sqlite ----------

function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY,
      content TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      tags TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
  `);
  db.exec("PRAGMA foreign_keys=ON");
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE name='memories_fts'").get();
  const migrate = row && !String(row.sql || "").includes("porter");
  if (!row || migrate) {
    if (row) db.exec("DROP TABLE memories_fts");
    db.exec(
      "CREATE VIRTUAL TABLE memories_fts USING fts5(content, tags, content=memories, " +
        "content_rowid=id, tokenize='porter unicode61')"
    );
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS mem_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content, tags) VALUES (new.id, new.content, new.tags);
    END;
    CREATE TRIGGER IF NOT EXISTS mem_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, tags)
        VALUES ('delete', old.id, old.content, old.tags);
    END;
    CREATE TRIGGER IF NOT EXISTS mem_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content, tags)
        VALUES ('delete', old.id, old.content, old.tags);
      INSERT INTO memories_fts(rowid, content, tags) VALUES (new.id, new.content, new.tags);
    END;
  `);
  if (migrate) db.exec("INSERT INTO memories_fts(memories_fts) VALUES('rebuild')");
  const cols = db.prepare("PRAGMA table_info(memories)").all().map((r) => r.name);
  if (!cols.includes("embedding")) db.exec("ALTER TABLE memories ADD COLUMN embedding BLOB");
  if (!cols.includes("archived_at")) db.exec("ALTER TABLE memories ADD COLUMN archived_at TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_links (
      id INTEGER PRIMARY KEY,
      source_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      target_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      UNIQUE(source_id, target_id)
    );
    CREATE INDEX IF NOT EXISTS idx_links_source ON memory_links(source_id);
    CREATE INDEX IF NOT EXISTS idx_links_target ON memory_links(target_id);
    CREATE TABLE IF NOT EXISTS memory_revisions (
      id INTEGER PRIMARY KEY,
      memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now')),
      old_content TEXT, new_content TEXT,
      old_tags TEXT, new_tags TEXT,
      old_kind TEXT, new_kind TEXT,
      old_source TEXT, new_source TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_revisions_memory ON memory_revisions(memory_id, id);
    CREATE TABLE IF NOT EXISTS hot_profile_revisions (
      id INTEGER PRIMARY KEY,
      content TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_memories_arch_created ON memories(archived_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_memories_kind_arch ON memories(kind, archived_at);
    CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source);
  `);
  try { db.exec("PRAGMA optimize"); } catch {}
}

function openDb() {
  const dbPath = defaultDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout=15000");
  db.exec("PRAGMA journal_mode=WAL");
  init(db);
  return db;
}

function plain(row) {
  if (!row) return row;
  return { ...row };
}
function all(db, sql, ...args) {
  return db.prepare(sql).all(...args).map(plain);
}
function get(db, sql, ...args) {
  const r = db.prepare(sql).get(...args);
  return r ? plain(r) : undefined;
}
function run(db, sql, ...args) {
  return db.prepare(sql).run(...args);
}

// ---------- helpers ----------

function checkKind(kind) {
  if (!KINDS.includes(kind))
    throw new Error(`invalid kind ${JSON.stringify(kind)}; expected one of ${KINDS.join(", ")}`);
}

function snippet(text) {
  if (len(text) <= SNIPPET_CHARS) return [text, false];
  return [text.slice(0, SNIPPET_CHARS).trimEnd() + "…", true];
}
function len(s) {
  return [...String(s)].length;
}

function tagSet(tags) {
  const out = new Set();
  for (const part of String(tags || "").split(",")) {
    const t = part.trim().toLowerCase();
    if (t) out.add(t);
  }
  return out;
}

function toBlob(vec) {
  const arr = Float32Array.from(vec);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}
function fromBlob(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return new Float32Array(copy.buffer);
}
function cosine(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0.0;
}
function round(n, d = 4) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

// ---------- embeddings / rerank ----------

async function embed(text, timeout = 60) {
  const base = ollamaUrl();
  const attempts = [[base + "/api/embed", "input"], [base + "/api/embeddings", "prompt"]];
  for (let i = 0; i < attempts.length; i++) {
    const [url, key] = attempts[i];
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: embedModel(), [key]: text, options: { num_gpu: 0 } }),
        signal: AbortSignal.timeout(timeout * 1000),
      });
    } catch {
      // Network error / timeout: a second endpoint on the same host would
      // fail the same way. Stop here (recall fail-fast ~1x timeout, not 2x).
      return null;
    }
    if (!res.ok) {
      // Only fall back to the legacy /api/embeddings endpoint when /api/embed
      // is unsupported (404/405); do not retry on 5xx/429/etc.
      if (i === 0 && [404, 405].includes(res.status)) continue;
      return null;
    }
    try {
      const data = await res.json();
      if (Array.isArray(data.embeddings) && data.embeddings.length) return data.embeddings[0];
      if (Array.isArray(data.embedding)) return data.embedding;
    } catch {
      return null;
    }
  }
  return null;
}

async function embedRow(db, id, text) {
  const vec = await embed(text);
  if (vec !== null) run(db, "UPDATE memories SET embedding=? WHERE id=?", toBlob(vec), id);
  return vec !== null;
}

async function bgeRerankScores(query, candidates) {
  const script = rerankScript();
  const py = rerankPython();
  if (!fs.existsSync(script) || !fs.existsSync(py)) return null;
  return await new Promise((resolve) => {
    let child;
    try {
      child = spawn(py, [script]);
    } catch {
      return resolve(null);
    }
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
    }, 180_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", () => {});
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(null);
      try {
        const scores = JSON.parse(stdout).scores || [];
        const out = {};
        candidates.forEach(([mid], idx) => {
          out[mid] = idx < scores.length ? Number(scores[idx]) : 0.0;
        });
        resolve(out);
      } catch {
        resolve(null);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ query, docs: candidates.map(([, snip]) => snip) }));
  });
}

// ---------- operations ----------

function duplicatePayload(row, cos) {
  const [snip, trunc] = snippet(row.content);
  return { duplicate_of: row.id, similarity: round(cos, 4), content: snip, truncated: trunc };
}

function revision(db, memId, action, oldV = {}, newV = {}) {
  run(
    db,
    "INSERT INTO memory_revisions (memory_id, action, old_content, new_content, old_tags, new_tags, old_kind, new_kind, old_source, new_source) VALUES (?,?,?,?,?,?,?,?,?,?)",
    memId, action,
    oldV.content ?? null, newV.content ?? null,
    oldV.tags ?? null, newV.tags ?? null,
    oldV.kind ?? null, newV.kind ?? null,
    oldV.source ?? null, newV.source ?? null
  );
}

async function store(db, content, kind = "note", tags = "", source = "", dedupe = true, normalizeTags = false) {
  checkKind(kind);
  if (normalizeTags) {
    const seen = new Set();
    const parts = [];
    for (const p of String(tags || "").split(",")) {
      const t = p.trim().toLowerCase();
      if (t && !seen.has(t)) {
        seen.add(t);
        parts.push(t);
      }
    }
    tags = parts.join(", ");
  }
  if (dedupe) {
    const row = get(db, "SELECT id, content FROM memories WHERE content=? AND archived_at IS NULL", content);
    if (row) return duplicatePayload(row, 1.0);
  }
  const vec = await embed(content);
  if (dedupe && vec !== null) {
    let bestId = null, bestCos = 0.0;
    for (const r of all(db, "SELECT id, embedding FROM memories WHERE embedding IS NOT NULL AND archived_at IS NULL")) {
      const v = fromBlob(r.embedding);
      if (v.length !== vec.length) continue;
      const cos = cosine(vec, v);
      if (cos > bestCos) {
        bestId = r.id;
        bestCos = cos;
      }
    }
    if (bestId !== null && bestCos >= dedupeThreshold()) {
      const row = get(db, "SELECT id, content FROM memories WHERE id=?", bestId);
      return duplicatePayload(row, bestCos);
    }
  }
  const cur = run(db, "INSERT INTO memories (content, kind, tags, source) VALUES (?,?,?,?)", content, kind, tags ?? "", source ?? "");
  const memId = Number(cur.lastInsertRowid);
  const embedded = vec !== null;
  if (embedded) run(db, "UPDATE memories SET embedding=? WHERE id=?", toBlob(vec), memId);
  const out = { id: memId, embedded };
  if (len(content) > LONG_WARN_CHARS) {
    out.warning = `content is ${len(content)} chars; prefer atomic facts - embedding quality degrades past the model's ~8K token window`;
  }
  return out;
}

async function recall(db, query, limit = 5, kind = null, rerank = false, tag = null,
                      tags = null, tagMode = "and", since = null, until = null, source = null) {
  if (!["and", "or"].includes(tagMode)) throw new Error("tag_mode must be 'and' or 'or'");
  const tokens = query.split(/\s+/).filter(Boolean);
  const ftsQuery = tokens.map((t) => `"${t.replaceAll('"', '""')}"`).join(" OR ");
  const ftsScores = {};
  if (ftsQuery) {
    let sql = `SELECT m.id, bm25(memories_fts) AS bm25 FROM memories_fts f JOIN memories m ON m.id = f.rowid WHERE memories_fts MATCH ? AND m.archived_at IS NULL`;
    const args = [ftsQuery];
    if (kind) { sql += " AND m.kind = ?"; args.push(kind); }
    try {
      for (const r of all(db, sql, ...args)) ftsScores[r.id] = r.bm25;
    } catch {
      // malformed FTS - fall back to vector
    }
  }
  const qvec = await embed(query, 10);
  const vecScores = {};
  if (qvec !== null) {
    for (const r of all(db, "SELECT id, embedding FROM memories WHERE embedding IS NOT NULL AND archived_at IS NULL")) {
      const v = fromBlob(r.embedding);
      if (v.length !== qvec.length) continue;
      vecScores[r.id] = cosine(qvec, v);
    }
  }
  const signals = [];
  if (Object.keys(ftsScores).length) signals.push("bm25");
  if (Object.keys(vecScores).length) signals.push("vector");
  let cand = new Set([...Object.keys(ftsScores).map(Number), ...Object.keys(vecScores).map(Number)]);
  if (kind) {
    const keep = new Set(all(db, "SELECT id FROM memories WHERE kind=?", kind).map((r) => r.id));
    cand = new Set([...cand].filter((i) => keep.has(i)));
  }
  const wantedTags = [...(tags || [])];
  if (tag) wantedTags.push(tag);
  if (wantedTags.length || since || until || source) {
    let fsql = "SELECT id, tags FROM memories WHERE archived_at IS NULL";
    const fargs = [];
    if (since) { fsql += " AND created_at >= ?"; fargs.push(since); }
    if (until) { fsql += " AND created_at <= ?"; fargs.push(until); }
    if (source) { fsql += " AND source LIKE ?"; fargs.push(`%${source}%`); }
    const want = new Set(wantedTags.map((t) => String(t).trim().toLowerCase()).filter(Boolean));
    const keep = new Set();
    for (const r of all(db, fsql, ...fargs)) {
      if (want.size) {
        const have = tagSet(r.tags);
        const matched = tagMode === "and" ? [...want].every((t) => have.has(t)) : [...want].some((t) => have.has(t));
        if (!matched) continue;
      }
      keep.add(r.id);
    }
    cand = new Set([...cand].filter((i) => keep.has(i)));
  }
  if (!cand.size) {
    return {
      results: [], signals, confidence: "low",
      hint: qvec === null
        ? "No vector signal (Ollama unreachable, rows unembedded, or keyword-only policy) — try broader keywords, or run memory_backfill when Ollama is up."
        : "No matches — try broader/fewer keywords, remove tag/kind/date filters, or browse memory_list / memory_tags.",
    };
  }
  let wBm25, wCos;
  if (qvec === null) { wBm25 = 1.0; wCos = 0.0; }
  else if (!Object.keys(ftsScores).length) { wBm25 = 0.0; wCos = 1.0; }
  else { wBm25 = W_BM25; wCos = W_COS; }
  const bm25Vals = {}, cosVals = {};
  for (const i of cand) {
    bm25Vals[i] = -(ftsScores[i] ?? 0.0);
    cosVals[i] = vecScores[i] ?? 0.0;
  }
  const norm = (obj) => {
    const vals = Object.values(obj);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const out = {};
    if (hi - lo < 1e-12) for (const k of Object.keys(obj)) out[k] = 0.5;
    else for (const [k, v] of Object.entries(obj)) out[k] = (v - lo) / (hi - lo);
    return out;
  };
  const bm25n = norm(bm25Vals), cosn = norm(cosVals);
  const finalScore = (i) => wBm25 * bm25n[i] + wCos * cosn[i];
  let ranked = [...cand].sort((a, b) => (finalScore(b) - finalScore(a)) || (Number(a) - Number(b)));
  const scoreMap = {};
  for (const i of cand) scoreMap[i] = finalScore(i);
  if (rerank) {
    const top = ranked.slice(0, RERANK_CANDIDATES);
    const cands = [];
    for (const i of top) {
      const row = get(db, "SELECT content FROM memories WHERE id=?", i);
      cands.push([i, row.content.slice(0, RERANK_CHARS)]);
    }
    const rr = await bgeRerankScores(query, cands);
    if (rr !== null) {
      signals.push("rerank");
      const topFinal = {};
      for (const i of top) topFinal[i] = scoreMap[i];
      const fvals = Object.values(topFinal), lvals = top.map((i) => rr[i]);
      const loF = Math.min(...fvals), hiF = Math.max(...fvals);
      const loL = Math.min(...lvals), hiL = Math.max(...lvals);
      for (const i of top) {
        const f = hiF - loF < 1e-12 ? 0.5 : (topFinal[i] - loF) / (hiF - loF);
        const l = hiL - loL < 1e-12 ? 0.5 : (rr[i] - loL) / (hiL - loL);
        scoreMap[i] = 0.5 * f + 0.5 * l;
      }
      const topSet = new Set(top);
      const rest = ranked.filter((i) => !topSet.has(i));
      ranked = [...top.sort((a, b) => (scoreMap[b] - scoreMap[a]) || (Number(a) - Number(b))), ...rest];
    }
  }
  const out = [];
  for (const i of ranked.slice(0, limit)) {
    const row = get(db, "SELECT id, content, kind, tags, created_at FROM memories WHERE id=?", i);
    const [snip, trunc] = snippet(row.content);
    const ftsHas = ftsScores[i] !== undefined;
    const vecHas = vecScores[i] !== undefined;
    out.push({
      id: row.id, content: snip, kind: row.kind, tags: row.tags, created_at: row.created_at,
      truncated: trunc, score: round(scoreMap[i], 4),
      match: ftsHas && vecHas ? "both" : ftsHas ? "keyword" : "semantic",
    });
  }
  // Confidence envelope + actionable hint (model should read before citing).
  let confidence = "low";
  let hint;
  if (!out.length) {
    hint = qvec === null
      ? "No vector signal (Ollama unreachable, rows unembedded, or keyword-only policy) — try broader keywords, or run memory_backfill when Ollama is up."
      : "No matches — try broader/fewer keywords, remove tag/kind/date filters, or browse memory_list / memory_tags.";
  } else {
    const topId = out[0].id;
    const topRaw = qvec !== null && vecScores[topId] !== undefined ? vecScores[topId] : null;
    const topFts = ftsScores[topId] !== undefined;
    if ((topFts && topRaw !== null && topRaw >= 0.55) || (topRaw !== null && topRaw >= 0.72)) confidence = "high";
    else if (topFts || (topRaw !== null && topRaw >= 0.35)) confidence = "medium";
    else confidence = "low";
    if (confidence !== "high") {
      if (qvec === null) hint = "No vector signal — keyword-only result; consider memory_backfill or verify with memory_get.";
      else if (!topFts && topRaw !== null && topRaw < 0.35) hint = "Top hit is semantic-only and weak — add a distinctive keyword/tag/kind filter, or verify with memory_get before citing.";
      else if (!topFts) hint = "Top hit has no keyword match — try adding a distinctive keyword or verify with memory_get.";
      else hint = "Moderate confidence — verify the exact facts with memory_get before relying on them.";
    }
  }
  const result = { results: out, signals, confidence };
  if (hint) result.hint = hint;
  return result;
}

function getMemory(db, memId) {
  const row = get(db, "SELECT * FROM memories WHERE id=?", memId);
  if (!row) return { error: `memory ${memId} does not exist` };
  delete row.embedding;
  row.links = all(db, "SELECT target_id FROM memory_links WHERE source_id=?", memId).map((r) => r.target_id);
  row.backlinks = all(db, "SELECT source_id FROM memory_links WHERE target_id=?", memId).map((r) => r.source_id);
  return row;
}

function showMemory(db, memId) {
  const row = get(db, "SELECT * FROM memories WHERE id=?", memId);
  if (!row) return { error: `memory ${memId} does not exist` };
  delete row.embedding;
  const resolve = (ids) => ids.map((i) => {
    const r = get(db, "SELECT id, content, kind FROM memories WHERE id=?", i);
    if (!r) return null;
    const [snip, trunc] = snippet(r.content);
    return { id: r.id, kind: r.kind, content: snip, truncated: trunc };
  }).filter(Boolean);
  row.links = resolve(all(db, "SELECT target_id FROM memory_links WHERE source_id=?", memId).map((r) => r.target_id));
  row.backlinks = resolve(all(db, "SELECT source_id FROM memory_links WHERE target_id=?", memId).map((r) => r.source_id));
  return row;
}

async function update(db, memId, content = null, tags = null, kind = null, source = null) {
  const row = get(db, "SELECT content, tags, kind, source FROM memories WHERE id=?", memId);
  if (!row) return { error: `memory ${memId} does not exist` };
  if (kind !== null && kind !== undefined) checkKind(kind);
  const provided = { content, tags, kind, source };
  const changes = {};
  for (const k of Object.keys(provided)) {
    const v = provided[k];
    if (v !== null && v !== undefined && v !== row[k]) changes[k] = v;
  }
  if (!Object.keys(changes).length) return getMemory(db, memId);
  const cols = Object.keys(changes);
  const sets = cols.map((k) => `${k}=?`).join(", ");
  run(db, `UPDATE memories SET ${sets}, updated_at=datetime('now') WHERE id=?`, ...cols.map((k) => changes[k]), memId);
  const oldV = {};
  for (const k of cols) oldV[k] = row[k];
  revision(db, memId, "update", oldV, changes);
  if ("content" in changes) {
    run(db, "UPDATE memories SET embedding=NULL WHERE id=?", memId);
    await embedRow(db, memId, changes.content);
  }
  return getMemory(db, memId);
}

function restore(db, revisionId) {
  const rev = get(db, "SELECT * FROM memory_revisions WHERE id=?", revisionId);
  if (!rev) return { error: `revision ${revisionId} does not exist` };
  if (rev.action !== "update") return { error: `revision ${revisionId} is a '${rev.action}' event, not an update` };
  const fields = {};
  for (const f of ["content", "tags", "kind", "source"]) {
    if (rev[`old_${f}`] !== null || rev[`new_${f}`] !== null) fields[f] = rev[`old_${f}`];
  }
  if (!Object.keys(fields).length) return { error: `revision ${revisionId} has no restorable fields` };
  return restoreApply(db, rev.memory_id, revisionId, fields);
}
async function restoreApply(db, memoryId, revisionId, fields) {
  const out = await update(db, memoryId, fields.content ?? null, fields.tags ?? null, fields.kind ?? null, fields.source ?? null);
  if (out && out.error) return out;
  out.restored_revision = revisionId;
  return out;
}

function history(db, memId, limit = 10) {
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", memId)) return { error: `memory ${memId} does not exist` };
  limit = Math.max(1, Math.min(Number(limit) || 10, 100));
  const rows = all(db, "SELECT * FROM memory_revisions WHERE memory_id=? ORDER BY id DESC LIMIT ?", memId, limit);
  const revisions = rows.map((d) => {
    const changes = {};
    for (const f of ["content", "tags", "kind", "source"]) {
      const oldV = d[`old_${f}`], newV = d[`new_${f}`];
      if (oldV !== null || newV !== null) changes[f] = { old: oldV, new: newV };
    }
    return { id: d.id, memory_id: d.memory_id, action: d.action, changed_at: d.changed_at, changes };
  });
  return { memory_id: memId, revisions };
}

function deleteMemory(db, memId) {
  const cur = run(db, "DELETE FROM memories WHERE id=?", memId);
  if (!cur.changes) return { error: `memory ${memId} does not exist` };
  return { deleted: Number(cur.changes) };
}

function archive(db, memId, un = false) {
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", memId)) return { error: `memory ${memId} does not exist` };
  if (un) run(db, "UPDATE memories SET archived_at=NULL WHERE id=?", memId);
  else run(db, "UPDATE memories SET archived_at=datetime('now') WHERE id=?", memId);
  revision(db, memId, un ? "unarchive" : "archive");
  return getMemory(db, memId);
}

function listMemories(db, kind = null, limit = 20, archived = false, tag = null, offset = 0, source = null, sort = "created") {
  if (!["created", "updated", "created_asc"].includes(sort)) throw new Error("sort must be created, updated, or created_asc");
  let sql = "SELECT * FROM memories WHERE archived_at IS " + (archived ? "NOT NULL" : "NULL");
  const args = [];
  if (kind) { sql += " AND kind=?"; args.push(kind); }
  if (source) { sql += " AND source LIKE ?"; args.push(`%${source}%`); }
  if (sort === "created") sql += " ORDER BY created_at DESC, id DESC";
  else if (sort === "updated") sql += " ORDER BY COALESCE(updated_at, created_at) DESC, id DESC";
  else sql += " ORDER BY created_at ASC, id ASC";
  let rows = all(db, sql, ...args);
  if (tag) {
    const want = String(tag).trim().toLowerCase();
    rows = rows.filter((r) => tagSet(r.tags).has(want));
  }
  const start = Math.max(0, Number(offset) || 0);
  rows = rows.slice(start, start + Math.max(0, Number(limit)));
  return rows.map((r) => {
    delete r.embedding;
    const [snip, trunc] = snippet(r.content);
    r.content = snip;
    r.truncated = trunc;
    return r;
  });
}

function tagsList(db, includeArchived = false) {
  const counts = {};
  for (const r of all(db, "SELECT tags, archived_at FROM memories")) {
    if (!includeArchived && r.archived_at !== null) continue;
    for (const t of tagSet(r.tags)) counts[t] = (counts[t] || 0) + 1;
  }
  const tags = Object.entries(counts)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));
  return { scope: includeArchived ? "all" : "active", distinct_tags: tags.length, tags };
}

function duplicates(db, threshold = 0.9, limit = 50, kind = null) {
  if (!(threshold >= 0 && threshold <= 1)) throw new Error("threshold must be between 0 and 1");
  let sql = "SELECT id, content, kind, embedding FROM memories WHERE archived_at IS NULL AND embedding IS NOT NULL";
  const args = [];
  if (kind) { sql += " AND kind=?"; args.push(kind); }
  const rows = all(db, sql, ...args).map((r) => [r, fromBlob(r.embedding)]);
  const pairs = [];
  for (let i = 0; i < rows.length; i++) {
    const [ri, vi] = rows[i];
    for (let j = i + 1; j < rows.length; j++) {
      const [rj, vj] = rows[j];
      if (vi.length !== vj.length) continue;
      const c = cosine(vi, vj);
      if (c >= threshold) pairs.push([c, ri, rj]);
    }
  }
  pairs.sort((x, y) => (y[0] - x[0]) || (x[1].id - y[1].id) || (x[2].id - y[2].id));
  const total = pairs.length;
  const item = (r) => {
    const [sn, tr] = snippet(r.content);
    return { id: r.id, kind: r.kind, content: sn, truncated: tr };
  };
  return {
    threshold,
    pairs_total: total,
    truncated: total > limit,
    pairs: pairs.slice(0, limit).map(([c, a, b]) => ({ similarity: round(c, 4), a: item(a), b: item(b) })),
  };
}

function orphans(db, limit = 50, kind = null) {
  let sql = `SELECT id, content, kind, tags, created_at FROM memories m WHERE archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.source_id = m.id OR l.target_id = m.id)`;
  const args = [];
  if (kind) { sql += " AND kind=?"; args.push(kind); }
  let rows = all(db, sql + " ORDER BY created_at, id", ...args);
  const total = rows.length;
  rows = rows.slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)));
  return {
    total, count: rows.length,
    memories: rows.map((r) => {
      const [sn, tr] = snippet(r.content);
      return { id: r.id, kind: r.kind, tags: r.tags, created_at: r.created_at, content: sn, truncated: tr };
    }),
  };
}

function graph(db, memId, depth = 1) {
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", memId)) return { error: `memory ${memId} does not exist` };
  depth = Math.max(1, Math.min(Number(depth) || 1, 3));
  const edges = [], seenEdges = new Set(), seenNodes = new Set([memId]);
  let frontier = new Set([memId]);
  for (let d = 0; d < depth; d++) {
    const next = new Set();
    for (const nid of frontier) {
      const rows = all(db, "SELECT source_id, target_id FROM memory_links WHERE source_id=? OR target_id=? ORDER BY source_id, target_id", nid, nid);
      for (const r of rows) {
        const key = `${r.source_id}:${r.target_id}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          edges.push({ source_id: r.source_id, target_id: r.target_id });
        }
        const other = r.source_id === nid ? r.target_id : r.source_id;
        if (!seenNodes.has(other)) {
          seenNodes.add(other);
          next.add(other);
        }
      }
    }
    frontier = next;
    if (!frontier.size) break;
  }
  const ids = [...seenNodes].sort((a, b) => a - b);
  const nodes = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const ph = chunk.map(() => "?").join(",");
    for (const r of all(db, `SELECT id, content, kind, tags, created_at, archived_at FROM memories WHERE id IN (${ph}) ORDER BY id`, ...chunk)) {
      const [sn, tr] = snippet(r.content);
      nodes.push({ id: r.id, kind: r.kind, tags: r.tags, created_at: r.created_at, archived: r.archived_at !== null, content: sn, truncated: tr });
    }
  }
  return { root: memId, depth, nodes, edges };
}

function normalizeTags(db, includeArchived = false) {
  let sql = "SELECT id, tags FROM memories";
  if (!includeArchived) sql += " WHERE archived_at IS NULL";
  const changed = [];
  for (const r of all(db, sql + " ORDER BY id")) {
    const seen = new Set(), uniq = [];
    for (const p of String(r.tags || "").split(",")) {
      const t = p.trim().toLowerCase();
      if (t && !seen.has(t)) { seen.add(t); uniq.push(t); }
    }
    const newTags = uniq.join(", ");
    if (newTags === r.tags) continue;
    run(db, "UPDATE memories SET tags=?, updated_at=datetime('now') WHERE id=?", newTags, r.id);
    revision(db, r.id, "update", { tags: r.tags }, { tags: newTags });
    changed.push({ id: r.id, old_tags: r.tags, new_tags: newTags });
  }
  return { changed: changed.length, memories: changed };
}

function retag(db, oldTag, newTag = "", includeArchived = false) {
  const oldT = String(oldTag).trim().toLowerCase();
  if (!oldT) throw new Error("old tag must not be empty");
  const newT = String(newTag).trim().toLowerCase();
  if (newT === oldT) throw new Error("new tag must differ from old tag (or be empty to remove)");
  let sql = "SELECT id, tags FROM memories";
  if (!includeArchived) sql += " WHERE archived_at IS NULL";
  const changed = [];
  for (const r of all(db, sql + " ORDER BY id")) {
    const parts = String(r.tags || "").split(",").map((p) => p.trim()).filter(Boolean);
    if (!parts.some((p) => p.toLowerCase() === oldT)) continue;
    const kept = parts.filter((p) => p.toLowerCase() !== oldT);
    if (newT && !kept.some((p) => p.toLowerCase() === newT)) kept.push(newT);
    const newTags = kept.join(", ");
    if (newTags === r.tags) continue;
    run(db, "UPDATE memories SET tags=?, updated_at=datetime('now') WHERE id=?", newTags, r.id);
    revision(db, r.id, "update", { tags: r.tags }, { tags: newTags });
    changed.push({ id: r.id, old_tags: r.tags, new_tags: newTags });
  }
  return { old: oldT, new: newT, changed: changed.length, memories: changed };
}

function link(db, srcId, dstId) {
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", srcId)) return { error: `memory ${srcId} does not exist` };
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", dstId)) return { error: `memory ${dstId} does not exist` };
  if (srcId === dstId) return { error: "a memory cannot link to itself" };
  run(db, "INSERT OR IGNORE INTO memory_links (source_id, target_id) VALUES (?,?)", srcId, dstId);
  return { linked: [srcId, dstId] };
}

function unlink(db, srcId, dstId) {
  const cur = run(db, "DELETE FROM memory_links WHERE source_id=? AND target_id=?", srcId, dstId);
  return { unlinked: Number(cur.changes) };
}

function linkMany(db, srcId, targetIds) {
  if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", srcId)) return { error: `memory ${srcId} does not exist` };
  const linked = [], already = [], skipped = [];
  const seen = new Set();
  for (const raw of targetIds) {
    if (raw === "") continue;
    const dst = Number(raw);
    if (dst === srcId) { skipped.push({ id: dst, reason: "self" }); continue; }
    if (seen.has(dst)) continue;
    seen.add(dst);
    if (!get(db, "SELECT 1 AS ok FROM memories WHERE id=?", dst)) { skipped.push({ id: dst, reason: "not found" }); continue; }
    const cur = run(db, "INSERT OR IGNORE INTO memory_links (source_id, target_id) VALUES (?,?)", srcId, dst);
    if (cur.changes) linked.push(dst); else already.push(dst);
  }
  return { source_id: srcId, linked, already_linked: already, skipped };
}

async function similar(db, memId, limit = 10, threshold = 0.0, kind = null) {
  if (!(threshold >= 0 && threshold <= 1)) throw new Error("threshold must be between 0 and 1");
  const row = get(db, "SELECT id, embedding FROM memories WHERE id=?", memId);
  if (!row) return { error: `memory ${memId} does not exist` };
  if (row.embedding === null) return { error: `memory ${memId} has no embedding; run memory_backfill first` };
  const qvec = fromBlob(row.embedding);
  let sql = "SELECT id, content, kind, tags, created_at, embedding FROM memories WHERE archived_at IS NULL AND embedding IS NOT NULL AND id != ?";
  const args = [memId];
  if (kind) { sql += " AND kind=?"; args.push(kind); }
  const scored = [];
  for (const r of all(db, sql, ...args)) {
    const v = fromBlob(r.embedding);
    if (v.length !== qvec.length) continue;
    const c = cosine(qvec, v);
    if (c >= threshold) scored.push([c, r]);
  }
  scored.sort((a, b) => (b[0] - a[0]) || (a[1].id - b[1].id));
  limit = Math.max(1, Math.min(Number(limit) || 10, 100));
  return {
    memory_id: memId, threshold,
    results: scored.slice(0, limit).map(([c, r]) => {
      const [sn, tr] = snippet(r.content);
      return { id: r.id, kind: r.kind, tags: r.tags, similarity: round(c, 4), content: sn, truncated: tr, created_at: r.created_at };
    }),
  };
}

function revisionChanges(d) {
  const changes = {};
  for (const f of ["content", "tags", "kind", "source"]) {
    let oldV = d[`old_${f}`], newV = d[`new_${f}`];
    if (oldV !== null || newV !== null) {
      if (f === "content") {
        if (oldV !== null) oldV = snippet(oldV)[0];
        if (newV !== null) newV = snippet(newV)[0];
      }
      changes[f] = { old: oldV, new: newV };
    }
  }
  return changes;
}

function activity(db, days = 7, limit = 20, action = null) {
  if (action && !["update", "archive", "unarchive"].includes(action))
    throw new Error("action must be update, archive, or unarchive");
  let sql = "SELECT r.*, m.kind AS current_kind, m.content AS current_content FROM memory_revisions r LEFT JOIN memories m ON m.id = r.memory_id WHERE r.changed_at >= datetime('now', ?)";
  const args = [`-${Number(days)} days`];
  if (action) { sql += " AND r.action = ?"; args.push(action); }
  limit = Math.max(1, Math.min(Number(limit) || 20, 100));
  sql += " ORDER BY r.id DESC LIMIT ?";
  args.push(limit);
  const entries = all(db, sql, ...args).map((d) => {
    const entry = { revision_id: d.id, memory_id: d.memory_id, action: d.action, changed_at: d.changed_at, kind: d.current_kind ?? null, changes: revisionChanges(d) };
    if (d.current_content !== null && d.current_content !== undefined) entry.current_content = snippet(d.current_content)[0];
    return entry;
  });
  return { days, action, count: entries.length, entries };
}

function normalizeKinds(kinds) {
  const list = kinds && kinds.length ? kinds.map((k) => String(k).trim()).filter(Boolean) : [...REVIEW_KINDS];
  if (!list.length) throw new Error("kinds must not be empty");
  for (const k of list) checkKind(k);
  return list;
}

function review(db, days = 30, limit = 0, kinds = null) {
  const ks = normalizeKinds(kinds);
  const ph = ks.map(() => "?").join(",");
  let rows = all(
    db,
    `SELECT id, content, kind, tags, created_at, updated_at FROM memories WHERE kind IN (${ph}) AND archived_at IS NULL AND COALESCE(updated_at, created_at) < datetime('now', ?) ORDER BY created_at`,
    ...ks, `-${Number(days)} days`
  );
  const total = rows.length;
  if (limit && limit > 0) rows = rows.slice(0, limit);
  const memories = rows.map((d) => {
    const [sn, tr] = snippet(d.content);
    return { id: d.id, content: sn, kind: d.kind, tags: d.tags, created_at: d.created_at, updated_at: d.updated_at, truncated: tr };
  });
  return { stale_candidates: memories.length, total_candidates: total, truncated: total > memories.length, older_than_days: days, kinds: ks, memories };
}

function cluster(db, threshold = 0.8, minSize = 2, kind = null) {
  let sql = "SELECT id, content, kind, created_at, embedding FROM memories WHERE archived_at IS NULL";
  const args = [];
  if (kind) { sql += " AND kind=?"; args.push(kind); }
  const vecs = {}, meta = {};
  let unembedded = 0;
  for (const r of all(db, sql, ...args)) {
    if (r.embedding === null) { unembedded++; continue; }
    vecs[r.id] = fromBlob(r.embedding);
    meta[r.id] = r;
  }
  let remaining = new Set(Object.keys(vecs).map(Number));
  const groups = [];
  const seeds = Object.keys(vecs).map(Number).sort((a, b) => a - b);
  for (const seed of seeds) {
    if (!remaining.has(seed)) continue;
    const members = [seed];
    const others = [...remaining].filter((x) => x !== seed).sort((a, b) => a - b);
    for (const other of others) {
      if (vecs[other].length !== vecs[seed].length) continue;
      if (cosine(vecs[seed], vecs[other]) >= threshold) members.push(other);
    }
    for (const m of members) remaining.delete(m);
    if (members.length >= minSize) groups.push(members);
  }
  groups.sort((a, b) => (b.length - a.length) || (a[0] - b[0]));
  const out = groups.map((members) => ({
    size: members.length,
    members: members.map((i) => {
      const r = meta[i];
      const [sn, tr] = snippet(r.content);
      return { id: i, kind: r.kind, created_at: r.created_at, content: sn, truncated: tr };
    }),
  }));
  return { clusters: out, unembedded };
}

async function backfill(db, force = false) {
  let sql = "SELECT id, content FROM memories";
  if (!force) sql += " WHERE embedding IS NULL";
  const rows = all(db, sql);
  let done = 0;
  for (const r of rows) if (await embedRow(db, r.id, r.content)) done++;
  return { embedded: done, pending: rows.length - done };
}

function reindex(db, forceEmbed = false) {
  db.exec("INSERT INTO memories_fts(memories_fts) VALUES('rebuild')");
  const rows = all(db, "SELECT id, embedding FROM memories WHERE embedding IS NOT NULL");
  const dims = {};
  for (const r of rows) {
    const n = Math.floor(r.embedding.byteLength / 4);
    dims[n] = (dims[n] || 0) + 1;
  }
  const entries = Object.entries(dims).map(([k, v]) => [Number(k), v]);
  entries.sort((a, b) => b[1] - a[1]);
  const common = entries.length ? entries[0][0] : null;
  const cleared = [];
  if (common !== null) {
    for (const r of rows) if (Math.floor(r.embedding.byteLength / 4) !== common) cleared.push(r.id);
    for (const id of cleared) run(db, "UPDATE memories SET embedding=NULL WHERE id=?", id);
  }
  return { fts_rebuilt: true, cleared_mismatched_vectors: cleared.length, cleared_ids: cleared.slice(0, 20), _needsBackfill: true, _force: forceEmbed };
}

function doctor(db) {
  const issues = [];
  const checks = {};
  try {
    db.prepare("INSERT INTO memories_fts(memories_fts) VALUES('integrity-check')").run();
    checks.fts_integrity_ok = true;
  } catch (e) {
    checks.fts_integrity_ok = false;
    issues.push({ type: "fts_integrity", detail: e.message });
  }
  const total = get(db, "SELECT COUNT(*) AS n FROM memories").n;
  let ftsRows = null;
  try { ftsRows = get(db, "SELECT COUNT(*) AS n FROM memories_fts").n; } catch {}
  checks.memories = total;
  checks.fts_rows = ftsRows;
  if (ftsRows !== null && ftsRows !== total) issues.push({ type: "fts_row_count", memories: total, fts_rows: ftsRows });
  const dupRows = all(db, "SELECT content, GROUP_CONCAT(id) AS ids, COUNT(*) AS n FROM memories WHERE archived_at IS NULL GROUP BY content HAVING COUNT(*) > 1 ORDER BY n DESC");
  checks.exact_duplicate_groups = dupRows.length;
  for (const r of dupRows.slice(0, 20)) {
    const [sn, tr] = snippet(r.content);
    issues.push({ type: "exact_duplicates", ids: String(r.ids).split(",").map(Number), content: sn, truncated: tr });
  }
  const rows = all(db, "SELECT id, embedding FROM memories WHERE embedding IS NOT NULL");
  const dims = {};
  for (const r of rows) {
    const n = Math.floor(r.embedding.byteLength / 4);
    dims[n] = (dims[n] || 0) + 1;
  }
  const dimEntries = Object.entries(dims).map(([k, v]) => [Number(k), v]).sort((a, b) => b[1] - a[1]);
  const common = dimEntries.length ? dimEntries[0][0] : null;
  const missing = all(db, "SELECT id FROM memories WHERE archived_at IS NULL AND embedding IS NULL ORDER BY id").map((r) => r.id);
  const mismatch = rows.filter((r) => common !== null && Math.floor(r.embedding.byteLength / 4) !== common).map((r) => r.id);
  checks.common_dimension = common;
  checks.active_missing_embedding = missing.length;
  checks.dimension_mismatches = mismatch.length;
  if (missing.length) issues.push({ type: "missing_embedding", count: missing.length, ids: missing.slice(0, 20) });
  if (mismatch.length) issues.push({ type: "vector_dimension_mismatch", common_dimension: common, count: mismatch.length, ids: mismatch.slice(0, 20) });
  const invalid = [];
  for (const r of all(db, "SELECT kind, COUNT(*) AS n FROM memories GROUP BY kind")) {
    if (!KINDS.includes(r.kind)) invalid.push({ kind: r.kind, count: r.n });
  }
  checks.invalid_kinds = invalid.reduce((n, x) => n + x.count, 0);
  for (const x of invalid) issues.push({ type: "invalid_kind", ...x });
  const orphans = all(db, "SELECT l.source_id, l.target_id FROM memory_links l LEFT JOIN memories s ON s.id = l.source_id LEFT JOIN memories t ON t.id = l.target_id WHERE s.id IS NULL OR t.id IS NULL");
  checks.orphan_links = orphans.length;
  if (orphans.length) issues.push({ type: "orphan_links", count: orphans.length, links: orphans.slice(0, 20).map((r) => [r.source_id, r.target_id]) });
  const badTags = [];
  for (const r of all(db, "SELECT id, tags FROM memories")) {
    const raw = r.tags || "";
    if (!raw) continue;
    const stripped = raw.split(",").map((p) => p.trim());
    const nonempty = stripped.filter(Boolean);
    if (stripped.some((p) => p === "") || new Set(nonempty.map((p) => p.toLowerCase())).size !== nonempty.length) badTags.push(r.id);
  }
  checks.tag_anomalies = badTags.length;
  if (badTags.length) issues.push({ type: "tag_anomalies", count: badTags.length, ids: badTags.slice(0, 20) });
  return { ok: issues.length === 0, checks, issues };
}

function stats(db) {
  const total = get(db, "SELECT COUNT(*) AS n FROM memories").n;
  const active = get(db, "SELECT COUNT(*) AS n FROM memories WHERE archived_at IS NULL").n;
  const byKind = {};
  for (const r of all(db, "SELECT kind, COUNT(*) AS n FROM memories WHERE archived_at IS NULL GROUP BY kind ORDER BY COUNT(*) DESC, kind")) byKind[r.kind] = r.n;
  const activeUnembedded = get(db, "SELECT COUNT(*) AS n FROM memories WHERE archived_at IS NULL AND embedding IS NULL").n;
  const activeUnlinked = get(db, "SELECT COUNT(*) AS n FROM memories m WHERE archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.source_id = m.id OR l.target_id = m.id)").n;
  const stale = get(db, "SELECT COUNT(*) AS n FROM memories WHERE kind IN ('project','note','preference','fact') AND archived_at IS NULL AND COALESCE(updated_at, created_at) < datetime('now', '-30 days')").n;
  const links = get(db, "SELECT COUNT(*) AS n FROM memory_links").n;
  const tagSetAll = new Set();
  for (const r of all(db, "SELECT tags FROM memories WHERE archived_at IS NULL")) for (const t of tagSet(r.tags)) tagSetAll.add(t);
  const bdir = backupDir();
  let backups = [];
  try {
    backups = fs.readdirSync(bdir).filter((f) => f.startsWith("memory-") && f.endsWith(".db")).sort();
  } catch {}
  const latest = backups.length ? backups[backups.length - 1] : null;
  let latestAge = null;
  if (latest) latestAge = Math.round((Date.now() - fs.statSync(path.join(bdir, latest)).mtimeMs) / 360_000) / 10;
  return {
    total, active, archived: total - active, by_kind: byKind,
    active_unembedded: activeUnembedded, active_unlinked: activeUnlinked,
    stale_review_candidates_30d: stale, distinct_active_tags: tagSetAll.size, links,
    db_bytes: fs.existsSync(defaultDbPath()) ? fs.statSync(defaultDbPath()).size : 0,
    backups: { dir: bdir, count: backups.length, latest, latest_age_hours: latestAge },
  };
}

function brief(db, days = 7, activityLimit = 5) {
  const hot = hotGet();
  const st = stats(db);
  const act = activity(db, days, activityLimit, null);
  return {
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    hot_profile: { path: hot.path, exists: hot.exists, updated_at: hot.updated_at, chars: hot.chars, content: hot.content },
    stats: {
      total: st.total, active: st.active, archived: st.archived, by_kind: st.by_kind,
      active_unembedded: st.active_unembedded, active_unlinked: st.active_unlinked,
      stale_review_candidates_30d: st.stale_review_candidates_30d,
      distinct_active_tags: st.distinct_active_tags, links: st.links,
    },
    recent_activity: act.entries,
  };
}

function hotProfilePath() {
  return path.join(memoryDir(), "hot_profile.md");
}

function hotMeta(extra = {}) {
  const p = hotProfilePath();
  try {
    const st = fs.statSync(p);
    const content = fs.readFileSync(p, "utf8");
    return { path: p, exists: true, updated_at: new Date(st.mtimeMs).toISOString(), chars: len(content), ...extra };
  } catch {
    return { path: p, exists: false, updated_at: null, chars: 0, ...extra };
  }
}

function hotGet() {
  const p = hotProfilePath();
  try {
    const st = fs.statSync(p);
    const content = fs.readFileSync(p, "utf8");
    return { path: p, exists: true, updated_at: new Date(st.mtimeMs).toISOString(), chars: len(content), content };
  } catch {
    return { path: p, exists: false, updated_at: null, chars: 0, content: "" };
  }
}

function writeHotProfile(db, content) {
  const p = hotProfilePath();
  let prev = null;
  try { prev = fs.readFileSync(p, "utf8"); } catch {}
  let previousRevision = null;
  if (prev !== null && prev !== content) {
    const cur = run(db, "INSERT INTO hot_profile_revisions (content) VALUES (?)", prev);
    previousRevision = Number(cur.lastInsertRowid);
  }
  if (prev !== content) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, content);
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, p);
  }
  return hotMeta({ previous_revision: previousRevision, changed: prev !== content });
}

function hotSet(db, content) {
  return writeHotProfile(db, content);
}

function hotAppend(db, text) {
  const p = hotProfilePath();
  let cur = "";
  try { cur = fs.readFileSync(p, "utf8"); } catch {}
  let next = cur;
  if (next && !next.endsWith("\n")) next += "\n";
  next += text;
  if (!next.endsWith("\n")) next += "\n";
  return writeHotProfile(db, next);
}

function hotHistory(db, limit = 10) {
  limit = Math.max(1, Math.min(Number(limit) || 10, 100));
  const rows = all(db, "SELECT id, content, changed_at FROM hot_profile_revisions ORDER BY id DESC LIMIT ?", limit);
  return {
    revisions: rows.map((r) => ({
      revision_id: r.id, changed_at: r.changed_at, chars: len(r.content), content: r.content,
    })),
  };
}

function hotRestore(db, revisionId) {
  const rev = get(db, "SELECT id, content, changed_at FROM hot_profile_revisions WHERE id=?", revisionId);
  if (!rev) return { error: `hot profile revision ${revisionId} does not exist` };
  const out = writeHotProfile(db, rev.content);
  out.restored_revision = revisionId;
  return out;
}

function formatStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function exportData(db, outPath = null, includeArchived = false, includeRevisions = false) {
  let sql = "SELECT id, content, kind, tags, source, created_at, updated_at, archived_at FROM memories";
  if (!includeArchived) sql += " WHERE archived_at IS NULL";
  sql += " ORDER BY id";
  const mems = all(db, sql);
  const ids = new Set(mems.map((m) => m.id));
  const links = all(db, "SELECT source_id, target_id FROM memory_links ORDER BY source_id, target_id")
    .filter((r) => includeArchived || (ids.has(r.source_id) && ids.has(r.target_id)))
    .map((r) => ({ source_id: r.source_id, target_id: r.target_id }));
  let dest;
  if (outPath) {
    dest = path.resolve(outPath.startsWith("~") ? path.join(os.homedir(), outPath.slice(1)) : outPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
  } else {
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const stamp = formatStamp();
    dest = path.join(dir, `memory-export-${stamp}.json`);
    let n = 2;
    while (fs.existsSync(dest)) dest = path.join(dir, `memory-export-${stamp}-${n++}.json`);
  }
  const data = {
    exported_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    archived_included: !!includeArchived,
    memories: mems, links,
  };
  let revCount = 0;
  if (includeRevisions) {
    const revs = includeArchived ? all(db, "SELECT * FROM memory_revisions ORDER BY id") : all(db, "SELECT * FROM memory_revisions ORDER BY id").filter((r) => ids.has(r.memory_id));
    data.revisions = revs;
    revCount = revs.length;
  }
  const tmp = dest + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, dest);
  return { export: dest, memories: mems.length, links: links.length, archived_included: !!includeArchived, revisions_included: revCount };
}

function importExport(db, filePath, dryRun = true, mode = "new_ids") {
  if (!filePath) throw new Error("path required");
  if (!["new_ids", "skip"].includes(mode)) throw new Error("mode must be new_ids or skip");
  const full = path.resolve(filePath.startsWith("~") ? path.join(os.homedir(), filePath.slice(1)) : filePath);
  const data = JSON.parse(fs.readFileSync(full, "utf8"));
  if (!data || !Array.isArray(data.memories)) throw new Error("invalid export file (missing memories list)");
  const existing = new Set(all(db, "SELECT id FROM memories").map((r) => r.id));
  const mapping = new Map();
  const toInsert = [], skipped = [];
  for (const m of data.memories) {
    if (!m || typeof m.content !== "string" || !m.content.trim()) throw new Error("each memory needs non-empty string content");
    const kind = m.kind || "note";
    checkKind(kind);
    const oldId = m.id ?? null;
    const row = { content: m.content, kind, tags: String(m.tags || ""), source: String(m.source || ""), created_at: m.created_at ?? null, updated_at: m.updated_at ?? null, archived_at: m.archived_at ?? null };
    if (mode === "skip" && existing.has(oldId)) {
      skipped.push(oldId);
      mapping.set(oldId, oldId);
      continue;
    }
    toInsert.push([oldId, row]);
  }
  const linksIn = data.links || [];
  if (dryRun) {
    const importedOld = new Set([...toInsert.map(([id]) => id), ...skipped]);
    if (mode === "skip") for (const id of existing) importedOld.add(id);
    let planned = 0;
    for (const l of linksIn) {
      if (l && importedOld.has(l.source_id) && importedOld.has(l.target_id)) planned++;
    }
    return { dry_run: true, mode, path: full, memories_in_file: data.memories.length, would_insert: toInsert.length, would_skip: skipped.length, would_link: planned, note: "re-run with --apply (apply=true) to import" };
  }
  const created = [];
  for (const [oldId, row] of toInsert) {
    const cols = ["content", "kind", "tags", "source"];
    const vals = [row.content, row.kind, row.tags, row.source];
    for (const f of ["created_at", "updated_at", "archived_at"]) {
      if (row[f] !== null && row[f] !== undefined) { cols.push(f); vals.push(row[f]); }
    }
    let newId;
    if (mode === "skip" && oldId !== null) {
      cols.unshift("id"); vals.unshift(oldId);
      const cur = run(db, `INSERT OR IGNORE INTO memories (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...vals);
      if (!cur.changes) { skipped.push(oldId); mapping.set(oldId, oldId); continue; }
      newId = oldId;
    } else {
      const cur = run(db, `INSERT INTO memories (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...vals);
      newId = Number(cur.lastInsertRowid);
    }
    if (oldId !== null) mapping.set(oldId, newId);
    created.push({ old_id: oldId, new_id: newId });
  }
  let linksAdded = 0;
  for (const l of linksIn) {
    if (!l) continue;
    let s = mapping.get(l.source_id);
    let t = mapping.get(l.target_id);
    if (s === undefined && existing.has(l.source_id)) s = l.source_id;
    if (t === undefined && existing.has(l.target_id)) t = l.target_id;
    if (s !== undefined && t !== undefined && s !== t) {
      const cur = run(db, "INSERT OR IGNORE INTO memory_links (source_id, target_id) VALUES (?,?)", s, t);
      if (cur.changes) linksAdded++;
    }
  }
  return { dry_run: false, mode, path: full, inserted: created.length, skipped: skipped.length, links_added: linksAdded, created, unembedded: created.length, note: "run memory_backfill to embed imported memories" };
}

async function merge(db, ids, content, kind = null, tags = null, source = null) {
  ids = [...new Set(ids)];
  if (ids.length < 2) throw new Error("merge requires at least two distinct memory ids");
  if (kind !== null && kind !== undefined) checkKind(kind);
  const rows = [];
  for (const id of ids) {
    const r = get(db, "SELECT * FROM memories WHERE id=?", id);
    if (!r) return { error: `memory ${id} does not exist` };
    rows.push(r);
  }
  const outKind = kind ?? rows[0].kind;
  let outTags;
  if (tags === null || tags === undefined) {
    const parts = [], seen = new Set();
    for (const r of rows) {
      for (const p of String(r.tags || "").split(",")) {
        const t = p.trim();
        if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); parts.push(t); }
      }
    }
    outTags = parts.join(", ");
  } else outTags = tags;
  const outSource = source ?? rows[0].source ?? "";
  const stored = await store(db, content, outKind, outTags, outSource, false, false);
  if (!stored || stored.id === undefined) return stored || { error: "failed to store merged memory" };
  const linked = linkMany(db, stored.id, ids.map(String));
  const archived = [];
  for (const r of rows) {
    if (r.archived_at === null) { archive(db, r.id, false); archived.push(r.id); }
  }
  return { merged_id: stored.id, embedded: stored.embedded, kind: outKind, tags: outTags, linked: linked.linked, archived };
}

function backupDb(db, keep = 7) {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = formatStamp();
  let dest = path.join(dir, `memory-${stamp}.db`);
  let n = 2;
  while (fs.existsSync(dest)) dest = path.join(dir, `memory-${stamp}-${n++}.db`);
  // VACUUM INTO creates a consistent compacted copy without needing WAL checkpoints.
  db.exec("VACUUM INTO " + sqlString(dest));
  fs.chmodSync(dest, 0o600);
  const old = fs.readdirSync(dir).filter((f) => f.startsWith("memory-") && f.endsWith(".db")).sort().map((f) => path.join(dir, f));
  const excess = old.length - Number(keep);
  for (const f of old.slice(0, Math.max(0, excess))) {
    try { fs.unlinkSync(f); } catch {}
  }
  const remaining = fs.readdirSync(dir).filter((f) => f.startsWith("memory-") && f.endsWith(".db")).sort();
  for (const f of remaining) { try { fs.chmodSync(path.join(dir, f), 0o600); } catch {} }
  return { backup: dest, backups_kept: remaining.length };
}
function sqlString(s) {
  return "'" + String(s).replaceAll("'", "''") + "'";
}

function clipContent(s, n = 1000) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n) + "…[truncated; use memory_get for full]" : s;
}

function sqliteSince(days) {
  const d = Math.max(0, Number(days) || 0);
  if (!d) return null;
  return new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
}

async function analyzePatterns(db, topic, limit = 20, days = 0) {
  limit = Math.max(1, Math.min(Number(limit) || 20, 50));
  days = Math.max(0, Math.trunc(Number(days) || 0));
  const r = await recall(db, topic, limit, null, false, null, null, "and", sqliteSince(days), null, null);
  const memories = r.results.map((x) => {
    const row = get(db, "SELECT content, source, updated_at FROM memories WHERE id=?", x.id);
    return {
      id: x.id, kind: x.kind, tags: x.tags, created_at: x.created_at,
      updated_at: row?.updated_at ?? null, source: row?.source ?? "",
      score: x.score, match: x.match, content: clipContent(row?.content ?? x.content, 1000),
    };
  });
  return {
    topic, days: days || null, matched: memories.length,
    confidence: r.confidence, signals: r.signals, hint: r.hint, memories,
    instruction:
      "Cross-memory pattern analysis: synthesize recurring themes, positions, preferences, and contradictions across these memories. Cite memory ids; flag uncertainty and gaps; do not invent facts outside this bundle.",
  };
}

function summarizeRecent(db, days = 7, limit = 30) {
  days = Math.max(1, Math.trunc(Number(days) || 7));
  limit = Math.max(1, Math.min(Number(limit) || 30, 100));
  const rows = all(
    db,
    "SELECT id, content, kind, tags, created_at, updated_at, source FROM memories " +
      "WHERE archived_at IS NULL AND COALESCE(updated_at, created_at) >= datetime('now', ?) " +
      "ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT ?",
    `-${days} days`, limit
  );
  return {
    days, count: rows.length,
    memories: rows.map((r) => ({ ...r, content: clipContent(r.content, 700) })),
    instruction:
      "Write a compact digest of these recent memories: themes, decisions/preferences, active projects, open questions and next steps. Cite ids; do not invent.",
  };
}

async function findGaps(db, topic, limit = 30, days = 0) {
  limit = Math.max(1, Math.min(Number(limit) || 30, 50));
  days = Math.max(0, Math.trunc(Number(days) || 0));
  const r = await analyzePatterns(db, topic, limit, days);
  const tagCounts = {};
  for (const m of r.memories) {
    for (const t of tagSet(m.tags)) tagCounts[t] = (tagCounts[t] || 0) + 1;
  }
  const topTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([tag, count]) => ({ tag, count }));
  return {
    topic: r.topic, days: r.days, matched: r.matched, confidence: r.confidence,
    signals: r.signals, hint: r.hint, top_tags: topTags, memories: r.memories,
    instruction:
      "Gap analysis: given the topic and these memories, list what is missing — unstated facts, dates/owners, unverified assumptions, contradictions, and open decisions. End with 3–7 concrete follow-up questions for the user. Cite ids; do not invent facts beyond the bundle.",
  };
}

// ---------- dispatch (CLI-compatible argument parsing) ----------

class MissingArg extends Error {}
function arg(a, i) {
  if (i >= a.length) throw new MissingArg();
  return a[i];
}
function intArg(a, i) {
  const s = arg(a, i);
  const n = Number(s);
  if (!Number.isInteger(n)) throw new Error(`invalid literal for int(): ${JSON.stringify(s)}`);
  return n;
}
function floatArg(a, i) {
  const s = arg(a, i);
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`could not convert string to float: ${JSON.stringify(s)}`);
  return n;
}
function popFlag(a, flag) {
  const i = a.indexOf(flag);
  if (i === -1) return null;
  if (i + 1 >= a.length) throw new Error(`${flag} requires a value`);
  const v = a[i + 1];
  a.splice(i, 2);
  return v;
}
function parseUpdateArgs(a) {
  let mid = null;
  const pos = [];
  const vals = { "--content": null, "--tags": null, "--kind": null, "--source": null };
  const seen = new Set();
  let clearTags = false;
  let i = 0;
  while (i < a.length) {
    const t = a[i];
    if (Object.prototype.hasOwnProperty.call(vals, t)) {
      if (i + 1 >= a.length) throw new Error(`${t} requires a value`);
      if (seen.has(t)) throw new Error(`${t} given more than once`);
      seen.add(t);
      vals[t] = a[i + 1];
      i += 2;
      continue;
    }
    if (t === "--clear-tags") {
      if (seen.has(t)) throw new Error("--clear-tags given more than once");
      seen.add(t);
      clearTags = true;
      i++;
      continue;
    }
    if (mid === null) mid = t;
    else pos.push(t);
    i++;
  }
  if (mid === null) return [null, null, null, null, null];
  let content = vals["--content"], tags = vals["--tags"], kind = vals["--kind"], source = vals["--source"];
  if (content === null && pos.length >= 1 && pos[0] !== "") content = pos[0];
  if (tags === null && !clearTags && pos.length >= 2 && pos[1] !== "") tags = pos[1];
  if (clearTags && tags !== null) throw new Error("--clear-tags conflicts with --tags");
  if (clearTags) tags = "";
  return [intArg([mid], 0), content, tags, kind, source];
}

async function dispatch(cmd, argvIn) {
  const a = [...argvIn];
  let db;
  const withDb = async (fn) => {
    db = openDb();
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  };
  if (cmd === "store") {
    const dedupe = !a.includes("--no-dedupe");
    const normalizeTags = a.includes("--normalize-tags");
    const rest = a.filter((x) => x !== "--no-dedupe" && x !== "--normalize-tags");
    return withDb((d) => store(d, arg(rest, 0), rest[1] ?? "note", rest[2] ?? "", rest[3] ?? "", dedupe, normalizeTags));
  }
  if (cmd === "recall") {
    let rerank = false;
    let i = a.indexOf("--rerank");
    while (i !== -1) { rerank = true; a.splice(i, 1); i = a.indexOf("--rerank"); }
    const tag = popFlag(a, "--tag");
    const tagsRaw = popFlag(a, "--tags");
    const tagMode = popFlag(a, "--tag-mode") || "and";
    const since = popFlag(a, "--since");
    const until = popFlag(a, "--until");
    const source = popFlag(a, "--source");
    const tags = tagsRaw ? tagsRaw.split(",").map((s) => s.trim()).filter(Boolean) : null;
    const limit = a.length > 1 ? intArg(a, 1) : 5;
    const kind = a.length > 2 && a[2] !== "" ? a[2] : null;
    return withDb((d) => recall(d, arg(a, 0), limit, kind, rerank, tag, tags, tagMode, since, until, source));
  }
  if (cmd === "get") return withDb((d) => getMemory(d, intArg(a, 0)));
  if (cmd === "link") return withDb((d) => link(d, intArg(a, 0), intArg(a, 1)));
  if (cmd === "link_many") {
    const src = intArg(a, 0);
    const ids = [];
    for (const tok of a.slice(1)) for (const x of tok.replaceAll(" ", ",").split(",")) if (x !== "") ids.push(x);
    return withDb((d) => linkMany(d, src, ids));
  }
  if (cmd === "unlink") return withDb((d) => unlink(d, intArg(a, 0), intArg(a, 1)));
  if (cmd === "show") return withDb((d) => showMemory(d, intArg(a, 0)));
  if (cmd === "similar") {
    const mid = intArg(a, 0);
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 10;
    const threshold = a.length > 2 && a[2] !== "" ? floatArg(a, 2) : 0.0;
    const kind = a.length > 3 && a[3] !== "" ? a[3] : null;
    return withDb((d) => similar(d, mid, limit, threshold, kind));
  }
  if (cmd === "activity") {
    const days = a.length > 0 && a[0] !== "" ? intArg(a, 0) : 7;
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 20;
    const action = a.length > 2 && a[2] !== "" ? a[2] : null;
    return withDb((d) => activity(d, days, limit, action));
  }
  if (cmd === "doctor") return withDb((d) => doctor(d));
  if (cmd === "update") {
    const [mid, content, tags, kind, source] = parseUpdateArgs(a);
    if (mid === null) return { error: "usage: mem.py update <id> [content] [tags] [--content X] [--tags Y] [--kind K] [--source S] [--clear-tags]" };
    return withDb((d) => update(d, mid, content, tags, kind, source));
  }
  if (cmd === "history") {
    const mid = intArg(a, 0);
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 10;
    return withDb((d) => history(d, mid, limit));
  }
  if (cmd === "restore") return withDb((d) => restore(d, intArg(a, 0)));
  if (cmd === "retag") {
    const includeArchived = a.includes("--all");
    const rest = a.filter((x) => x !== "--all");
    if (!rest.length) return { error: "usage: mem.py retag <old> [new] [--all]" };
    return withDb((d) => retag(d, rest[0], rest.length > 1 ? rest[1] : "", includeArchived));
  }
  if (cmd === "stats") return withDb((d) => stats(d));
  if (cmd === "hot_get") return hotGet();
  if (cmd === "hot_set") {
    if (!a.length) throw new MissingArg();
    return withDb((d) => hotSet(d, a[0]));
  }
  if (cmd === "hot_append") {
    if (!a.length) throw new MissingArg();
    return withDb((d) => hotAppend(d, a[0]));
  }
  if (cmd === "hot_history") {
    const limit = a.length > 0 && a[0] !== "" ? intArg(a, 0) : 10;
    return withDb((d) => hotHistory(d, limit));
  }
  if (cmd === "hot_restore") return withDb((d) => hotRestore(d, intArg(a, 0)));
  if (cmd === "brief") {
    const days = a.length > 0 && a[0] !== "" ? intArg(a, 0) : 7;
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 5;
    return withDb((d) => brief(d, days, limit));
  }
  if (cmd === "analyze_patterns") {
    const topic = arg(a, 0);
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 20;
    const days = a.length > 2 && a[2] !== "" ? intArg(a, 2) : 0;
    return withDb((d) => analyzePatterns(d, topic, limit, days));
  }
  if (cmd === "summarize_recent") {
    const days = a.length > 0 && a[0] !== "" ? intArg(a, 0) : 7;
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 30;
    return withDb((d) => summarizeRecent(d, days, limit));
  }
  if (cmd === "find_gaps") {
    const topic = arg(a, 0);
    const limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 30;
    const days = a.length > 2 && a[2] !== "" ? intArg(a, 2) : 0;
    return withDb((d) => findGaps(d, topic, limit, days));
  }
  if (cmd === "delete") return withDb((d) => deleteMemory(d, intArg(a, 0)));
  if (cmd === "list") {
    const archived = a.includes("--archived");
    let rest = a.filter((x) => x !== "--archived");
    const tag = popFlag(rest, "--tag");
    const offset = popFlag(rest, "--offset");
    const source = popFlag(rest, "--source");
    const sort = popFlag(rest, "--sort") || "created";
    const kind = rest.length > 0 && rest[0] !== "" ? rest[0] : null;
    const limit = rest.length > 1 ? intArg(rest, 1) : 20;
    return withDb((d) => listMemories(d, kind, limit, archived, tag, offset ? intArg([offset], 0) : 0, source, sort));
  }
  if (cmd === "tags") return withDb((d) => tagsList(d, a.includes("--all")));
  if (cmd === "duplicates") {
    const threshold = a.length > 0 && a[0] !== "" ? floatArg(a, 0) : 0.9;
    let limit = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 50;
    limit = Math.max(1, Math.min(limit, 200));
    const kind = a.length > 2 && a[2] !== "" ? a[2] : null;
    return withDb((d) => duplicates(d, threshold, limit, kind));
  }
  if (cmd === "orphans") {
    const limit = a.length > 0 && a[0] !== "" ? intArg(a, 0) : 50;
    const kind = a.length > 1 && a[1] !== "" ? a[1] : null;
    return withDb((d) => orphans(d, limit, kind));
  }
  if (cmd === "graph") {
    const depth = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 1;
    return withDb((d) => graph(d, intArg(a, 0), depth));
  }
  if (cmd === "normalize_tags") return withDb((d) => normalizeTags(d, a.includes("--all")));
  if (cmd === "merge") {
    const content = popFlag(a, "--content");
    if (content === null) throw new Error("--content is required");
    const kind = popFlag(a, "--kind");
    const tagsVal = popFlag(a, "--tags");
    const source = popFlag(a, "--source");
    const rawIds = [];
    for (const tok of a) for (const x of tok.replaceAll(" ", ",").split(",")) if (x !== "") rawIds.push(x);
    if (!rawIds.length) throw new Error("at least two memory ids required");
    return withDb((d) => merge(d, rawIds.map((x) => { if (!Number.isInteger(Number(x))) throw new Error(`invalid int ${x}`); return Number(x); }), content, kind, tagsVal, source));
  }
  if (cmd === "import") {
    if (!a.length) throw new Error("usage: mem.py import <path> [--apply] [--mode new_ids|skip]");
    const apply = a.includes("--apply");
    const rest = a.filter((x) => x !== "--apply");
    const mode = popFlag(rest, "--mode") || "new_ids";
    if (!rest.length) throw new MissingArg();
    return withDb((d) => importExport(d, rest[0], !apply, mode));
  }
  if (cmd === "reindex") {
    const force = a.includes("--force-embed");
    const res = await withDb((d) => reindex(d, force));
    let emb = { embedded: 0, pending: 0 };
    if (res._needsBackfill) {
      emb = await withDb((d) => backfill(d, res._force));
    }
    delete res._needsBackfill; delete res._force;
    res.embedding_after = emb;
    return res;
  }
  if (cmd === "export") {
    const includeArchived = a.includes("--archived");
    const includeRevisions = a.includes("--revisions");
    const rest = a.filter((x) => x !== "--archived" && x !== "--revisions");
    const outPath = popFlag(rest, "--out");
    return withDb((d) => exportData(d, outPath, includeArchived, includeRevisions));
  }
  if (cmd === "archive") return withDb((d) => archive(d, intArg(a, 0), false));
  if (cmd === "unarchive") return withDb((d) => archive(d, intArg(a, 0), true));
  if (cmd === "cluster") {
    const threshold = a.length > 0 && a[0] !== "" ? floatArg(a, 0) : 0.8;
    const minSize = a.length > 1 && a[1] !== "" ? intArg(a, 1) : 2;
    const kind = a.length > 2 && a[2] !== "" ? a[2] : null;
    return withDb((d) => cluster(d, threshold, minSize, kind));
  }
  if (cmd === "backfill") {
    const force = a.includes("--force");
    return withDb((d) => backfill(d, force));
  }
  if (cmd === "backup") {
    const keep = a.length ? intArg(a, 0) : 7;
    return withDb((d) => backupDb(d, keep));
  }
  if (cmd === "review") {
    let limit = 0, kinds = null;
    const pos = [];
    for (let i = 0; i < a.length;) {
      const t = a[i];
      if (t === "--limit") {
        if (i + 1 >= a.length) throw new Error("--limit requires a value");
        limit = intArg([a[i + 1]], 0); i += 2; continue;
      }
      if (t === "--kinds") {
        if (i + 1 >= a.length) throw new Error("--kinds requires a value");
        kinds = a[i + 1].split(",").map((s) => s.trim()).filter(Boolean);
        i += 2; continue;
      }
      pos.push(t); i++;
    }
    const days = pos.length && pos[0] !== "" ? intArg(pos, 0) : 30;
    return withDb((d) => review(d, days, limit, kinds));
  }
  return { error: `unknown command ${cmd}` };
}

export async function runMemNative(args) {
  if (!args.length) return { stdout: JSON.stringify({ error: "no command" }, null, 2) + "\n", stderr: "", code: 1 };
  const cmd = args[0];
  try {
    const out = await dispatch(cmd, args.slice(1));
    const isErr = out && typeof out === "object" && !Array.isArray(out) && Object.prototype.hasOwnProperty.call(out, "error");
    return { stdout: JSON.stringify(out, null, 2) + "\n", stderr: "", code: isErr ? 1 : 0 };
  } catch (e) {
    if (e instanceof MissingArg) {
      return { stdout: JSON.stringify({ error: `${cmd}: missing required argument` }, null, 2) + "\n", stderr: "", code: 1 };
    }
    return { stdout: JSON.stringify({ error: `${cmd}: ${e.message}` }, null, 2) + "\n", stderr: "", code: 1 };
  }
}
