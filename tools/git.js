import { z } from "zod";
import { spawn } from "node:child_process";
import { resolveSafePath, ok, fail } from "./_lib.js";

const ACTIONS = ["status", "diff", "log", "show", "branch", "add", "commit", "stash_list", "blame"];
const MAX_CHARS = 60_000;
const REF_RE = /^[A-Za-z0-9._/~^@{}=+-]+$/;

function runGit(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function cap(text) {
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + "\n…[output truncated]" : text;
}

export default {
  name: "git",
  description:
    "Run common git commands in a repo directory without a shell: status, diff (unstaged/staged/ref), log (oneline), show, branch, add, commit, stash_list, blame. Supports files/pathspecs, optional ref, staged diff, commit message, and log limit. Write actions (add/commit) are explicit.",
  inputSchema: z.object({
    action: z.enum(ACTIONS).describe("Git action"),
    path: z.string().optional().describe("Repository/working directory (default: home base directory)"),
    ref: z.string().max(300).optional().describe("Ref/branch/commit for diff/show/blame/log"),
    staged: z.boolean().optional().describe("For diff: show staged/--cached changes"),
    message: z.string().max(4000).optional().describe("Commit message (required for commit)"),
    files: z.array(z.string().max(1000)).max(100).optional().describe("Pathspecs for add/commit/diff/blame"),
    limit: z.number().int().min(1).max(500).optional().describe("For log: number of commits (default 20)"),
  }),
  handler: async ({ action, path: relPath, ref, staged, message, files, limit }) => {
    const cwd = resolveSafePath(relPath ?? ".");
    const paths = files ?? [];
    if (ref !== undefined && (ref.startsWith("-") || !REF_RE.test(ref)))
      return fail(`Invalid ref: ${ref}`);
    let args;
    if (action === "status") args = ["status", "--short", "--branch"];
    else if (action === "diff") {
      args = ["diff"];
      if (staged) args.push("--cached");
      if (ref !== undefined) args.push(ref);
      if (paths.length) args.push("--", ...paths);
    } else if (action === "log") {
      args = ["log", "-n", String(limit ?? 20), "--oneline", "--decorate"];
      if (ref !== undefined) args.push(ref);
    } else if (action === "show") {
      args = ["show", ref ?? "HEAD"];
    } else if (action === "branch") {
      args = ["branch", "-a", "-v"];
    } else if (action === "stash_list") {
      args = ["stash", "list"];
    } else if (action === "blame") {
      if (paths.length !== 1) return fail("blame requires exactly one path in files.");
      args = ["blame"];
      if (ref !== undefined) args.push(ref);
      args.push("--", paths[0]);
    } else if (action === "add") {
      if (!paths.length) return fail("git add requires at least one path in files.");
      args = ["add", "--", ...paths];
    } else if (action === "commit") {
      if (!message) return fail("git commit requires message.");
      args = ["commit", "-m", message];
      if (paths.length) args.push("--", ...paths);
    } else {
      return fail(`Unknown git action: ${action}`);
    }
    const r = await runGit(args, cwd);
    const header = `$ git ${args.join(" ")}\n(directory: ${cwd})`;
    const out = cap((r.stdout || "").trimEnd());
    const err = cap((r.stderr || "").trimEnd());
    if (r.code !== 0) {
      return fail(
        `${header}\nexit code: ${r.code}\n` +
          (out ? `--- stdout ---\n${out}\n` : "") +
          (err ? `--- stderr ---\n${err}` : "(no output)")
      );
    }
    return ok(header + "\n" + (out || "(no output)") + (err ? `\n--- stderr ---\n${err}` : ""));
  },
};
