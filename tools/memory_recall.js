import { z } from "zod";
import { runMem, ok, memFail } from "./_lib.js";

const KINDS = ["note", "preference", "decision", "project", "fact", "summary"];

export default {
  name: "memory_recall",
  description:
    "Search persistent memories (hybrid BM25+cosine ranked; archived excluded). Returns {results: [...], signals: [...], confidence: \"high\"|\"medium\"|\"low\", hint?}. Read hint before citing a non-high result. Each result also has match: \"both\"|\"keyword\"|\"semantic\". Content is snippeted to 300 chars with a truncated flag - use memory_get for full text. signals lists what contributed to ranking: if 'vector' is missing, search was keyword-only (Ollama down or rows unembedded - consider memory_backfill); if 'rerank' is missing when requested, the reranker failed. Optional tag restricts results to memories carrying that exact tag (case-insensitive, comma-separated tags). The workhorse for recalling anything stored via memory_store.",
  inputSchema: z.object({
    query: z.string().min(1).max(500).describe("Keywords to search for"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Max results (default 5)"),
    kind: z.enum(KINDS).optional().describe("Restrict to one category"),
    tag: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Restrict to memories with this exact tag (case-insensitive)"),
    tags: z
      .array(z.string().min(1).max(100))
      .min(1)
      .max(20)
      .optional()
      .describe("Restrict to memories with these tags (combine with tag_mode)"),
    tag_mode: z
      .enum(["and", "or"])
      .optional()
      .describe("How multiple tags combine: all required (and, default) or any (or)"),
    since: z
      .string()
      .max(40)
      .optional()
      .describe("Only memories created at/after this ISO date/datetime (e.g. 2026-12-01)"),
    until: z
      .string()
      .max(40)
      .optional()
      .describe("Only memories created at/before this ISO date/datetime"),
    source: z
      .string()
      .max(200)
      .optional()
      .describe("Only memories whose source contains this text"),
    rerank: z
      .boolean()
      .optional()
      .describe("Opt-in: blend in bge-reranker-v2-m3 cross-encoder scoring (adds a few seconds)"),
  }),
  handler: async ({ query, limit, kind, tag, tags, tag_mode, since, until, source, rerank }) => {
    const args = ["recall", query, String(limit ?? 5), kind ?? ""];
    if (tag) args.push("--tag", tag);
    if (tags?.length) args.push("--tags", tags.join(","));
    if (tag_mode) args.push("--tag-mode", tag_mode);
    if (since) args.push("--since", since);
    if (until) args.push("--until", until);
    if (source) args.push("--source", source);
    if (rerank) args.push("--rerank");
    // recall() embeds the query (fail-fast: ~20s worst case, then
    // keyword-only); --rerank adds a cross-encoder subprocess capped at
    // 180s. Size the timeout to the work.
    const r = await runMem(args, rerank ? 300_000 : 150_000);
    if (r.code !== 0) return memFail("memory_recall", r);
    return ok(r.stdout.trim());
  },
};
