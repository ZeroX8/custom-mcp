import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "journal_tail",
  description:
    "Read recent systemd --user journal lines for one unit (`journalctl --user -u <unit> -n <lines>`), optionally filtered by substring.",
  inputSchema: z.object({
    unit: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9@_.:\\/-]+$/, "invalid unit name")
      .describe("Unit name, e.g. mcp-memory.service"),
    lines: z.number().int().min(1).max(1000).optional().describe("Lines to fetch (default 50)"),
    filter: z.string().max(200).optional().describe("Only keep lines containing this text"),
  }),
  handler: async ({ unit, lines, filter }) =>
    new Promise((resolve) => {
      const n = lines ?? 50;
      const args = ["--user", "-u", unit, "-n", String(n), "--no-pager", "-o", "short-iso"];
      const child = spawn("journalctl", args);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => resolve(fail(`journal_tail failed: ${err.message}`)));
      child.on("close", (code) => {
        let out = (stdout || stderr).trimEnd();
        if (code !== 0 && !stdout.trim())
          return resolve(fail(`journal_tail failed: ${(stderr || "no output").trim().slice(0, 1000)}`));
        if (filter) out = out.split("\n").filter((l) => l.includes(filter)).join("\n");
        resolve(ok(out || `(no journal lines for ${unit})`));
      });
    }),
};
