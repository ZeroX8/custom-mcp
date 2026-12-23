import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "copy_file",
  description:
    "Copy a file or directory recursively. Creates the destination's parent directories as needed. Refuses to overwrite an existing destination unless overwrite=true.",
  inputSchema: z.object({
    source: z.string().describe("Path to copy (relative or absolute)"),
    destination: z.string().describe("Destination path (relative or absolute)"),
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
      await fs.cp(src, dst, { recursive: true });
      const stat = await fs.stat(dst);
      return ok(`Copied ${src} -> ${dst} (${stat.isDirectory() ? "directory" : stat.size + " bytes"})`);
    } catch (err) {
      return fail(`Error copying ${source}: ${err.message}`);
    }
  },
};
