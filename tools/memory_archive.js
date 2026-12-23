import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_archive",
  description:
    "Archive a memory: hidden from recall and list, but content, links, and backlinks are preserved (get/show still work). Use after consolidating memories into a summary - reversible via memory_unarchive. Prefer this over memory_delete for superseded memories.",
  inputSchema: z.object({ id: z.number().int().describe("Memory id") }),
  handler: async ({ id }) => {
    const r = await runMem(["archive", String(id)]);
    if (r.code !== 0) return memFail("memory_archive", r);
    return ok(r.stdout.trim());
  },
};