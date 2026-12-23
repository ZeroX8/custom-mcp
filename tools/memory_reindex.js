import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_reindex",
  description:
    "Maintenance: rebuild the FTS5 keyword index, clear embeddings whose dimension no longer matches the common dimension (model change), and backfill embeddings for unembedded rows. Set force_embed=true to re-embed every memory (slow; Ollama). Safe to re-run; pair with memory_doctor.",
  inputSchema: z.object({
    force_embed: z
      .boolean()
      .optional()
      .describe("Re-embed all memories, not just missing/mismatched ones (default false)"),
  }),
  handler: async ({ force_embed }) => {
    const args = ["reindex"];
    if (force_embed) args.push("--force-embed");
    const r = await runMem(args, 600_000);
    if (r.code !== 0) return memFail("memory_reindex", r);
    return ok(r.stdout.trim());
  },
};
