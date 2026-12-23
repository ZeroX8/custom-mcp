import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_merge",
  description:
    "Merge two or more overlapping memories into one: stores the provided merged content as a NEW memory (dedupe bypassed), links it to every original via memory_link_many, and archives the active originals. Reversible via memory_unarchive/memory_restore. Omitted kind/tags/source inherit from the first memory (tags = union of originals).",
  inputSchema: z.object({
    ids: z
      .array(z.number().int())
      .min(2)
      .max(50)
      .describe("Source memory ids to merge (at least two)"),
    content: z
      .string()
      .min(1)
      .max(4000)
      .describe("Merged content that preserves every important fact"),
    kind: z.enum(KINDS).optional().describe("Kind for the merged memory (default: first source's kind)"),
    tags: z
      .string()
      .max(500)
      .optional()
      .describe("Tags for the merged memory (default: union of source tags)"),
    source: z
      .string()
      .max(500)
      .optional()
      .describe("Provenance for the merged memory (default: first source's source)"),
  }),
  handler: async ({ ids, content, kind, tags, source }) => {
    const args = ["merge", ids.join(","), "--content", content];
    if (kind !== undefined) args.push("--kind", kind);
    if (tags !== undefined) args.push("--tags", tags);
    if (source !== undefined) args.push("--source", source);
    const r = await runMem(args, 180_000);
    if (r.code !== 0) return memFail("memory_merge", r);
    return ok(r.stdout.trim());
  },
};
