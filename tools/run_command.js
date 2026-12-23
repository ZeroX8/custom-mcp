import { z } from "zod";
import { spawn } from "node:child_process";
import { ok, fail, BASE_DIR, resolveSafePath } from "./_lib.js";

const MAX_CAPTURE = 200_000;

function appendCapped(cur, chunk) {
  if (cur.length >= MAX_CAPTURE) return cur;
  const next = cur + chunk.toString();
  return next.length > MAX_CAPTURE
    ? next.slice(0, MAX_CAPTURE) + "\n…[output truncated]"
    : next;
}

function runShell(command, timeoutMs, { cwd, env, stdin }) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn("/bin/sh", ["-c", command], {
      cwd,
      env: { ...process.env, ...(env ?? {}) },
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout = appendCapped(stdout, d)));
    child.stderr.on("data", (d) => (stderr = appendCapped(stderr, d)));
    child.stdin.on("error", () => {}); // child may exit before reading stdin
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: err.message, code: null, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, timedOut });
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

export default {
  name: "run_command",
  description:
    `Execute a shell command (via /bin/sh -c). Supports optional cwd (default ${BASE_DIR}), extra env vars, and stdin text. Returns stdout, stderr, and exit code. Long-running commands are killed after the timeout.`,
  inputSchema: z.object({
    command: z.string().describe("The shell command to execute"),
    timeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .optional()
      .describe("Timeout in milliseconds (default 30000)"),
    cwd: z
      .string()
      .optional()
      .describe("Working directory (absolute or relative to home; default home)"),
    env: z
      .record(z.string())
      .optional()
      .describe("Extra environment variables merged over the server's environment"),
    stdin: z
      .string()
      .max(100_000)
      .optional()
      .describe("Text piped to the command's stdin (stdin is closed if omitted)"),
  }),
  handler: async ({ command, timeoutMs, cwd, env, stdin }) => {
    try {
      const workdir = cwd ? resolveSafePath(cwd) : BASE_DIR;
      const { stdout, stderr, code, timedOut } = await runShell(
        command,
        timeoutMs ?? 30_000,
        { cwd: workdir, env, stdin }
      );
      const lines = [
        `$ ${command}`,
        `cwd: ${workdir}`,
        `exit code: ${code}${timedOut ? " (TIMED OUT)" : ""}`,
      ];
      if (stdout) lines.push(`--- stdout ---\n${stdout.trimEnd()}`);
      if (stderr) lines.push(`--- stderr ---\n${stderr.trimEnd()}`);
      if (!stdout && !stderr) lines.push("(no output)");
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        isError: code !== 0 || timedOut ? true : false,
      };
    } catch (err) {
      return fail(`Error running command: ${err.message}`);
    }
  },
};
