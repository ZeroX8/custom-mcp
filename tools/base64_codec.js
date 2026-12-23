import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "base64_codec",
  description:
    "Encode text/file bytes to base64, or decode base64 back to text/bytes. For decode, `output` can write decoded bytes to a file; otherwise UTF-8 text is returned.",
  inputSchema: z.object({
    mode: z.enum(["encode", "decode"]).describe("encode or decode"),
    text: z.string().max(2_000_000).optional().describe("Input text (for encode or base64 for decode)"),
    path: z.string().optional().describe("Input file path (alternative to text)"),
    output: z.string().optional().describe("Optional output file path (decode only)"),
  }),
  handler: async ({ mode, text, path: relPath, output }) => {
    if ((text === undefined) === (relPath === undefined))
      return fail("Provide exactly one of text or path.");
    try {
      const input = relPath !== undefined ? await fs.readFile(resolveSafePath(relPath)) : Buffer.from(text, "utf8");
      if (mode === "encode") {
        if (output) return fail("output is only supported for decode (use a file tool to save encoded text).");
        return ok(input.toString("base64"));
      }
      const b64 = input.toString("utf8").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0)
        return fail("Invalid base64 input.");
      const decoded = Buffer.from(b64, "base64");
      if (output) {
        const abs = resolveSafePath(output);
        await fs.writeFile(abs, decoded);
        return ok(`Decoded ${decoded.length} bytes -> ${abs}`);
      }
      if (decoded.includes(0))
        return ok(`[binary decoded data: ${decoded.length} bytes; base64 of result omitted]`);
      return ok(decoded.toString("utf8"));
    } catch (err) {
      return fail(`base64_codec error: ${err.message}`);
    }
  },
};
