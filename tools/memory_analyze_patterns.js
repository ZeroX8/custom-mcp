import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_analyze_patterns",
  description:
    "Cross-memory pattern analysis bundle (no LLM call inside): retrieves memories related to a topic and returns {topic, matched, confidence, signals, hint, memories[], instruction} for the caller to synthesize recurring themes, positions, preferences, and contradictions. Full-ish content (up to 1000 chars each); use memory_get for full text.",
  inputSchema: z.object({
    topic: z.string().min(1).max(500).describe("Topic/keywords to analyze across memories"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Max memories in the bundle (default 20)"),
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe("Only memories created within the last N days (omit for all time)"),
  }),
  handler: async ({ topic, limit, days }) => {
    const args = ["analyze_patterns", topic, String(limit ?? 20), String(days ?? 0)];
    const r = await runMem(args, 150_000);
    if (r.code !== 0) return memFail("memory_analyze_patterns", r);
    return ok(r.stdout.trim());
  },
};
