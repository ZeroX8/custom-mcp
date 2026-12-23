import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_hot_restore",
  description:
    "Restore the hot profile to a previous revision from memory_hot_history. The current content is logged as a new revision first, so the restore is reversible.",
  inputSchema: z.object({
    revision_id: z.number().int().describe("Revision id from memory_hot_history"),
  }),
  handler: async ({ revision_id }) => {
    const r = await runMem(["hot_restore", String(revision_id)]);
    if (r.code !== 0) return memFail("memory_hot_restore", r);
    return ok(r.stdout.trim());
  },
};
