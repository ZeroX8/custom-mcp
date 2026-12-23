import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_import",
  description:
    "Import memories and links from a memory_export JSON file. DRY-RUN BY DEFAULT: reports counts and changes nothing unless apply=true. mode=new_ids (default) inserts every memory with fresh ids and remaps links; mode=skip preserves original ids and skips memories whose id already exists. Imported memories are unembedded until memory_backfill is run.",
  inputSchema: z.object({
    path: z.string().min(1).max(1000).describe("Path to the memory_export JSON file"),
    apply: z
      .boolean()
      .optional()
      .describe("Actually import (default false = dry-run report only)"),
    mode: z
      .enum(["new_ids", "skip"])
      .optional()
      .describe("Conflict strategy (default new_ids)"),
  }),
  handler: async ({ path: filePath, apply, mode }) => {
    const args = ["import", filePath];
    if (apply) args.push("--apply");
    if (mode) args.push("--mode", mode);
    const r = await runMem(args, 120_000);
    if (r.code !== 0) return memFail("memory_import", r);
    return ok(r.stdout.trim());
  },
};
