import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_store",
  description:
    "Store a persistent memory in the SQLite memory database. Use for explicit 'remember this' requests and durable facts, preferences, decisions, or project state - not for guesses, transient details, or sensitive data (ask first when a memory is ambiguous or consequential). Keep memories atomic (one self-contained fact); very long content degrades embedding quality. Returns the new memory id. Near-duplicates are not stored: the response returns duplicate_of (existing id) with a similarity score and snippet - use memory_update on that id to revise the fact instead.",
  inputSchema: z.object({
    content: z
      .string()
      .min(1)
      .max(4000)
      .describe("The memory to store (one self-contained fact)"),
    kind: z.enum(KINDS).optional().describe("Category (default: note)"),
    tags: z.string().max(500).optional().describe("Comma-separated tags for filtering"),
    source: z
      .string()
      .max(500)
      .optional()
      .describe("Where this memory came from (conversation, file path, URL) - provenance for later verification"),
    dedupe: z
      .boolean()
      .optional()
      .describe("Set false to force-insert even if a near-duplicate exists (default: true)"),
    normalize_tags: z
      .boolean()
      .optional()
      .describe("Trim/lowercase/dedupe tags on write (default false = store tags as given)"),
  }),
  handler: async ({ content, kind, tags, source, dedupe, normalize_tags }) => {
    // store() embeds via Ollama (up to ~120s worst case across its two
    // endpoints) - the default 15s tool timeout would kill a run whose
    // INSERT already committed, reporting success as failure.
    const args = ["store", content, kind ?? "note", tags ?? "", source ?? ""];
    if (dedupe === false) args.push("--no-dedupe");
    if (normalize_tags) args.push("--normalize-tags");
    const r = await runMem(args, 180_000);
    if (r.code !== 0) return memFail("memory_store", r);
    return ok(r.stdout.trim());
  },
};
