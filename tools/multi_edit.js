import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, buildUnifiedDiff, ok, fail } from "./_lib.js";

export default {
  name: "multi_edit",
  description:
    "Apply several exact-substring replacements to ONE file atomically: edits run in order and if any fails (not found or ambiguous), nothing is written. Returns a unified diff. Use edit_file for a single change.",
  inputSchema: z.object({
    path: z.string().describe("File path to edit"),
    edits: z
      .array(
        z.object({
          old_string: z
            .string()
            .min(1)
            .describe("Exact text to find. Include surrounding context to disambiguate."),
          new_string: z.string().describe("Replacement text (may be empty to delete)"),
          replace_all: z
            .boolean()
            .optional()
            .describe("Replace every occurrence (default false = must be unique)"),
        })
      )
      .min(1)
      .max(100)
      .describe("Ordered edits; each sees the result of the previous one"),
  }),
  handler: async ({ path: relPath, edits }) => {
    try {
      const abs = resolveSafePath(relPath);
      const original = await fs.readFile(abs, "utf8");
      let current = original;
      for (let i = 0; i < edits.length; i++) {
        const { old_string, new_string, replace_all } = edits[i];
        if (old_string === new_string)
          return fail(`Edit #${i + 1}: old_string and new_string are identical.`);
        const count = current.split(old_string).length - 1;
        if (count === 0)
          return fail(
            `Edit #${i + 1} skipped (nothing written): old_string not found in ${abs}.`
          );
        if (!replace_all && count > 1)
          return fail(
            `Edit #${i + 1} skipped (nothing written): old_string occurs ${count} times in ${abs}; provide more context or set replace_all=true.`
          );
        current = current.split(old_string).join(new_string);
      }
      if (current === original) return ok(`No changes to ${abs} (${edits.length} edit(s) were no-ops).`);
      await fs.writeFile(abs, current, "utf8");
      const diff = buildUnifiedDiff(original, current, abs, abs);
      return ok(`Edited ${abs} (${edits.length} edit(s) applied)\n\n${diff ? "Diff:\n" + diff : "(no visible diff)"}`);
    } catch (err) {
      return fail(`Error editing ${relPath}: ${err.message}`);
    }
  },
};
