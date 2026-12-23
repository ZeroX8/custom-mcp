import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_update",
  description:
    'Update the content, tags, kind, and/or source of an existing memory. Omitted fields are kept unchanged; pass tags as "" to clear them. Old values are recorded (see memory_history for undo/audit).',
  inputSchema: z.object({
    id: z.number().int().describe("Memory id"),
    content: z
      .string()
      .min(1)
      .max(4000)
      .optional()
      .describe("New content (omit to keep)"),
    tags: z
      .string()
      .max(500)
      .optional()
      .describe('New comma-separated tags; pass "" to clear (omit to keep)'),
    kind: z.enum(KINDS).optional().describe("New category (omit to keep)"),
    source: z
      .string()
      .max(500)
      .optional()
      .describe("New provenance (conversation, file path, URL) (omit to keep)"),
  }),
  handler: async ({ id, content, tags, kind, source }) => {
    // Explicit flags: omitted = keep, present (even "") = set. No positional
    // ambiguity, and values starting with "-" are safe as flag values.
    const args = ["update", String(id)];
    if (content !== undefined) args.push("--content", content);
    if (tags !== undefined) args.push("--tags", tags);
    if (kind !== undefined) args.push("--kind", kind);
    if (source !== undefined) args.push("--source", source);
    // Content updates re-embed via Ollama (up to ~120s worst case) - same
    // sizing as memory_store, or a committed update reports as failure.
    const r = await runMem(args, 180_000);
    if (r.code !== 0) return memFail("memory_update", r);
    return ok(r.stdout.trim());
  },
};
