import { z } from "zod";
import fs from "node:fs/promises";
import {
  resolveSafePath, isProbablyBinary, ok, fail,
  BASE_DIR, DEFAULT_MAX_CHARS,
} from "./_lib.js";

export default {
  name: "read_file",
  description:
    `Read a text file and return its contents. Optional 1-based startLine/endLine select a line range (useful for large files; header shows the range). Absolute paths may point anywhere; relative paths resolve against ${BASE_DIR}.`,
  inputSchema: z.object({
    path: z.string().describe("File path (relative or absolute)"),
    maxChars: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .optional()
      .describe(`Maximum characters to return (default ${DEFAULT_MAX_CHARS})`),
    startLine: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("1-based first line to return (default 1)"),
    endLine: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("1-based last line to return, inclusive (default end of file)"),
    lastLines: z
      .number()
      .int()
      .min(1)
      .max(100_000)
      .optional()
      .describe("Return only the last N lines (cannot combine with startLine/endLine)"),
  }),
  handler: async ({ path: relPath, maxChars, startLine, endLine, lastLines }) => {
    const limit = maxChars ?? DEFAULT_MAX_CHARS;
    try {
      if (lastLines !== undefined && (startLine !== undefined || endLine !== undefined))
        return fail("lastLines cannot be combined with startLine/endLine.");
      const abs = resolveSafePath(relPath);
      const stat = await fs.stat(abs);
      if (stat.isDirectory())
        return fail(`${abs} is a directory, not a file. Use list_files to view it.`);
      const buf = await fs.readFile(abs);
      if (isProbablyBinary(buf))
        return fail(`File ${abs} appears to be binary (${stat.size} bytes); not returning contents.`);
      const full = buf.toString("utf8");
      if (lastLines !== undefined) {
        const lines = full.split("\n");
        if (lines.length && lines[lines.length - 1] === "") lines.pop();
        const total = lines.length;
        const s = Math.max(1, total - lastLines + 1);
        const text = total === 0 ? "" : lines.slice(s - 1).join("\n");
        const truncated = text.length > limit;
        return ok(
          `--- ${abs} (${stat.size} bytes, last ${total ? total - s + 1 : 0} lines, ${s}-${total} of ${total}) ---\n` +
            (truncated ? `[TRUNCATED to ${limit} chars]\n` : "") +
            text.slice(0, limit)
        );
      }
      if (startLine !== undefined || endLine !== undefined) {
        const lines = full.split("\n");
        const s = startLine ?? 1;
        const e = Math.min(endLine ?? lines.length, lines.length);
        if (s > e)
          return fail(`Invalid line range: startLine ${s} is past endLine ${e} (file has ${lines.length} lines).`);
        if (s > lines.length)
          return fail(`Invalid line range: startLine ${s} is past end of file (${lines.length} lines).`);
        const text = lines.slice(s - 1, e).join("\n");
        const truncated = text.length > limit;
        return ok(
          `--- ${abs} (${stat.size} bytes, lines ${s}-${e} of ${lines.length}) ---\n` +
            (truncated ? `[TRUNCATED to ${limit} chars]\n` : "") +
            text.slice(0, limit)
        );
      }
      const truncated = full.length > limit;
      return ok(
        `--- ${abs} (${stat.size} bytes) ---\n` +
          (truncated ? `[TRUNCATED to ${limit} chars]\n` : "") +
          full.slice(0, limit)
      );
    } catch (err) {
      return fail(`Error reading ${relPath}: ${err.message}`);
    }
  },
};
