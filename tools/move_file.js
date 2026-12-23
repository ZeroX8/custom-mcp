import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "move_file",
  description:
    "Move or rename a file or directory. Creates the destination's parent directories as needed. Refuses to overwrite an existing destination unless overwrite=true.",
  inputSchema: z.object({
    source: z.string().describe("Path to move (relative or absolute)"),
    destination: z.string().describe("New path (relative or absolute)"),
    overwrite: z
      .boolean()
      .optional()
      .describe("Replace an existing destination (default false)"),
  }),
  handler: async ({ source, destination, overwrite }) => {
    try {
      const src = resolveSafePath(source);
      const dst = resolveSafePath(destination);
      if (src === dst) return fail("source and destination are the same path.");
      try {
        await fs.stat(src);
      } catch (err) {
        if (err.code === "ENOENT") return fail(`Source ${src} does not exist.`);
        throw err;
      }
      let exists = false;
      try {
        await fs.lstat(dst);
        exists = true;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      if (exists && !overwrite)
        return fail(`Destination ${dst} already exists. Pass overwrite=true to replace it.`);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      if (exists) await fs.rm(dst, { recursive: true, force: true });
      try {
        await fs.rename(src, dst);
      } catch (err) {
        if (err.code !== "EXDEV") throw err;
        // Cross-device move: copy then remove.
        await fs.cp(src, dst, { recursive: true });
        await fs.rm(src, { recursive: true, force: true });
      }
      return ok(`Moved ${src} -> ${dst}`);
    } catch (err) {
      return fail(`Error moving ${source}: ${err.message}`);
    }
  },
};
