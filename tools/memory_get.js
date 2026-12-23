import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_get",
  description: "Fetch a single persistent memory by id. Includes links and backlinks as id arrays.",
  inputSchema: z.object({ id: z.number().int().describe("Memory id") }),
  handler: async ({ id }) => {
    const r = await runMem(["get", String(id)]);
    if (r.code !== 0) return memFail("memory_get", r);
    return ok(r.stdout.trim());
  },
};
