import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_activity",
  description:
    "Global recent activity feed from the revision log, newest first: updates, archives, and unarchives within the last N days. Each entry has revision_id, memory_id, action, changed_at, current kind/content snippet, and changed fields (old/new; content snippets are capped at 300 chars). Use memory_history id for full per-memory values.",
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
      .describe("Max entries to return (default 20)"),
    action: z
      .enum(["update", "archive", "unarchive"])
      .optional()
      .describe("Restrict to one action type"),
  }),
  handler: async ({ days, limit, action }) => {
    const args = ["activity", String(days ?? 7), String(limit ?? 20), action ?? ""];
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_activity", r);
    return ok(r.stdout.trim());
  },
};
