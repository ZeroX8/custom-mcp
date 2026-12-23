import { z } from "zod";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

const TIMEOUT_MS = 15_000;

export default {
  name: "trash_file",
  description:
    "Move a file or directory to the desktop trash via `gio trash` instead of permanently deleting it (safer alternative to delete_file). Absolute paths may point anywhere; relative paths resolve against home. Works on user mounts (e.g. /home) but not system internal mounts (e.g. /tmp). Trashed files stay on disk until the trash is emptied.",
  inputSchema: z.object({
    path: z.string().describe("File or directory path to trash"),
  }),
  handler: async ({ path: relPath }) =>
    new Promise((resolve) => {
      (async () => {
        const abs = resolveSafePath(relPath);
        try {
          await fs.lstat(abs);
        } catch (err) {
          if (err.code === "ENOENT")
            return resolve(fail(`Path not found: ${abs}`));
          return resolve(fail(`Error accessing ${abs}: ${err.message}`));
        }
        const child = spawn("gio", ["trash", abs]);
        let stderr = "";
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, TIMEOUT_MS);
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("error", (err) => {
          clearTimeout(timer);
          resolve(fail(`trash_file failed to start gio: ${err.message}`));
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (timedOut) return resolve(fail(`trash_file timed out after ${TIMEOUT_MS / 1000}s`));
          if (code !== 0)
            return resolve(fail(`trash_file failed (exit ${code}): ${stderr.trim() || "unknown error"}`));
          resolve(ok(`Trashed ${abs} (recover with: gio trash --list / --restore)`));
        });
      })();
    }),
};
