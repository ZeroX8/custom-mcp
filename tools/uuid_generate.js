import { z } from "zod";
import crypto from "node:crypto";
import { ok } from "./_lib.js";

export default {
  name: "uuid_generate",
  description: "Generate one or more random UUID v4 strings.",
  inputSchema: z.object({
    count: z.number().int().min(1).max(100).optional().describe("How many UUIDs (default 1)"),
  }),
  handler: async ({ count }) => {
    const n = count ?? 1;
    const out = Array.from({ length: n }, () => crypto.randomUUID());
    return ok(out.join("\n"));
  },
};
