import { z } from "zod";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

export default {
  name: "open_path",
  description:
    "Open a file, directory, or http(s) URL with the desktop default handler via xdg-open. Launches an external application; returns promptly.",
  inputSchema: z.object({
    target: z.string().min(1).max(2000).describe("http(s) URL or local file/directory path"),
  }),
  handler: async ({ target }) => {
    let arg = target;
    if (!/^https?:\/\//i.test(target)) {
      arg = resolveSafePath(target);
      try {
        await fs.stat(arg);
      } catch (err) {
        return fail(`Path not found: ${arg} (${err.message})`);
      }
    }
    return await new Promise((resolve) => {
      const child = spawn("xdg-open", [arg], { stdio: "ignore" });
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.unref();
        finish(ok(`Launched xdg-open ${arg} (still running detached)`));
      }, 3000);
      child.on("error", (err) =>
        finish(fail(`open_path failed to start xdg-open: ${err.message}`))
      );
      child.on("close", (code) => {
        if (code === 0) finish(ok(`Opened ${arg}`));
        else finish(fail(`xdg-open failed (exit ${code}) for ${arg}`));
      });
    });
  },
};
