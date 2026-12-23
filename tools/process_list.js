import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "process_list",
  description:
    "List processes (via `ps`, sorted by CPU by default) with optional substring filter on the command/user and a result cap.",
  inputSchema: z.object({
    filter: z.string().max(200).optional().describe("Only keep lines containing this substring"),
    sort: z.enum(["cpu", "mem", "pid"]).optional().describe("Sort column (default cpu)"),
    limit: z.number().int().min(1).max(500).optional().describe("Max lines (default 50)"),
  }),
  handler: async ({ filter, sort, limit }) =>
    new Promise((resolve) => {
      const order = sort === "mem" ? "-%mem" : sort === "pid" ? "pid" : "-%cpu";
      const args = ["-eo", "pid,ppid,user,%cpu,%mem,rss,etime,args", `--sort=${order}`];
      const child = spawn("ps", args);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => resolve(fail(`process_list failed: ${err.message}`)));
      child.on("close", (code) => {
        if (code !== 0) return resolve(fail(`process_list failed: ${(stderr || stdout).trim()}`));
        const lines = stdout.trimEnd().split("\n");
        const header = lines[0];
        let body = lines.slice(1);
        if (filter) body = body.filter((l) => l.includes(filter));
        const cap = limit ?? 50;
        const truncated = body.length > cap;
        body = body.slice(0, cap);
        resolve(ok([header, ...body].join("\n") + (truncated ? `\n... (truncated to ${cap})` : "")));
      });
    }),
};
