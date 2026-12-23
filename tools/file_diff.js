import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, buildUnifiedDiff, isProbablyBinary, ok, fail } from "./_lib.js";

export default {
  name: "file_diff",
  description:
    "Produce a unified diff between two text files (path_a = old, path_b = new). Returns a message if identical. Absolute paths may point anywhere; relative paths resolve against home.",
  inputSchema: z.object({
    path_a: z.string().describe("Old file path"),
    path_b: z.string().describe("New file path"),
    context: z
      .number()
      .int()
      .min(0)
      .max(20)
      .optional()
      .describe("Lines of context around changes (default 3)"),
  }),
  handler: async ({ path_a, path_b, context }) => {
    try {
      const a = resolveSafePath(path_a);
      const b = resolveSafePath(path_b);
      const [bufA, bufB] = await Promise.all([fs.readFile(a), fs.readFile(b)]);
      if (isProbablyBinary(bufA) || isProbablyBinary(bufB))
        return fail("file_diff only supports text files (binary content detected).");
      const diff = buildUnifiedDiff(
        bufA.toString("utf8"),
        bufB.toString("utf8"),
        a,
        b,
        context ?? 3
      );
      if (diff === null) return ok(`Files are identical: ${a} and ${b}`);
      return ok(diff);
    } catch (err) {
      return fail(`Error diffing ${path_a} vs ${path_b}: ${err.message}`);
    }
  },
};
