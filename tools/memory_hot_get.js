import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_hot_get",
  description:
    "Read the MCP-managed hot profile (the short always-loaded working-memory file, formerly ~/MEMORY.md). Returns {path, exists, updated_at, chars, content}. Normally injected automatically by the OpenCode hot-memory plugin; use this tool to inspect it explicitly.",
  inputSchema: z.object({}),
  handler: async () => {
    const r = await runMem(["hot_get"]);
    if (r.code !== 0) return memFail("memory_hot_get", r);
    return ok(r.stdout.trim());
  },
};
