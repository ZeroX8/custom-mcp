import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_summarize_recent",
  description:
    "Recent-memory digest bundle (no LLM call inside): active memories created or updated in the last N days, newest first, with content up to 700 chars each and an instruction for the caller to summarize themes, decisions, active projects, and open questions. Cite ids; use memory_get for full text.",
  inputSchema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe("Look-back window in days (default 7)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max recent memories (default 30)"),
  }),
  handler: async ({ days, limit }) => {
    const args = ["summarize_recent", String(days ?? 7), String(limit ?? 30)];
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_summarize_recent", r);
    return ok(r.stdout.trim());
  },
};
