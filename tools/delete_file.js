import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail, BASE_DIR } from "./_lib.js";

export default {
  name: "delete_file",
  description:
    `Delete a file or directory. Directories are removed recursively. Absolute paths may point anywhere; relative paths resolve against ${BASE_DIR}.`,
  inputSchema: z.object({
    path: z.string().describe("File or directory path to delete"),
    dry_run: z
      .boolean()
      .optional()
      .describe("Report what would be deleted without deleting (default false)"),
  }),
  handler: async ({ path: relPath, dry_run }) => {
    try {
      const abs = resolveSafePath(relPath);
      if (abs === BASE_DIR)
        return fail(`Refusing to delete the base directory ${BASE_DIR}.`);
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat) return fail(`${abs} does not exist.`);
      const kindNote = stat.isDirectory() ? "directory (recursive)" : `file (${stat.size} bytes)`;
      if (dry_run) return ok(`Would delete ${abs} — ${kindNote}`);
      if (stat.isDirectory()) await fs.rm(abs, { recursive: true });
      else await fs.unlink(abs);
      return ok(`Deleted ${abs}`);
    } catch (err) {
      return fail(`Error deleting ${relPath}: ${err.message}`);
    }
  },
};
