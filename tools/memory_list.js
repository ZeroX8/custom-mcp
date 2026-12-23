import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_list",
  description:
    "List recent persistent memories, newest first. Content snippeted to 300 chars - use memory_get for full text. Optional kind and tag filters. Archived memories are excluded unless archived=true.",
  inputSchema: z.object({
    kind: z.enum(KINDS).optional().describe("Restrict to one category"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max results (default 20)"),
    tag: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Restrict to memories with this exact tag (case-insensitive)"),
    offset: z
      .number()
      .int()
      .min(0)
      .max(100000)
      .optional()
      .describe("Skip this many matching memories for pagination (default 0)"),
    source: z
      .string()
      .max(200)
      .optional()
      .describe("Only memories whose source contains this text"),
    sort: z
      .enum(["created", "updated", "created_asc"])
      .optional()
      .describe("Sort order: created (newest first, default), updated (recently touched first), created_asc (oldest first)"),
    archived: z
      .boolean()
      .optional()
      .describe("true = list only archived memories (default: only active)"),
  }),
  handler: async ({ kind, limit, tag, offset, source, sort, archived }) => {
    const args = ["list", kind ?? "", String(limit ?? 20)];
    if (tag) args.push("--tag", tag);
    if (offset) args.push("--offset", String(offset));
    if (source) args.push("--source", source);
    if (sort) args.push("--sort", sort);
    if (archived) args.push("--archived");
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_list", r);
    return ok(r.stdout.trim());
  },
};
