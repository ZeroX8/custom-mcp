import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "mkdir",
  description:
    "Create a directory (and missing parents unless recursive=false). Succeeds if the directory already exists; fails if a non-directory is in the way.",
  inputSchema: z.object({
    path: z.string().describe("Directory path (relative or absolute)"),
    recursive: z.boolean().optional().describe("Create parent directories (default true)"),
  }),
  handler: async ({ path: relPath, recursive }) => {
    try {
      const abs = resolveSafePath(relPath);
      await fs.mkdir(abs, { recursive: recursive ?? true });
      return ok(`Directory ready: ${abs}`);
    } catch (err) {
      return fail(`Error creating directory ${relPath}: ${err.message}`);
    }
  },
};
