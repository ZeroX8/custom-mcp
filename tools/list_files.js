import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail, BASE_DIR, MAX_LIST_ENTRIES } from "./_lib.js";

export default {
  name: "list_files",
  description:
    `List the contents of a directory. Optional sort (name/size/mtime/none), showSize, and ignore (comma-separated entry names). Absolute paths may point anywhere; relative paths resolve against ${BASE_DIR}.`,
  inputSchema: z.object({
    path: z.string().optional().describe("Directory path to list (default: base directory)"),
    recursive: z.boolean().optional().describe("Recursively list subdirectories (default false)"),
    sort: z
      .enum(["name", "size", "mtime", "none"])
      .optional()
      .describe("Sort entries within each directory (default name)"),
    showSize: z.boolean().optional().describe("Append entry sizes for files (default false)"),
    ignore: z
      .string()
      .max(1000)
      .optional()
      .describe("Comma-separated entry names to omit (e.g. 'node_modules,.git')"),
  }),
  handler: async ({ path: relPath, recursive, sort, showSize, ignore }) => {
    try {
      const abs = resolveSafePath(relPath ?? ".");
      const results = [];
      const order = sort ?? "name";
      const ignored = new Set(
        (ignore ?? "").split(",").map((s) => s.trim()).filter(Boolean)
      );
      const walk = async (dir, prefix) => {
        if (results.length >= MAX_LIST_ENTRIES) return;
        let entries = (await fs.readdir(dir, { withFileTypes: true })).filter(
          (e) => !ignored.has(e.name)
        );
        if (order !== "none") {
          if (order === "name") {
            entries.sort((a, b) => a.name.localeCompare(b.name));
          } else {
            const withStats = await Promise.all(
              entries.map(async (e) => {
                const st = await fs.stat(path.join(dir, e.name)).catch(() => null);
                return { e, st };
              })
            );
            const key = (x) =>
              order === "size" ? x.st?.size ?? -1 : x.st?.mtimeMs ?? -1;
            withStats.sort((a, b) =>
              order === "size"
                ? key(b) - key(a) || a.e.name.localeCompare(b.e.name)
                : key(b) - key(a) || a.e.name.localeCompare(b.e.name)
            );
            entries = withStats.map((x) => x.e);
            if (showSize) {
              for (const x of withStats) {
                if (results.length >= MAX_LIST_ENTRIES) {
                  results.push(`... (${MAX_LIST_ENTRIES} entries max reached)`);
                  return;
                }
                const suffix =
                  !x.e.isDirectory() && x.st != null ? ` (${x.st.size} B)` : "";
                results.push(prefix + (x.e.isDirectory() ? `${x.e.name}/` : x.e.name) + suffix);
                if (recursive && x.e.isDirectory()) await walk(path.join(dir, x.e.name), prefix + x.e.name + "/");
              }
              return;
            }
          }
        }
        for (const e of entries) {
          if (results.length >= MAX_LIST_ENTRIES) {
            results.push(`... (${MAX_LIST_ENTRIES} entries max reached)`);
            return;
          }
          const full = path.join(dir, e.name);
          let suffix = "";
          if (showSize && !e.isDirectory()) {
            const st = await fs.stat(full).catch(() => null);
            if (st) suffix = ` (${st.size} B)`;
          }
          results.push(prefix + (e.isDirectory() ? `${e.name}/` : e.name) + suffix);
          if (recursive && e.isDirectory()) await walk(full, prefix + e.name + "/");
        }
      };
      await walk(abs, "");
      return ok(`Contents of ${abs}:\n${results.length ? results.join("\n") : "(empty)"}`);
    } catch (err) {
      return fail(`Error listing ${relPath ?? "(base dir)"}: ${err.message}`);
    }
  },
};
