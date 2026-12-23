import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_unlink",
  description: "Remove a link between two memories.",
  inputSchema: z.object({
    source_id: z.number().int().describe("Memory that holds the link"),
    target_id: z.number().int().describe("Memory it links to"),
  }),
  handler: async ({ source_id, target_id }) => {
    const r = await runMem(["unlink", String(source_id), String(target_id)]);
    if (r.code !== 0) return memFail("memory_unlink", r);
    return ok(r.stdout.trim());
  },
};
