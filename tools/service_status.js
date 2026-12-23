import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "service_status",
  description:
    "Query a systemd --user unit's status (read-only): action status (default), is-active, is-enabled, or show. Does not start/stop/restart units.",
  inputSchema: z.object({
    unit: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9@_.:-]+$/, "invalid unit name")
      .describe("Unit name, e.g. mcp-memory.service"),
    action: z
      .enum(["status", "is-active", "is-enabled", "show"])
      .optional()
      .describe("Query action (default status)"),
  }),
  handler: async ({ unit, action }) =>
    new Promise((resolve) => {
      const act = action ?? "status";
      const args = ["--user", act, unit];
      if (act === "status") args.splice(1, 0, "--no-pager");
      const child = spawn("systemctl", args);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => resolve(fail(`service_status failed: ${err.message}`)));
      child.on("close", (code) => {
        const out = (stdout || stderr).trim();
        if (out.includes("Unit ") && out.includes(" could not be found"))
          return resolve(fail(`service_status: ${unit} not found`));
        resolve(ok(out + (code ? `\n(exit ${code})` : "")));
      });
    }),
};
