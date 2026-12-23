import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_link",
  description:
    "Link a memory to another (source references/expands on target). Builds a navigable graph - prefer a hub memory with linked detail memories over one ever-growing memory.",
  inputSchema: z.object({
    source_id: z.number().int().describe("Memory that will hold the link"),
    target_id: z.number().int().describe("Memory it links to"),
  }),
  handler: async ({ source_id, target_id }) => {
    const r = await runMem(["link", String(source_id), String(target_id)]);
    if (r.code !== 0) return memFail("memory_link", r);
    return ok(r.stdout.trim());
  },
};
