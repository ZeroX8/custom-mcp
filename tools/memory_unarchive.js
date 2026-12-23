import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_unarchive",
  description: "Restore an archived memory to active recall and list.",
  inputSchema: z.object({ id: z.number().int().describe("Memory id") }),
  handler: async ({ id }) => {
    const r = await runMem(["unarchive", String(id)]);
    if (r.code !== 0) return memFail("memory_unarchive", r);
    return ok(r.stdout.trim());
  },
};