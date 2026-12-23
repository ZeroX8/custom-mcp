import { z } from "zod";
import { ok, fail } from "./_lib.js";

export default {
  name: "text_stats",
  description:
    "Compute text statistics: characters (with/without whitespace), words, lines, sentences, paragraphs, and estimated reading/speaking time.",
  inputSchema: z.object({
    text: z.string().max(2_000_000).describe("Text to analyze"),
  }),
  handler: async ({ text }) => {
    try {
      const chars = text.length;
      const noSpaces = text.replace(/\s/g, "").length;
      const words = (text.match(/\S+/g) ?? []).length;
      const lines = text.length === 0 ? 0 : text.split("\n").length;
      const sentences = (text.match(/[.!?]+(?:\s|$)/g) ?? []).length || (text.trim() ? 1 : 0);
      const paragraphs = text.trim() ? text.trim().split(/\n\s*\n/).filter((p) => p.trim()).length : 0;
      const lines_out = [
        `Characters: ${chars} (no whitespace: ${noSpaces})`,
        `Words: ${words}`,
        `Lines: ${lines}`,
        `Sentences (approx): ${sentences}`,
        `Paragraphs: ${paragraphs}`,
        `Reading time (~200 wpm): ${Math.max(1, Math.ceil(words / 200))} min`,
        `Speaking time (~130 wpm): ${Math.max(1, Math.ceil(words / 130))} min`,
      ];
      return ok(lines_out.join("\n"));
    } catch (err) {
      return fail(`text_stats error: ${err.message}`);
    }
  },
};
