import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "clipboard_write",
  description:
    "Copy text to the Wayland clipboard via wl-copy (overwrites the user's clipboard — use sparingly).",
  inputSchema: z.object({
    text: z.string().max(1_000_000).describe("Text to place on the clipboard"),
  }),
  handler: async ({ text }) => {
    return await new Promise((resolve) => {
      const child = spawn("wl-copy");
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(fail(`clipboard_write failed to start wl-copy: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) return resolve(fail(`wl-copy failed (exit ${code}): ${stderr.trim()}`));
        resolve(ok(`Copied ${text.length} chars to clipboard`));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(text);
    });
  },
};
