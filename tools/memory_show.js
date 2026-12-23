import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_show",
  description:
    "Fetch a memory with its outgoing links and backlinks resolved to snippets. Use to walk the memory graph around any node.",
  inputSchema: z.object({ id: z.number().int().describe("Memory id") }),
  handler: async ({ id }) => {
    const r = await runMem(["show", String(id)]);
    if (r.code !== 0) return memFail("memory_show", r);
    return ok(r.stdout.trim());
  },
};
