import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "notify",
  description:
    "Send a desktop notification via notify-send (summary required, optional body and urgency). Useful for alerting when a long task finishes.",
  inputSchema: z.object({
    summary: z.string().min(1).max(200).describe("Notification title/summary"),
    body: z.string().max(2000).optional().describe("Notification body text"),
    urgency: z.enum(["low", "normal", "critical"]).optional().describe("Urgency (default normal)"),
  }),
  handler: async ({ summary, body, urgency }) => {
    return await new Promise((resolve) => {
      const args = ["-u", urgency ?? "normal", summary];
      if (body) args.push(body);
      const child = spawn("notify-send", args);
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(fail(`notify failed to start notify-send: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) return resolve(fail(`notify-send failed (exit ${code}): ${stderr.trim()}`));
        resolve(ok(`Sent desktop notification: ${summary}`));
      });
    });
  },
};
