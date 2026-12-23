import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_delete",
  description: "Delete a persistent memory by id.",
  inputSchema: z.object({ id: z.number().int().describe("Memory id") }),
  handler: async ({ id }) => {
    const r = await runMem(["delete", String(id)]);
    if (r.code !== 0) return memFail("memory_delete", r);
    return ok(r.stdout.trim());
  },
};
