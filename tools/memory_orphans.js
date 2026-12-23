import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_orphans",
  description:
    "List active memories with no links in either direction (unlinked from the link graph), oldest first, with snippets. Useful for finding memories worth linking into hubs or summarizing. Returns total count and memories (limit applies).",
  inputSchema: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Max memories to return (default 50)"),
    kind: z.enum(KINDS).optional().describe("Restrict to one category"),
  }),
  handler: async ({ limit, kind }) => {
    const args = ["orphans", String(limit ?? 50), kind ?? ""];
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_orphans", r);
    return ok(r.stdout.trim());
  },
};
