import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_stats",
  description:
    "Health summary of the persistent memory store (read-only): totals and active counts by kind, archived count, active unembedded/unlinked counts, stale review candidates (30d), distinct active tags, link count, db size, and backup count/age. Use for a quick sanity check before maintenance.",
  inputSchema: z.object({}),
  handler: async () => {
    const r = await runMem(["stats"]);
    if (r.code !== 0) return memFail("memory_stats", r);
    return ok(r.stdout.trim());
  },
};
