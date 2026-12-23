import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_hot_history",
  description:
    "List previous hot-profile contents, newest first (revision_id, changed_at, chars, full content). Every memory_hot_set / memory_hot_append that changed the file logs the prior content.",
  inputSchema: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max revisions (default 10)"),
  }),
  handler: async ({ limit }) => {
    const r = await runMem(["hot_history", String(limit ?? 10)]);
    if (r.code !== 0) return memFail("memory_hot_history", r);
    return ok(r.stdout.trim());
  },
};
