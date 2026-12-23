import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "symlink_create",
  description:
    "Create a symbolic link at link_path pointing to target (target is stored as given; may be relative to the link's directory or absolute). Creates parent directories; refuses to replace an existing path unless overwrite=true.",
  inputSchema: z.object({
    target: z.string().min(1).describe("Symlink target text (file/dir path)"),
    link_path: z.string().min(1).describe("Path of the symlink to create"),
    overwrite: z.boolean().optional().describe("Replace existing link_path (default false)"),
  }),
  handler: async ({ target, link_path, overwrite }) => {
    try {
      const abs = resolveSafePath(link_path);
      let exists = false;
      try {
        await fs.lstat(abs);
        exists = true;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      if (exists && !overwrite)
        return fail(`Link path ${abs} already exists. Pass overwrite=true to replace it.`);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      if (exists) await fs.rm(abs, { recursive: true, force: true });
      await fs.symlink(target, abs);
      return ok(`Created symlink ${abs} -> ${target}`);
    } catch (err) {
      return fail(`Error creating symlink ${link_path}: ${err.message}`);
    }
  },
};
