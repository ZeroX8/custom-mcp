import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

export default {
  name: "scratch_clear",
  description:
    "Clear the scratch pad by writing an empty file (creates the folder/file if needed). scope=local (default) is per-workspace <workspace>/.scratch/scratch.md; scope=global is ~/.local/share/scratch/scratch.md.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
  }),
  handler: async ({ scope, workspace }, ctx) => {
    const abs = await resolveScratch(scope ?? "local", workspace, ctx);
    try {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, "", "utf8");
      return ok(`Cleared scratch pad ${abs}`);
    } catch (err) {
      return fail(`Error clearing scratch pad ${abs}: ${err.message}`);
    }
  },
};
