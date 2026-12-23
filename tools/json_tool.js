import { z } from "zod";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

const MAX_CHARS = 60_000;

export default {
  name: "json_tool",
  description:
    'Validate, pretty-print, minify, or query JSON. Input is a JSON string (`json`) or file path (`path`); mode "query" runs jq with `query` (e.g. ".items[0].name"). jq is installed on this machine.',
  inputSchema: z.object({
    json: z.string().max(2_000_000).optional().describe("JSON text"),
    path: z.string().optional().describe("Path to a JSON file"),
    mode: z
      .enum(["pretty", "minify", "validate", "query"])
      .optional()
      .describe("Operation (default pretty)"),
    query: z.string().max(2000).optional().describe("jq expression (required for mode=query)"),
  }),
  handler: async ({ json, path: relPath, mode, query }) => {
    if ((json === undefined) === (relPath === undefined))
      return fail("Provide exactly one of json or path.");
    const op = mode ?? "pretty";
    try {
      const raw = relPath !== undefined ? await fs.readFile(resolveSafePath(relPath), "utf8") : json;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        return fail(`Invalid JSON: ${err.message}`);
      }
      if (op === "validate") {
        const t = Array.isArray(parsed) ? "array" : parsed === null ? "null" : typeof parsed;
        return ok(`Valid JSON (${t}${Array.isArray(parsed) ? `, ${parsed.length} items` : parsed && typeof parsed === "object" ? `, ${Object.keys(parsed).length} keys` : ""})`);
      }
      if (op === "query") {
        if (!query) return fail("query is required for mode=query.");
        const r = await new Promise((resolve) => {
          const child = spawn("jq", [query]);
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (d) => (stdout += d.toString()));
          child.stderr.on("data", (d) => (stderr += d.toString()));
          child.on("error", (err) => resolve({ code: null, stdout, stderr: err.message }));
          child.on("close", (code) => resolve({ code, stdout, stderr }));
          child.stdin.end(raw);
        });
        if (r.code !== 0) return fail(`jq failed: ${r.stderr.trim() || `exit ${r.code}`}`);
        const out = r.stdout.trimEnd();
        return ok(out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) + "\n…[truncated]" : out || "(no output)");
      }
      const out = JSON.stringify(parsed, null, op === "minify" ? 0 : 2);
      return ok(out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) + "\n…[truncated]" : out);
    } catch (err) {
      return fail(`json_tool error: ${err.message}`);
    }
  },
};
