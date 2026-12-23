import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_tags",
  description:
    "List the distinct tags used in the memory store with counts, sorted by frequency (case-insensitive, lowercased). Use to discover the tag vocabulary before filtering with memory_recall/memory_list tag.",
  inputSchema: z.object({
    include_archived: z
      .boolean()
      .optional()
      .describe("Also count tags on archived memories (default false = active only)"),
  }),
  handler: async ({ include_archived }) => {
    const args = ["tags"];
    if (include_archived) args.push("--all");
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_tags", r);
    return ok(r.stdout.trim());
  },
};
