import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_duplicates",
  description:
    "Find pairs of active memories whose embeddings are suspiciously similar (cosine >= threshold), sorted by similarity. Read-only: inspect pairs with memory_get, then merge via memory_update and archive the redundant one. Store-time dedupe uses 0.95; lower thresholds surface softer near-duplicates.",
  inputSchema: z.object({
    threshold: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("Cosine similarity cutoff (default 0.9)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Max pairs to return (default 50)"),
    kind: z
      .enum(KINDS)
      .optional()
      .describe("Restrict both members to one category"),
  }),
  handler: async ({ threshold, limit, kind }) => {
    const args = ["duplicates", String(threshold ?? 0.9), String(limit ?? 50), kind ?? ""];
    const r = await runMem(args, 60_000);
    if (r.code !== 0) return memFail("memory_duplicates", r);
    return ok(r.stdout.trim());
  },
};
