import { z } from "zod";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveSafePath, isProbablyBinary, ok, fail, BASE_DIR } from "./_lib.js";

function listMatchingFiles(args) {
  return new Promise((resolve) => {
    const child = spawn("rg", args, { cwd: BASE_DIR });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 1) return resolve({ files: [] });
      if (code !== 0) return resolve({ error: stderr.trim() || `rg exit ${code}` });
      const files = stdout.split("\n").filter(Boolean);
      resolve({ files });
    });
  });
}

export default {
  name: "replace_in_files",
  description:
    "Bulk find/replace across files (literal or regex), using ripgrep to locate matching files. DRY-RUN BY DEFAULT (dry_run=false applies writes); returns per-file replacement counts. Use literal=true for plain text.",
  inputSchema: z.object({
    pattern: z.string().min(1).max(1000).describe("Text or regex to find"),
    replacement: z.string().max(100_000).describe("Replacement text (JS replacement semantics for regex/$$, $1 etc)"),
    path: z.string().optional().describe("Directory or file to search (default: home)"),
    include: z.string().optional().describe('Optional include glob, e.g. "*.ts"'),
    literal: z.boolean().optional().describe("Treat pattern as literal text (default false = regex)"),
    caseSensitive: z.boolean().optional().describe("Case-sensitive match (default true)"),
    dry_run: z.boolean().optional().describe("Report only, write nothing (default true)"),
    maxFiles: z.number().int().min(1).max(1000).optional().describe("Max files to process (default 100)"),
  }),
  handler: async ({ pattern, replacement, path: relPath, include, literal, caseSensitive, dry_run, maxFiles }) => {
    const target = resolveSafePath(relPath ?? ".");
    const limit = maxFiles ?? 100;
    const rgArgs = ["-l", "--color=never"];
    if (literal) rgArgs.push("-F");
    if (caseSensitive === false) rgArgs.push("-i");
    if (include) rgArgs.push("-g", include);
    rgArgs.push("-e", pattern, "--", target);
    const listed = await listMatchingFiles(rgArgs);
    if (listed.error) return fail(`replace_in_files failed: ${listed.error}`);
    if (!listed.files.length) return ok("No matching files.");
    let re = null;
    if (!literal) {
      try {
        re = new RegExp(pattern, caseSensitive === false ? "gi" : "g");
      } catch (err) {
        return fail(`Invalid regex pattern: ${err.message}`);
      }
    }
    const files = listed.files.slice(0, limit);
    const truncated = listed.files.length > limit;
    const changes = [];
    let totalReplacements = 0;
    for (const f of files) {
      try {
        const buf = await fs.readFile(f);
        if (isProbablyBinary(buf)) continue;
        const text = buf.toString("utf8");
        let updated, count;
        if (literal) {
          const parts = text.split(pattern);
          count = parts.length - 1;
          updated = parts.join(replacement);
        } else {
          const matches = text.match(re);
          count = matches ? matches.length : 0;
          updated = text.replace(re, replacement);
        }
        if (count > 0 && updated !== text) {
          changes.push({ file: f, count });
          totalReplacements += count;
          if (!(dry_run ?? true)) await fs.writeFile(f, updated, "utf8");
        }
      } catch (err) {
        changes.push({ file: f, error: err.message });
      }
    }
    const applying = dry_run === false;
    const lines = [
      `replace_in_files ${applying ? "(APPLIED)" : "(dry run — no files written)"}`,
      `Pattern ${JSON.stringify(pattern)} -> ${JSON.stringify(replacement)} in ${target}`,
      `${changes.length} file(s), ${totalReplacements} replacement(s)${truncated ? ` (stopped at maxFiles ${limit})` : ""}`,
    ];
    for (const c of changes) {
      lines.push(c.error ? `  ${c.file}: ERROR ${c.error}` : `  ${c.file}: ${c.count}`);
    }
    if (!applying && changes.length) lines.push("Re-run with dry_run=false to apply.");
    return ok(lines.join("\n"));
  },
};
