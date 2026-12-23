import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_brief",
  description:
    "One-call session brief: the MCP-managed hot profile plus live memory store stats and recent revision activity. Useful at session start or when you want a fresh digest instead of only the curated hot profile.",
  inputSchema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe("Activity look-back window in days (default 7)"),
    activity_limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Max activity entries to include (default 5)"),
  }),
  handler: async ({ days, activity_limit }) => {
    const r = await runMem(["brief", String(days ?? 7), String(activity_limit ?? 5)]);
    if (r.code !== 0) return memFail("memory_brief", r);
    return ok(r.stdout.trim());
  },
};
