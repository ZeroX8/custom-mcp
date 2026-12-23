import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_review",
  description:
    "List stale review candidates: active memories not updated in N days (default 30), oldest first. Default kinds are project/note/preference/fact (summary and decision excluded unless passed in kinds). Content snippeted to 300 chars - use memory_get for full text. Use limit to cap output; result includes total_candidates and truncated.",
  inputSchema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe("Age threshold in days (default 30)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Max candidates to return (default: all)"),
    kinds: z
      .array(z.enum(KINDS))
      .min(1)
      .max(KINDS.length)
      .optional()
      .describe("Kinds to include (default: project, note, preference, fact)"),
  }),
  handler: async ({ days, limit, kinds }) => {
    const args = ["review", String(days ?? 30)];
    if (limit !== undefined) args.push("--limit", String(limit));
    if (kinds?.length) args.push("--kinds", kinds.join(","));
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_review", r);
    return ok(r.stdout.trim());
  },
};
