import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_similar",
  description:
    "Find active memories nearest to a given memory id by embedding cosine similarity (sorted highest first, excluding itself). Useful for linking related memories, spotting neighbors of a hub, and deciding what to merge/archive. Unlike memory_cluster (global groups), this is a per-memory neighborhood.",
  inputSchema: z.object({
    id: z.number().int().describe("Memory id whose neighbors to find"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max neighbors to return (default 10)"),
    threshold: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("Minimum cosine similarity (default 0 = no cutoff)"),
    kind: z.enum(KINDS).optional().describe("Restrict neighbors to one category"),
  }),
  handler: async ({ id, limit, threshold, kind }) => {
    const args = ["similar", String(id), String(limit ?? 10), String(threshold ?? 0), kind ?? ""];
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_similar", r);
    return ok(r.stdout.trim());
  },
};
