import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "ping_host",
  description: "Send ICMP echo requests (via `ping -c N -W 2`) to a host and return the output.",
  inputSchema: z.object({
    host: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[A-Za-z0-9_.:-]+$/, "invalid host")
      .describe("Hostname or IP to ping"),
    count: z.number().int().min(1).max(10).optional().describe("Packets to send (default 3)"),
  }),
  handler: async ({ host, count }) =>
    new Promise((resolve) => {
      const child = spawn("ping", ["-c", String(count ?? 3), "-W", "2", host]);
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(fail(`ping_host failed: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const out = (stdout + (stderr ? "\n" + stderr : "")).trim();
        if (code !== 0) return resolve(fail(`ping ${host} failed (exit ${code}):\n${out}`));
        resolve(ok(out));
      });
    }),
};
