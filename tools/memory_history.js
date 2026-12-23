import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_history",
  description:
    "List recorded revisions of a memory, newest first. Entries have action (update/archive/unarchive), changed_at, and changes with old/new values for content/tags/kind/source. Full values are returned so prior content can be restored with memory_update. Use to audit edits or check what a revision changed.",
  inputSchema: z.object({
    id: z.number().int().describe("Memory id"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max revisions to return (default 10, newest first)"),
  }),
  handler: async ({ id, limit }) => {
    const r = await runMem(["history", String(id), String(limit ?? 10)]);
    if (r.code !== 0) return memFail("memory_history", r);
    return ok(r.stdout.trim());
  },
};
