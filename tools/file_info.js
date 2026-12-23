import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, isProbablyBinary, ok, fail } from "./_lib.js";

const COUNT_LIMIT_BYTES = 5 * 1024 * 1024; // count lines/words only up to 5 MB

function fmtTime(d) {
  return Number.isNaN(d.getTime()) ? "(unknown)" : d.toISOString();
}

export default {
  name: "file_info",
  description:
    "Return metadata for a file, directory, or symlink: type, size, permissions, timestamps, and for text files line/word/character counts plus a binary flag. Absolute paths may point anywhere; relative paths resolve against home.",
  inputSchema: z.object({
    path: z.string().describe("Path to inspect (relative or absolute)"),
  }),
  handler: async ({ path: relPath }) => {
    try {
      const abs = resolveSafePath(relPath);
      const lstat = await fs.lstat(abs);
      const isSymlink = lstat.isSymbolicLink();
      const stat = isSymlink ? await fs.stat(abs).catch(() => lstat) : lstat;
      const type = lstat.isDirectory()
        ? "directory"
        : lstat.isSymbolicLink()
          ? "symlink"
          : lstat.isFile()
            ? "file"
            : "other";
      const lines = [
        `--- ${abs} ---`,
        `Type: ${type}`,
        `Size: ${stat.size} bytes`,
        `Mode: ${(lstat.mode & 0o7777).toString(8).padStart(4, "0")}`,
        `Modified: ${fmtTime(stat.mtime)}`,
        `Created: ${fmtTime(stat.birthtime)}`,
      ];
      if (isSymlink) {
        const target = await fs.readlink(abs).catch(() => "(unreadable)");
        lines.push(`Symlink target: ${target}`);
      }
      if (type === "file") {
        if (stat.size <= COUNT_LIMIT_BYTES) {
          const buf = await fs.readFile(abs);
          if (isProbablyBinary(buf)) {
            lines.push("Binary: yes");
          } else {
            const text = buf.toString("utf8");
            const lineCount = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
            const words = text.trim() ? text.trim().split(/\s+/).length : 0;
            lines.push("Binary: no");
            lines.push(`Lines: ${lineCount}`);
            lines.push(`Words: ${words}`);
            lines.push(`Characters: ${text.length}`);
          }
        } else {
          lines.push(`(text stats skipped: file larger than ${COUNT_LIMIT_BYTES / 1024 / 1024} MB)`);
        }
      }
      return ok(lines.join("\n"));
    } catch (err) {
      if (err.code === "ENOENT") return fail(`Path not found: ${relPath}`);
      return fail(`Error inspecting ${relPath}: ${err.message}`);
    }
  },
};
