import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_link_many",
  description:
    "Create links from one source memory to many target memories in a single call (e.g. a summary → its member memories). Skips self-links and missing ids, and reports already-existing links separately from newly created ones.",
  inputSchema: z.object({
    source_id: z.number().int().describe("Memory that will hold the links"),
    target_ids: z
      .array(z.number().int())
      .min(1)
      .max(200)
      .describe("Target memory ids to link to"),
  }),
  handler: async ({ source_id, target_ids }) => {
    const args = ["link_many", String(source_id), target_ids.join(",")];
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_link_many", r);
    return ok(r.stdout.trim());
  },
};
