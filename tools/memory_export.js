import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

export default {
  name: "memory_export",
  description:
    "Write a portable JSON snapshot (memories + links) to disk, owner-only permissions. Default path: ~/.local/share/mcp-memory/backups/memory-export-<timestamp>.json. Active memories only unless include_archived=true. Unlike memory_backup (SQLite copy), this is human-readable JSON for portability.",
  inputSchema: z.object({
    include_archived: z
      .boolean()
      .optional()
      .describe("Include archived memories and their links/revisions (default false)"),
    include_revisions: z
      .boolean()
      .optional()
      .describe("Include the memory_revisions history table in the export"),
    path: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("Destination JSON path (default: backup dir / memory-export-<timestamp>.json)"),
  }),
  handler: async ({ include_archived, include_revisions, path: outPath }) => {
    const args = ["export"];
    if (outPath) args.push("--out", outPath);
    if (include_archived) args.push("--archived");
    if (include_revisions) args.push("--revisions");
    const r = await runMem(args, 30_000);
    if (r.code !== 0) return memFail("memory_export", r);
    return ok(r.stdout.trim());
  },
};
