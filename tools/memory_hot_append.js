import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_hot_append",
  description:
    "Append text to the MCP-managed hot profile (ensures newline separation and a trailing newline). Logs the previous content as a revision. Use memory_hot_set for full rewrites.",
  inputSchema: z.object({
    text: z.string().min(1).max(20_000).describe("Markdown text to append"),
  }),
  handler: async ({ text }) => {
    const r = await runMem(["hot_append", text]);
    if (r.code !== 0) return memFail("memory_hot_append", r);
    return ok(r.stdout.trim());
  },
};
