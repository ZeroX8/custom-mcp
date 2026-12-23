import { z } from "zod";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

const EXTRACT_SCRIPT = `
import os, sys, tarfile, zipfile
archive, dest = sys.argv[1], sys.argv[2]
dest = os.path.abspath(dest)
os.makedirs(dest, exist_ok=True)
dest_real = os.path.realpath(dest)

def inside(name):
    if os.path.isabs(name):
        return False
    p = os.path.realpath(os.path.join(dest, name))
    return p == dest_real or p.startswith(dest_real + os.sep)

if tarfile.is_tarfile(archive):
    with tarfile.open(archive) as tf:
        members = tf.getmembers()
        for m in members:
            if not inside(m.name):
                raise SystemExit("unsafe path in archive: " + m.name)
            if not (m.isfile() or m.isdir()):
                raise SystemExit("unsupported special entry in archive: " + m.name)
        tf.extractall(dest, members=members, filter="data")
elif zipfile.is_zipfile(archive):
    with zipfile.ZipFile(archive) as zf:
        for zi in zf.infolist():
            if not inside(zi.filename):
                raise SystemExit("unsafe path in zip: " + zi.filename)
        zf.extractall(dest)
else:
    raise SystemExit("unsupported or unrecognized archive format")
print("ok")
`;

export default {
  name: "archive_extract",
  description:
    "Safely extract a tar (.tar/.tar.gz/.tar.bz2/.tar.xz) or zip archive into a destination directory via Python tarfile/zipfile. Rejects absolute paths, '..' traversal, and tar symlinks/special entries. Requires the destination to be absent, empty, or overwrite=true.",
  inputSchema: z.object({
    archive: z.string().describe("Archive file path"),
    destination: z.string().describe("Directory to extract into"),
    overwrite: z
      .boolean()
      .optional()
      .describe("Allow extracting into a non-empty destination (default false)"),
  }),
  handler: async ({ archive, destination, overwrite }) => {
    const arc = resolveSafePath(archive);
    const dest = resolveSafePath(destination);
    try {
      const st = await fs.stat(arc);
      if (!st.isFile()) return fail(`${arc} is not a file.`);
    } catch (err) {
      return fail(`Archive not found: ${arc} (${err.message})`);
    }
    try {
      try {
        const dstStat = await fs.lstat(dest);
        if (!dstStat.isDirectory())
          return fail(`Destination ${dest} exists and is not a directory.`);
        if (!overwrite) {
          const existing = await fs.readdir(dest);
          if (existing.length > 0)
            return fail(`Destination ${dest} is not empty. Pass overwrite=true to extract anyway.`);
        }
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      const r = await new Promise((resolve) => {
        const child = spawn("python3", ["-c", EXTRACT_SCRIPT, arc, dest]);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("error", (e) => resolve({ code: null, stdout, stderr: e.message }));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
      if (r.code !== 0)
        return fail(`archive_extract failed${r.code !== null ? ` (exit ${r.code})` : ""}: ${(r.stderr || r.stdout).trim().slice(0, 1000)}`);
      return ok(`Extracted ${arc} -> ${dest}`);
    } catch (err) {
      return fail(`archive_extract error: ${err.message}`);
    }
  },
};
