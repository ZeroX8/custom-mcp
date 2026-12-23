import { z } from "zod";
import { buildUnifiedDiff, ok, fail } from "./_lib.js";

export default {
  name: "text_diff",
  description:
    "Produce a unified diff between two strings (text_a = old, text_b = new). Returns a message if identical. Useful for previewing edits without writing files.",
  inputSchema: z.object({
    text_a: z.string().max(1_000_000).describe("Old text"),
    text_b: z.string().max(1_000_000).describe("New text"),
    label_a: z.string().max(200).optional().describe("Label for old text (default 'a')"),
    label_b: z.string().max(200).optional().describe("Label for new text (default 'b')"),
    context: z.number().int().min(0).max(20).optional().describe("Context lines (default 3)"),
  }),
  handler: async ({ text_a, text_b, label_a, label_b, context }) => {
    try {
      const diff = buildUnifiedDiff(
        text_a,
        text_b,
        label_a ?? "a",
        label_b ?? "b",
        context ?? 3
      );
      return ok(diff === null ? "Texts are identical." : diff);
    } catch (err) {
      return fail(`text_diff failed: ${err.message}`);
    }
  },
};
