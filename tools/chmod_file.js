import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "chmod_file",
  description:
    "Change permission bits of a file or directory (non-recursive). Mode is an octal string like \"755\" or \"0644\". Use with care.",
  inputSchema: z.object({
    path: z.string().describe("File or directory path"),
    mode: z.string().regex(/^[0-7]{3,4}$/).describe('Octal permission mode, e.g. "644" or "0755"'),
  }),
  handler: async ({ path: relPath, mode }) => {
    try {
      const abs = resolveSafePath(relPath);
      const bits = parseInt(mode, 8);
      const before = (await fs.stat(abs)).mode & 0o7777;
      await fs.chmod(abs, bits);
      return ok(
        `Changed mode of ${abs}: ${before.toString(8).padStart(4, "0")} -> ${bits.toString(8).padStart(4, "0")}`
      );
    } catch (err) {
      return fail(`Error changing mode of ${relPath}: ${err.message}`);
    }
  },
};
