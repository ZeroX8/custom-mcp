import { z } from "zod";
import fs from "node:fs/promises";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

export default {
  name: "scratch_replace",
  description:
    "Replace an exact substring inside the scratch pad (fails if not found, or if more than one occurrence when replace_all is false). scope=local (default) is per-workspace; scope=global is ~/.local/share/scratch/scratch.md.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
    old_string: z.string().min(1).describe("Exact text to find in the scratch pad"),
    new_string: z.string().describe("Replacement text (may be empty to delete)"),
    replace_all: z.boolean().optional().describe("Replace all occurrences (default false = must be unique)"),
  }),
  handler: async ({ scope, workspace, old_string, new_string, replace_all }, ctx) => {
    const abs = await resolveScratch(scope ?? "local", workspace, ctx);
    try {
      if (old_string === new_string) return fail("old_string and new_string are identical.");
      const current = await fs.readFile(abs, "utf8");
      const count = current.split(old_string).length - 1;
      if (count === 0) return fail(`old_string not found in ${abs}.`);
      if (!replace_all && count > 1)
        return fail(`old_string occurs ${count} times in ${abs}; provide more context or set replace_all=true.`);
      const updated = current.split(old_string).join(new_string);
      await fs.writeFile(abs, updated, "utf8");
      return ok(`Replaced ${replace_all ? count : 1} occurrence(s) in ${abs} (${updated.length} chars)`);
    } catch (err) {
      if (err.code === "ENOENT") return fail(`Scratch pad does not exist: ${abs}`);
      return fail(`Error replacing in scratch pad ${abs}: ${err.message}`);
    }
  },
};
