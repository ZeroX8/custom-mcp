import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "append_file",
  description:
    "Append text to a file, creating parent directories and the file if needed. With newline=true, adds a newline separator before/after the content when missing.",
  inputSchema: z.object({
    path: z.string().describe("File path (relative or absolute)"),
    content: z.string().max(200_000).describe("Text to append"),
    newline: z
      .boolean()
      .optional()
      .describe("Ensure newline separation around appended content (default false)"),
  }),
  handler: async ({ path: relPath, content, newline }) => {
    try {
      const abs = resolveSafePath(relPath);
      let cur = "";
      try {
        cur = await fs.readFile(abs, "utf8");
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      let add = content;
      if (newline) {
        if (cur && !cur.endsWith("\n") && !add.startsWith("\n")) add = "\n" + add;
        if (add && !add.endsWith("\n")) add += "\n";
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, cur + add, "utf8");
      return ok(
        `Appended to ${abs} (${Buffer.byteLength(add)} bytes appended, ${Buffer.byteLength(cur + add)} bytes total)`
      );
    } catch (err) {
      return fail(`Error appending to ${relPath}: ${err.message}`);
    }
  },
};
