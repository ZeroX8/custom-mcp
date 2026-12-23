import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "clipboard_read",
  description:
    "Read text from the Wayland clipboard via wl-paste (requires wl-paste, which is not currently installed on this machine). Truncated to maxChars.",
  inputSchema: z.object({
    maxChars: z
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe("Maximum characters to return (default 100000)"),
  }),
  handler: async ({ maxChars }) => {
    return await new Promise((resolve) => {
      const child = spawn("wl-paste", ["--no-newline"]);
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(
          err.code === "ENOENT"
            ? fail("clipboard_read unavailable: wl-paste is not installed on this machine.")
            : fail(`clipboard_read failed: ${err.message}`)
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) return resolve(fail(`wl-paste failed (exit ${code}): ${stderr.trim()}`));
        const limit = maxChars ?? 100_000;
        resolve(ok(stdout.length > limit ? stdout.slice(0, limit) + "\n…[truncated]" : stdout));
      });
    });
  },
};
