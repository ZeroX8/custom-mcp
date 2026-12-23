import { z } from "zod";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail, BASE_DIR } from "./_lib.js";

const MAX_FILES = 20000;
const TIMEOUT_MS = 30_000;

function listFiles(target, hidden) {
  return new Promise((resolve) => {
    const args = ["--files"];
    if (hidden) args.push("--hidden");
    args.push(target);
    const child = spawn("rg", args, { cwd: BASE_DIR });
    let out = "";
    let err = "";
    let buf = "";
    const files = [];
    let truncated = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (files.length >= MAX_FILES) {
          truncated = true;
          child.kill("SIGTERM");
          return;
        }
        files.push(line);
      }
    });
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ error: e.message, files: [], truncated });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (buf && files.length < MAX_FILES) files.push(buf);
      if (code !== 0 && code !== 1 && err.trim())
        resolve({ error: err.trim(), files, truncated });
      else resolve({ files, truncated });
    });
  });
}

function hashFile(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash("sha256");
    const s = createReadStream(file);
    s.on("error", () => resolve(null));
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}

export default {
  name: "find_duplicate_files",
  description:
    "Find duplicate files under a directory by grouping same-size files and comparing SHA-256 hashes. Read-only. Respects .gitignore and skips hidden files unless hidden=true.",
  inputSchema: z.object({
    path: z.string().optional().describe("Directory to scan (default: home base directory)"),
    hidden: z.boolean().optional().describe("Include hidden files/directories (default false)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Max duplicate groups to return (default 50)"),
  }),
  handler: async ({ path: relPath, hidden, limit }) => {
    const target = resolveSafePath(relPath ?? ".");
    const listed = await listFiles(target, hidden);
    if (listed.error) return fail(`find_duplicate_files failed: ${listed.error}`);
    const bySize = new Map();
    for (const f of listed.files) {
      try {
        const st = await fs.stat(f);
        if (!st.isFile() || st.size === 0) continue; // skip empty files by design
        if (!bySize.has(st.size)) bySize.set(st.size, []);
        bySize.get(st.size).push(f);
      } catch {
        // skip unreadable files
      }
    }
    const groups = [];
    for (const [size, files] of bySize) {
      if (files.length < 2) continue;
      const byHash = new Map();
      for (const f of files) {
        const h = await hashFile(f);
        if (!h) continue;
        if (!byHash.has(h)) byHash.set(h, []);
        byHash.get(h).push(f);
      }
      for (const [h, dupes] of byHash) {
        if (dupes.length > 1) groups.push({ size, sha256: h, files: dupes });
      }
    }
    groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
    const total = groups.length;
    const shown = groups.slice(0, limit ?? 50);
    const redundant = shown.reduce((n, g) => n + g.files.length - 1, 0);
    const reclaim = shown.reduce((n, g) => n + g.size * (g.files.length - 1), 0);
    const lines = [
      `Scanned ${listed.files.length} file(s) under ${target}${listed.truncated ? " (file cap reached)" : ""}`,
      `Found ${total} duplicate group(s)` +
        (shown.length ? `; showing ${shown.length} (${redundant} redundant files, ${reclaim} bytes reclaimable)` : ""),
    ];
    shown.forEach((g, i) => {
      lines.push(`[${i + 1}] ${g.size} bytes each, sha256 ${g.sha256.slice(0, 16)}… — ${g.files.length} copies`);
      for (const f of g.files) lines.push(`  ${f}`);
    });
    return ok(lines.join("\n"));
  },
};
