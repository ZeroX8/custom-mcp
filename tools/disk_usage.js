import { z } from "zod";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "disk_usage",
  description:
    "Show filesystem usage for a path (via `df -h`). Defaults to / and /home (override with MCP_DISK_MOUNTS, comma-separated). Absolute paths may point anywhere; relative paths resolve against home.",
  inputSchema: z.object({
    path: z.string().optional().describe("Path or mount to inspect (omit for default mounts)"),
  }),
  handler: async ({ path: relPath }) => {
    const defaults = process.env.MCP_DISK_MOUNTS
      ? process.env.MCP_DISK_MOUNTS.split(",").map((m) => m.trim()).filter((m) => m && existsSync(m))
      : ["/", "/home"].filter((m) => existsSync(m));
    const targets = relPath ? [resolveSafePath(relPath)] : defaults;
    const lines = [];
    for (const t of targets) {
      const r = await new Promise((resolve) => {
        const child = spawn("df", ["-h", t]);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("error", (err) => resolve({ code: null, stdout, stderr: err.message }));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
      if (r.code === 0) lines.push(`$ df -h ${t}\n${r.stdout.trimEnd()}`);
      else lines.push(`$ df -h ${t}\nfailed: ${(r.stderr || r.stdout).trim()}`);
    }
    if (!lines.length) return fail("disk_usage: no targets");
    return ok(lines.join("\n\n"));
  },
};
