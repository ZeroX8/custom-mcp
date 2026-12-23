import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "touch_file",
  description:
    "Create an empty file if it does not exist, or update its modification/access times if it does. Creates parent directories by default.",
  inputSchema: z.object({
    path: z.string().describe("File path (relative or absolute)"),
    makedirs: z.boolean().optional().describe("Create parent directories (default true)"),
  }),
  handler: async ({ path: relPath, makedirs }) => {
    try {
      const abs = resolveSafePath(relPath);
      let created = false;
      try {
        await fs.stat(abs);
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
        if (makedirs ?? true) await fs.mkdir(path.dirname(abs), { recursive: true });
        const fh = await fs.open(abs, "w");
        await fh.close();
        created = true;
      }
      if (!created) {
        const now = new Date();
        await fs.utimes(abs, now, now);
      }
      return ok(created ? `Created ${abs}` : `Touched ${abs}`);
    } catch (err) {
      return fail(`Error touching ${relPath}: ${err.message}`);
    }
  },
};
