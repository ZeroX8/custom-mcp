import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_tag_normalize",
  description:
    "Bulk-normalize tags across memories: trim whitespace, lowercase, remove duplicates, and rejoin with ', '. Logs a revision per changed memory. Use memory_tags before/after to inspect the vocabulary.",
  inputSchema: z.object({
    include_archived: z
      .boolean()
      .optional()
      .describe("Also normalize archived memories (default false = active only)"),
  }),
  handler: async ({ include_archived }) => {
    const args = ["normalize_tags"];
    if (include_archived) args.push("--all");
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_tag_normalize", r);
    return ok(r.stdout.trim());
  },
};
