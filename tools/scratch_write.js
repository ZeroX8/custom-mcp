import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

export default {
  name: "scratch_write",
  description:
    "Replace the scratch pad contents (creates the folder/file if needed). scope=local (default) is per-workspace at <workspace>/.scratch/scratch.md; scope=global is ~/.local/share/scratch/scratch.md. Pass content \"\" to clear the pad. Use scratch_append to add notes without overwriting.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
    content: z
      .string()
      .max(200_000)
      .describe('Full new contents of the scratch pad ("" clears it)'),
  }),
  handler: async ({ scope, workspace, content }, ctx) => {
    const abs = await resolveScratch(scope ?? "local", workspace, ctx);
    try {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
      return ok(`Wrote ${abs} (${content.length} chars)`);
    } catch (err) {
      return fail(`Error writing scratch pad ${abs}: ${err.message}`);
    }
  },
};
