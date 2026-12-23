import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_restore",
  description:
    "Revert the fields changed by a recorded update revision (see memory_history for revision ids) back to their previous values, e.g. to undo an edit. The revert itself is logged as a new revision, so it can be undone too.",
  inputSchema: z.object({
    revision_id: z.number().int().describe("Revision id from memory_history"),
  }),
  handler: async ({ revision_id }) => {
    const r = await runMem(["restore", String(revision_id)], 180_000);
    if (r.code !== 0) return memFail("memory_restore", r);
    return ok(r.stdout.trim());
  },
};
