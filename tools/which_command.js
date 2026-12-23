import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "which_command",
  description:
    "Locate an executable on PATH (returns all matches) or check a path directly. Read-only `command -v` equivalent.",
  inputSchema: z.object({
    command: z.string().min(1).max(300).describe("Command name to look up"),
  }),
  handler: async ({ command }) => {
    try {
      if (command.includes("/")) {
        const abs = resolveSafePath(command);
        await fs.access(abs, fs.constants.X_OK);
        return ok(abs);
      }
      const matches = [];
      for (const dir of (process.env.PATH ?? "").split(":")) {
        if (!dir) continue;
        const p = path.join(dir, command);
        try {
          await fs.access(p, fs.constants.X_OK);
          const st = await fs.stat(p);
          if (st.isFile()) matches.push(p);
        } catch {
          // not here
        }
      }
      if (!matches.length) return ok(`Not found on PATH: ${command}`);
      return ok(matches.join("\n"));
    } catch (err) {
      return fail(`which_command error: ${err.message}`);
    }
  },
};
