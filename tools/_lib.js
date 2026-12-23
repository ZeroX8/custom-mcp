// Shared helpers for the file-based tools in this directory.
// This file is a plain module (not a tool) - the loader ignores files that
// start with an underscore, so it's safe to keep here alongside the tools.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { runMemNative } from "./_memory.js";

export const BASE_DIR = path.resolve(
  process.env.MCP_BASE_DIR || os.homedir()
);
export const DEFAULT_MAX_CHARS = 20_000;
export const MAX_LIST_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 15_000;

/** Small result-shape helpers. */
export const ok = (text) => ({ content: [{ type: "text", text }] });
export const fail = (text) => ({ content: [{ type: "text", text }], isError: true });

/** Resolve a path. Absolute paths used directly; relative against BASE_DIR. */
export function resolveSafePath(input) {
  const trimmed = String(input).trim();
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  return path.resolve(BASE_DIR, trimmed);
}

/** Run a shell command with a timeout. */
export function runCommand(command, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn("/bin/sh", ["-c", command], { cwd: BASE_DIR });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: err.message, code: null, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, timedOut });
    });
  });
}

export function isProbablyBinary(buf) {
  return buf.includes(0);
}

// ---------- HTTP / HTML ----------

async function fetchUrlText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        // Browser-like UA: DuckDuckGo serves a bot-block page (no result__a
        // markup) to bot user agents, which broke web_search parsing.
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      },
    });
    const contentType = res.headers.get("content-type") ?? "";
    const body = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
    return { text: body, contentType };
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(str) {
  const named = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    hellip: "...", mdash: " ", ndash: "-", copy: "(c)", reg: "(r)",
  };
  return str
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) =>
      String.fromCharCode(parseInt(code, 16))
    )
    .replace(/&([a-z]+);/gi, (m, ent) => named[ent.toLowerCase()] ?? m);
}

export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t\r]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export { fetchUrlText };

// ---------- Unified (git-style) diff ----------

const LCS_DP_LIMIT = 400_000; // max DP table cells (~1.6 MB of Int32Array)

/** Classic O(m*n) LCS via dynamic programming. Optimal, memory-bounded. */
function lcsDp(A, B) {
  const m = A.length;
  const n = B.length;
  const W = n + 1;
  const dp = new Int32Array((m + 1) * W);
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i * W + j] =
        A[i] === B[j]
          ? dp[(i + 1) * W + j + 1] + 1
          : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (A[i] === B[j]) {
      ops.push({ type: "equal", text: A[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) {
      ops.push({ type: "remove", text: A[i] });
      i++;
    } else {
      ops.push({ type: "add", text: B[j] });
      j++;
    }
  }
  while (i < m) ops.push({ type: "remove", text: A[i++] });
  while (j < n) ops.push({ type: "add", text: B[j++] });
  return ops;
}

/**
 * Fallback for chunks too large for a full DP table. Repeatedly anchors on a
 * shared line and diffs the gaps between anchors, so mostly-identical large
 * blocks still yield a compact diff instead of remove-all/add-all. Always
 * produces a valid op sequence; degrades to remove-all/add-all only when no
 * shared lines remain in a chunk.
 */
function lcsAnchored(A, B) {
  const m = A.length;
  const n = B.length;
  const ops = [];
  let ai = 0;
  let bi = 0;
  while (ai < m && bi < n) {
    if (A[ai] === B[bi]) {
      ops.push({ type: "equal", text: A[ai] });
      ai++;
      bi++;
      continue;
    }
    const remM = m - ai;
    const remN = n - bi;
    if (remM * remN <= LCS_DP_LIMIT) {
      ops.push(...lcsDp(A.slice(ai), B.slice(bi)));
      break;
    }
    // Map each remaining line of B to its first position.
    const pos = new Map();
    for (let j = bi; j < n; j++)
      if (!pos.has(B[j])) pos.set(B[j], j);
    // Pick the shared line that skips the fewest lines overall.
    let bestI = -1;
    let bestJ = -1;
    let bestCost = Infinity;
    for (let i = ai; i < m; i++) {
      const j = pos.get(A[i]);
      if (j === undefined) continue;
      const cost = i - ai + (j - bi);
      if (cost < bestCost) {
        bestI = i;
        bestJ = j;
        bestCost = cost;
      }
    }
    if (bestI === -1) {
      // No shared lines left: the blocks are entirely different.
      ops.push(...A.slice(ai).map((t) => ({ type: "remove", text: t })));
      ops.push(...B.slice(bi).map((t) => ({ type: "add", text: t })));
      break;
    }
    ops.push(...A.slice(ai, bestI).map((t) => ({ type: "remove", text: t })));
    ops.push(...B.slice(bi, bestJ).map((t) => ({ type: "add", text: t })));
    ops.push({ type: "equal", text: A[bestI] });
    ai = bestI + 1;
    bi = bestJ + 1;
  }
  return ops;
}

function lcsOps(A, B) {
  const m = A.length;
  const n = B.length;
  if (m === 0) return B.map((t) => ({ type: "add", text: t }));
  if (n === 0) return A.map((t) => ({ type: "remove", text: t }));
  if (m * n <= LCS_DP_LIMIT) return lcsDp(A, B);
  return lcsAnchored(A, B);
}

export function buildUnifiedDiff(oldText, newText, oldLabel, newLabel, context = 3) {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  const m = oldLines.length;
  const n = newLines.length;
  let p = 0;
  while (p < m && p < n && oldLines[p] === newLines[p]) p++;
  let s = 0;
  while (s < m - p && s < n - p && oldLines[m - 1 - s] === newLines[n - 1 - s]) s++;

  const ops = [
    ...oldLines.slice(0, p).map((t) => ({ type: "equal", text: t })),
    ...lcsOps(oldLines.slice(p, m - s), newLines.slice(p, n - s)),
    ...newLines.slice(n - s, n).map((t) => ({ type: "equal", text: t })),
  ];

  if (ops.every((o) => o.type === "equal")) return null;

  let oc = 0;
  let nc = 0;
  const oldNum = new Array(ops.length);
  const newNum = new Array(ops.length);
  ops.forEach((o, idx) => {
    oldNum[idx] = oc + 1;
    newNum[idx] = nc + 1;
    if (o.type !== "add") oc++;
    if (o.type !== "remove") nc++;
  });

  const groups = [];
  let start = -1;
  let end = -1;
  ops.forEach((o, idx) => {
    if (o.type === "equal") return;
    if (start === -1) {
      start = idx;
      end = idx;
    } else if (idx <= end + context * 2) {
      end = idx;
    } else {
      groups.push([start, end]);
      start = idx;
      end = idx;
    }
  });
  if (start !== -1) groups.push([start, end]);

  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];
  for (const [gs, ge] of groups) {
    const hunkStart = Math.max(0, gs - context);
    const hunkEnd = Math.min(ops.length - 1, ge + context);
    let oldCount = 0;
    let newCount = 0;
    for (let i = hunkStart; i <= hunkEnd; i++) {
      if (ops[i].type !== "add") oldCount++;
      if (ops[i].type !== "remove") newCount++;
    }
    out.push(`@@ -${oldNum[hunkStart]},${oldCount} +${newNum[hunkStart]},${newCount} @@`);
    for (let i = hunkStart; i <= hunkEnd; i++) {
      const o = ops[i];
      const prefix = o.type === "remove" ? "-" : o.type === "add" ? "+" : " ";
      out.push(`${prefix}${o.text}`);
    }
  }
  return out.join("\n");
}

// ---------- Memory engine (native Node, in-process) ----------

/**
 * Run the native memory engine with a CLI-style argument array (in-process,
 * no Python subprocess). Resolves to { stdout, stderr, code, timedOut,
 * timeoutMs } so the memory_* wrappers keep their existing contract.
 */
export function runMem(args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        stdout: "",
        stderr: `timed out after ${timeoutMs / 1000}s`,
        code: null,
        timedOut: true,
        timeoutMs,
      });
    }, timeoutMs);
    runMemNative(args).then(
      (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ...r, timedOut: false, timeoutMs });
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout: "", stderr: err.message, code: null, timedOut: false, timeoutMs });
      }
    );
  });
}

/** Standard failure result for a memory engine run. */
export function memFail(tool, r) {
  const detail = r.timedOut
    ? `timed out after ${r.timeoutMs / 1000}s`
    : (r.stderr || r.stdout).trim();
  return fail(`${tool} failed: ${detail || `exit code ${r.code}`}`);
}
