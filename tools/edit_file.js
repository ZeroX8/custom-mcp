import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, buildUnifiedDiff, ok, fail, BASE_DIR } from "./_lib.js";

export default {
  name: "edit_file",
  description:
  `Edit a file by replacing an exact substring. Fails if old_string is not found or (when replace_all=false) occurs more than once. Absolute paths may point anywhere; relative paths resolve against ${BASE_DIR}.`,
  inputSchema: z.object({
    path: z.string().describe("File path to edit"),
                        old_string: z.string().describe(
                          "The exact text to find. Include surrounding context to disambiguate."
                        ),
                        new_string: z.string().describe("The text to replace old_string with"),
                        replace_all: z
                        .boolean()
                        .optional()
                        .describe("Replace every occurrence (default false = must be unique)"),
  }),
  handler: async ({ path: relPath, old_string, new_string, replace_all }) => {
    try {
      const abs = resolveSafePath(relPath);
      const current = await fs.readFile(abs, "utf8");
      if (old_string === "")
        return fail("old_string must not be empty.");
      if (old_string === new_string)
        return fail("No change: old_string and new_string are identical.");
      const count = current.split(old_string).length - 1;
      if (count === 0)
        return fail(
          `old_string not found in ${abs}. Ensure it matches exactly (whitespace included).`
        );
      if (!replace_all && count > 1)
        return fail(
          `old_string occurs ${count} times in ${abs}; provide more context or set replace_all=true.`
        );
      // split/join (not String#replace) so "$" patterns in new_string
      // ($&, $', $`, $$) are treated as literal text.
      const updated = current.split(old_string).join(new_string);
      await fs.writeFile(abs, updated, "utf8");
      const diff = buildUnifiedDiff(current, updated, abs, abs);
      const replaced = count === 1 && !replace_all ? 1 : count;
      return ok(
        `Edited ${abs} (replaced ${replaced} occurrence${replaced > 1 ? "s" : ""})\n\n` +
        (diff ? `Diff:\n${diff}` : "(no visible diff)")
      );
    } catch (err) {
      return fail(`Error editing ${relPath}: ${err.message}`);
    }
  },
};
