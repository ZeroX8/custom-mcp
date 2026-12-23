import { z } from "zod";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

function runPatch(args) {
  return new Promise((resolve) => {
    const child = spawn("patch", args);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => resolve({ code: null, stdout, stderr: err.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export default {
  name: "patch_apply",
  description:
    "Apply a unified diff (e.g. from file_diff/text_diff) to a file using GNU patch. Fails if any hunk does not apply cleanly; original is left untouched on failure. Returns a summary.",
  inputSchema: z.object({
    path: z.string().describe("Target file to patch"),
    patch: z
      .string()
      .min(1)
      .max(500_000)
      .describe("Unified diff text (must contain @@ hunks)"),
  }),
  handler: async ({ path: relPath, patch }) => {
    const abs = resolveSafePath(relPath);
    if (!patch.includes("@@")) return fail("Patch text does not contain any @@ hunk headers.");
    let tmpDir;
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) return fail(`${abs} is not a regular file.`);
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "patch-apply-"));
      const patchFile = path.join(tmpDir, "change.patch");
      const outFile = path.join(tmpDir, "out");
      await fs.writeFile(patchFile, patch.endsWith("\n") ? patch : patch + "\n", "utf8");
      const r = await runPatch([
        "--batch",
        "--forward",
        "--no-backup-if-mismatch",
        "--silent",
        "-o",
        outFile,
        "-i",
        patchFile,
        abs,
      ]);
      if (r.code !== 0) {
        const detail = (r.stderr || r.stdout).trim().slice(0, 1000);
        return fail(`patch_apply failed${r.code !== null ? ` (exit ${r.code})` : ""}: ${detail || "hunk did not apply"}`);
      }
      const updated = await fs.readFile(outFile, "utf8");
      const before = await fs.readFile(abs, "utf8");
      if (updated === before) return ok(`Patch produced no change to ${abs}.`);
      await fs.writeFile(abs, updated, "utf8");
      return ok(`Patched ${abs} (${before.length} -> ${updated.length} chars)`);
    } catch (err) {
      return fail(`patch_apply error for ${relPath}: ${err.message}`);
    } finally {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },
};
