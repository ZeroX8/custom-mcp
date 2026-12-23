import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_retag",
  description:
    'Rename, merge, or remove a tag across memories (case-insensitive; tags are stored lowercased). Matching memories get their tags rewritten and a revision logged. Pass new_tag="" to remove the tag entirely. Other tags keep their original spelling.',
  inputSchema: z.object({
    old_tag: z.string().min(1).max(100).describe("Tag to find (case-insensitive)"),
    new_tag: z
      .string()
      .max(100)
      .describe('Replacement tag, or "" to remove old_tag from matching memories'),
    include_archived: z
      .boolean()
      .optional()
      .describe("Also retag archived memories (default false = active only)"),
  }),
  handler: async ({ old_tag, new_tag, include_archived }) => {
    const args = ["retag", old_tag, new_tag];
    if (include_archived) args.push("--all");
    const r = await runMem(args);
    if (r.code !== 0) return memFail("memory_retag", r);
    return ok(r.stdout.trim());
  },
};
