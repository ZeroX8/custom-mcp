import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "regex_test",
  description:
    "Test a JavaScript regex against text (or a file) and return match positions, text, and capture groups. Flags like \"gi\" are supported (g is added automatically).",
  inputSchema: z.object({
    pattern: z.string().min(1).max(1000).describe("Regular expression pattern"),
    flags: z
      .string()
      .max(10)
      .regex(/^[dgimsuvy]*$/)
      .optional()
      .describe('Regex flags, e.g. "i" or "im" (g is added automatically)'),
    text: z.string().max(2_000_000).optional().describe("Text to test"),
    path: z.string().optional().describe("File path to test (alternative to text)"),
    limit: z.number().int().min(1).max(1000).optional().describe("Max matches to return (default 100)"),
  }),
  handler: async ({ pattern, flags, text, path: relPath, limit }) => {
    if ((text === undefined) === (relPath === undefined))
      return fail("Provide exactly one of text or path.");
    try {
      const input = relPath !== undefined ? await fs.readFile(resolveSafePath(relPath), "utf8") : text;
      const cleanFlags = (flags ?? "").replace(/d|v/g, "") + "g";
      let re;
      try {
        re = new RegExp(pattern, cleanFlags);
      } catch (err) {
        return fail(`Invalid regex: ${err.message}`);
      }
      const matches = [];
      let m;
      while ((m = re.exec(input)) !== null) {
        matches.push({ index: m.index, match: m[0], captures: m.slice(1), groups: m.groups ?? null });
        if (matches.length >= (limit ?? 100)) break;
        if (m[0] === "") re.lastIndex++;
      }
      if (!matches.length) return ok("No matches.");
      const lines = matches.map(
        (x, i) =>
          `[${i + 1}] index ${x.index}: ${JSON.stringify(x.match)}` +
          (x.captures.length ? ` captures=${JSON.stringify(x.captures)}` : "") +
          (x.groups ? ` groups=${JSON.stringify(x.groups)}` : "")
      );
      return ok(`${matches.length} match(es):\n` + lines.join("\n"));
    } catch (err) {
      return fail(`regex_test error: ${err.message}`);
    }
  },
};
