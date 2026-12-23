import { z } from "zod";
import fs from "node:fs/promises";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

export default {
  name: "scratch_read",
  description:
    "Read the scratch pad (temporary working notes). scope=local (default) is per-workspace at <workspace>/.scratch/scratch.md; scope=global is ~/.local/share/scratch/scratch.md. Returns the resolved path header, or an empty notice if the pad does not exist yet.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
  }),
  handler: async ({ scope, workspace }, ctx) => {
    const abs = await resolveScratch(scope ?? "local", workspace, ctx);
    try {
      const [text, stat] = await Promise.all([fs.readFile(abs, "utf8"), fs.stat(abs)]);
      return ok(`--- ${abs} (${stat.size} bytes) ---\n${text}`);
    } catch (err) {
      if (err.code === "ENOENT")
        return ok(`(empty) ${abs} does not exist yet; use scratch_write or scratch_append to create it.`);
      return fail(`Error reading scratch pad ${abs}: ${err.message}`);
    }
  },
};
