import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail, BASE_DIR } from "./_lib.js";

export default {
  name: "create_file",
  description:
    `Create a new file with the given contents. Creates parent directories as needed. Overwrites if the file already exists unless overwrite=false. Absolute paths may point anywhere; relative paths resolve against ${BASE_DIR}.`,
  inputSchema: z.object({
    path: z.string().describe("File path (relative or absolute)"),
    contents: z.string().describe("The full text contents to write"),
    overwrite: z
      .boolean()
      .optional()
      .describe("Overwrite an existing file (default true)"),
  }),
  handler: async ({ path: relPath, contents, overwrite }) => {
    try {
      const abs = resolveSafePath(relPath);
      if (overwrite === false) {
        try {
          await fs.lstat(abs);
          return fail(`${abs} already exists. Pass overwrite=true to replace it.`);
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents, "utf8");
      return ok(`Created ${abs} (${Buffer.byteLength(contents)} bytes)`);
    } catch (err) {
      return fail(`Error creating ${relPath}: ${err.message}`);
    }
  },
};
