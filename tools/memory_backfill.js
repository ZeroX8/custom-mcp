import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_backfill",
  description:
    "Embed memories missing vectors (e.g. stored while Ollama was down - memory_store reports embedded:false). Safe to re-run: progress is saved per row. force=true re-embeds everything; use after changing the embedding model.",
  inputSchema: z.object({
    force: z
      .boolean()
      .optional()
      .describe("Re-embed all memories, not just ones missing vectors"),
  }),
  handler: async ({ force }) => {
    const args = ["backfill"];
    if (force) args.push("--force");
    // One Ollama embed per row; a large backlog can take minutes.
    const r = await runMem(args, 600_000);
    if (r.code !== 0) return memFail("memory_backfill", r);
    return ok(r.stdout.trim());
  },
};