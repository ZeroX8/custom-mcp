import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

export default {
  name: "scratch_append",
  description:
    "Append text to the scratch pad, creating the folder/file if needed (adds a newline separator between entries). scope=local (default) is per-workspace at <workspace>/.scratch/scratch.md; scope=global is ~/.local/share/scratch/scratch.md.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
    text: z
      .string()
      .min(1)
      .max(200_000)
      .describe("Text to append (a trailing newline is added if missing)"),
    timestamp: z
      .boolean()
      .optional()
      .describe("Prefix the entry with an ISO timestamp (default false)"),
  }),
  handler: async ({ scope, workspace, text, timestamp }, ctx) => {
    const abs = await resolveScratch(scope ?? "local", workspace, ctx);
    try {
      let cur = "";
      try {
        cur = await fs.readFile(abs, "utf8");
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      let entry = text;
      if (timestamp) entry = `[${new Date().toISOString()}] ${entry}`;
      let next = cur;
      if (next && !next.endsWith("\n")) next += "\n";
      next += entry;
      if (!next.endsWith("\n")) next += "\n";
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, next, "utf8");
      return ok(`Appended to ${abs} (now ${next.length} chars)`);
    } catch (err) {
      return fail(`Error appending to scratch pad ${abs}: ${err.message}`);
    }
  },
};
