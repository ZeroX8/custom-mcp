import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => resolve({ code: null, stdout, stderr: err.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const ZIP_SCRIPT = `
import sys, os, zipfile
archive = sys.argv[1]
paths = sys.argv[2:]
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
    for p in paths:
        p = p.rstrip("/")
        base = os.path.basename(p)
        if os.path.isdir(p):
            for root, dirs, files in os.walk(p):
                for f in files:
                    full = os.path.join(root, f)
                    z.write(full, os.path.join(base, os.path.relpath(full, p)))
        else:
            z.write(p, base)
`;

export default {
  name: "archive_create",
  description:
    "Create a .tar, .tar.gz/.tgz, .tar.bz2, .tar.xz archive with tar, or a .zip archive via Python zipfile. Sources are added by basename (relative to each source's parent). Refuses to overwrite an existing archive unless overwrite=true.",
  inputSchema: z.object({
    archive: z.string().describe("Destination archive path (.tar/.tar.gz/.tgz/.tar.bz2/.tar.xz/.zip)"),
    sources: z.array(z.string().min(1)).min(1).max(50).describe("Files or directories to include"),
    overwrite: z.boolean().optional().describe("Replace an existing archive (default false)"),
  }),
  handler: async ({ archive, sources, overwrite }) => {
    const dest = resolveSafePath(archive);
    try {
      try {
        await fs.lstat(dest);
        if (!overwrite)
          return fail(`Archive ${dest} already exists. Pass overwrite=true to replace it.`);
        await fs.rm(dest, { force: true });
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const lower = dest.toLowerCase();
      let r;
      if (lower.endsWith(".zip")) {
        const absSources = sources.map((s) => resolveSafePath(s));
        for (const s of absSources) await fs.stat(s);
        r = await run("python3", ["-c", ZIP_SCRIPT, dest, ...absSources]);
      } else {
        let flag;
        if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) flag = "-czf";
        else if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) flag = "-cjf";
        else if (lower.endsWith(".tar.xz") || lower.endsWith(".txz")) flag = "-cJf";
        else if (lower.endsWith(".tar")) flag = "-cf";
        else return fail("Unsupported archive extension (use .tar, .tar.gz/.tgz, .tar.bz2, .tar.xz, or .zip).");
        const args = [flag, dest];
        for (const s of sources) {
          const abs = resolveSafePath(s);
          await fs.stat(abs);
          args.push("-C", path.dirname(abs), path.basename(abs));
        }
        r = await run("tar", args);
      }
      if (r.code !== 0)
        return fail(`archive_create failed${r.code !== null ? ` (exit ${r.code})` : ""}: ${(r.stderr || r.stdout).trim().slice(0, 1000)}`);
      const st = await fs.stat(dest);
      return ok(`Created archive ${dest} (${st.size} bytes, ${sources.length} source(s))`);
    } catch (err) {
      return fail(`archive_create error: ${err.message}`);
    }
  },
};
