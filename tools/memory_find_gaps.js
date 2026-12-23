import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_find_gaps",
  description:
    "Topic gap-analysis bundle (no LLM call inside): retrieves memories related to a topic, top tags among them, and an instruction for the caller to identify missing facts, unverified assumptions, contradictions, open decisions, and follow-up questions. Optional days limits to recently created memories; content capped (use memory_get for full).",
  inputSchema: z.object({
    topic: z.string().min(1).max(500).describe("Topic to analyze for missing knowledge"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Max memories in the bundle (default 30)"),
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe("Only memories created within the last N days (omit for all time)"),
  }),
  handler: async ({ topic, limit, days }) => {
    const args = ["find_gaps", topic, String(limit ?? 30), String(days ?? 0)];
    const r = await runMem(args, 150_000);
    if (r.code !== 0) return memFail("memory_find_gaps", r);
    return ok(r.stdout.trim());
  },
};
