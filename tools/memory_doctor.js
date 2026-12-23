import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_doctor",
  description:
    "Read-only integrity check of the memory store: FTS5 integrity + row count match, exact active duplicate groups, active memories missing embeddings, vector dimension mismatches, invalid kinds, orphaned links, and tag formatting anomalies. Returns ok, checks summary, and issues with suggested samples/fixes.",
  inputSchema: z.object({}),
  handler: async () => {
    const r = await runMem(["doctor"], 60_000);
    if (r.code !== 0) return memFail("memory_doctor", r);
    return ok(r.stdout.trim());
  },
};
