import { z } from "zod";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail, BASE_DIR } from "./_lib.js";

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 60_000;
const MAX_LINE_CHARS = 1_000;

export default {
  name: "grep_files",
  description:
    "Search file contents with ripgrep and return matching lines as `path:line:text`. Respects .gitignore and skips hidden/binary files by default. Absolute paths may point anywhere; relative paths resolve against home.",
  inputSchema: z.object({
    pattern: z.string().min(1).max(1000).describe("Regex (or literal text if literal=true) to search for"),
    path: z
      .string()
      .optional()
      .describe("File or directory to search (default: home base directory)"),
    include: z
      .string()
      .optional()
      .describe('Optional file glob filter, e.g. "*.ts" or "*.{js,ts,cjs}"'),
    caseSensitive: z
      .boolean()
      .optional()
      .describe("Case-sensitive match (default true)"),
    literal: z
      .boolean()
      .optional()
      .describe("Treat pattern as literal text instead of regex (default false)"),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Max matching lines to return (default 100)"),
  }),
  handler: async ({ pattern, path: relPath, include, caseSensitive, literal, maxResults }) =>
    new Promise((resolve) => {
      const limit = maxResults ?? 100;
      const target = resolveSafePath(relPath ?? ".");
      const args = ["-n", "--no-heading", "--color=never", "--with-filename"];
      if (literal) args.push("-F");
      if (caseSensitive === false) args.push("-i");
      if (include) args.push("-g", include);
      args.push("-e", pattern, "--", target);

      const child = spawn("rg", args, { cwd: BASE_DIR });
      const lines = [];
      let stderr = "";
      let stdoutBuf = "";
      let truncated = false;
      let killedForLimit = false;
      let timedOut = false;
      let outputChars = 0;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, TIMEOUT_MS);

      const takeLine = (raw) => {
        if (lines.length >= limit) {
          truncated = true;
          if (!killedForLimit) {
            killedForLimit = true;
            try {
              child.kill("SIGTERM");
            } catch {}
          }
          return;
        }
        const line =
          raw.length > MAX_LINE_CHARS ? raw.slice(0, MAX_LINE_CHARS) + "…[clipped]" : raw;
        if (outputChars + line.length > MAX_OUTPUT_CHARS) {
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
        stdoutBuf += chunk.toString();
        let idx;
        while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          takeLine(line);
        }
      });
      child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

      child.on("error", (err) => {
        clearTimeout(timer);
        resolve(fail(`grep_files failed to start rg: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (stdoutBuf && !truncated) takeLine(stdoutBuf);
        if (timedOut) {
          return resolve(
            ok(
              `grep_files timed out after ${TIMEOUT_MS / 1000}s` +
                (lines.length ? ` (partial: ${lines.length} matches)\n` + lines.join("\n") : "")
            )
          );
        }
        if (killedForLimit) {
          // We stopped rg ourselves; treat as success with the capped output.
        } else if (code === 1 && !stderr.trim()) {
          return resolve(ok("No matches."));
        } else if (code !== 0 && stderr.trim()) {
          return resolve(fail(`grep_files failed: ${stderr.trim().slice(0, 1000)}`));
        }
        const header =
          `grep_files ${JSON.stringify(pattern)} in ${target}: ` +
          (lines.length === 0 ? "no matches" : `${lines.length} match(es)`) +
          (truncated ? " (truncated)" : "");
        resolve(ok(header + (lines.length ? "\n" + lines.join("\n") : "")));
      });
    }),
};
