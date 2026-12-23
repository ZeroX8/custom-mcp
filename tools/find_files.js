import { z } from "zod";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail, BASE_DIR } from "./_lib.js";

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 60_000;

export default {
  name: "find_files",
  description:
    'List file paths under a directory, optionally filtered by a glob (e.g. "*.ts" or "**/*.test.js"). Uses ripgrep --files so .gitignore is respected and hidden files are skipped unless hidden=true. Relative paths resolve against home.',
  inputSchema: z.object({
    pattern: z
      .string()
      .optional()
      .describe('Optional glob filter, e.g. "*.ts" or "**/*.tsx"'),
    path: z
      .string()
      .optional()
      .describe("Directory (or file) to search under (default: home base directory)"),
    hidden: z
      .boolean()
      .optional()
      .describe("Include hidden files/directories (default false)"),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .optional()
      .describe("Max file paths to return (default 200)"),
  }),
  handler: async ({ pattern, path: relPath, hidden, maxResults }) =>
    new Promise((resolve) => {
      const limit = maxResults ?? 200;
      const target = resolveSafePath(relPath ?? ".");
      const args = ["--files"];
      if (hidden) args.push("--hidden");
      if (pattern) args.push("-g", pattern);
      args.push(target);

      const child = spawn("rg", args, { cwd: BASE_DIR });
      const lines = [];
      let stderr = "";
      let buf = "";
      let truncated = false;
      let killedForLimit = false;
      let timedOut = false;
      let outputChars = 0;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, TIMEOUT_MS);

      const takeLine = (line) => {
        if (lines.length >= limit || outputChars + line.length > MAX_OUTPUT_CHARS) {
          truncated = true;
          if (!killedForLimit) {
            killedForLimit = true;
            try {
              child.kill("SIGTERM");
            } catch {}
          }
          return;
        }
        outputChars += line.length + 1;
        lines.push(line);
      };

      child.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        let idx;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          takeLine(line);
        }
      });
      child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(fail(`find_files failed to start rg: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (buf && !truncated) takeLine(buf);
        if (timedOut) {
          return resolve(ok(`find_files timed out after ${TIMEOUT_MS / 1000}s`));
        }
        if (!killedForLimit && code !== 0 && code !== 1 && stderr.trim()) {
          return resolve(fail(`find_files failed: ${stderr.trim().slice(0, 1000)}`));
        }
        const header =
          `find_files ${pattern ? JSON.stringify(pattern) + " " : ""}in ${target}: ` +
          `${lines.length} file(s)` +
          (truncated ? " (truncated)" : "");
        resolve(ok(header + (lines.length ? "\n" + lines.join("\n") : "")));
      });
    }),
};
