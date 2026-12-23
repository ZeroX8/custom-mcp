import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_cluster",
  description:
    "Find groups of related active memories by embedding similarity; returns clusters with member snippets (archived excluded; unembedded count reported - run memory_backfill if nonzero). Consolidation workflow: pick a cluster, read members via memory_get, write ONE summary via memory_store (kind 'summary'), link the summary to each original via memory_link, then archive the originals via memory_archive. Only consolidate when the summary preserves every important fact - when unsure, leave memories as they are.",
  inputSchema: z.object({
    threshold: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("Cosine similarity for relatedness (default 0.8; store dedupe uses 0.95)"),
    min_size: z
      .number()
      .int()
      .min(2)
      .max(50)
      .optional()
      .describe("Minimum members per cluster (default 2)"),
    kind: z.enum(KINDS).optional().describe("Restrict to one category"),
  }),
  handler: async ({ threshold, min_size, kind }) => {
    const r = await runMem([
      "cluster",
      String(threshold ?? 0.8),
      String(min_size ?? 2),
      kind ?? "",
    ]);
    if (r.code !== 0) return memFail("memory_cluster", r);
    return ok(r.stdout.trim());
  },
};