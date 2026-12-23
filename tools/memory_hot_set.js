import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_hot_set",
  description:
    "Replace the MCP-managed hot profile content (stored at ~/.local/share/mcp-memory/hot_profile.md, owner-only). The previous content is saved in hot-profile revision history (see memory_hot_history / memory_hot_restore). Keep it compact (policy + profile + active context); it is injected into system instructions every request by the OpenCode plugin.",
  inputSchema: z.object({
    content: z
      .string()
      .min(1)
      .max(50_000)
      .describe("Full new hot profile Markdown content"),
  }),
  handler: async ({ content }) => {
    const r = await runMem(["hot_set", content]);
    if (r.code !== 0) return memFail("memory_hot_set", r);
    return ok(r.stdout.trim());
  },
};
