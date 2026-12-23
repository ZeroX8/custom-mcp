import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_backup",
  description:
    "Create an on-demand SQLite backup of the memory database into ~/.local/share/mcp-memory/backups (owner-only permissions) and rotate old copies. Use before risky bulk maintenance; daily backups also run at 03:00.",
  inputSchema: z.object({
    keep: z
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe("Number of backup files to retain after pruning (default 7)"),
  }),
  handler: async ({ keep }) => {
    const r = await runMem(["backup", String(keep ?? 7)], 60_000);
    if (r.code !== 0) return memFail("memory_backup", r);
    return ok(r.stdout.trim());
  },
};
