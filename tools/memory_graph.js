import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_graph",
  description:
    "Walk the link graph around a memory id up to depth 1-3 (traverses both outgoing links and backlinks). Returns nodes (id, kind, tags, archived flag, content snippet) and edges {source_id, target_id}. Use memory_show for a single hop with snippets only.",
  inputSchema: z.object({
    id: z.number().int().describe("Starting memory id"),
    depth: z
      .number()
      .int()
      .min(1)
      .max(3)
      .optional()
      .describe("Hops to traverse (default 1, max 3)"),
  }),
  handler: async ({ id, depth }) => {
    const r = await runMem(["graph", String(id), String(depth ?? 1)]);
    if (r.code !== 0) return memFail("memory_graph", r);
    return ok(r.stdout.trim());
  },
};
