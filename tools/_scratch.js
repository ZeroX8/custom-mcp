// Shared helpers for the scratch_* tools (loader ignores files starting with _).
import os from "node:os";
import path from "node:path";
import { BASE_DIR, resolveSafePath } from "./_lib.js";

export const SCRATCH_FILE = "scratch.md";
export const LOCAL_SCRATCH_DIR = ".scratch";
const GLOBAL_SCRATCH_DIR =
  process.env.SCRATCH_GLOBAL_DIR ||
  path.join(
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
    "scratch"
  );

/** Resolve a scratch pad path for `scope` (local = per-workspace, global). */
export async function resolveScratch(scope = "local", workspace, ctx) {
  if (scope === "global") return path.join(GLOBAL_SCRATCH_DIR, SCRATCH_FILE);
  let ws = workspace;
  if (!ws && ctx?.clientWorkspace) ws = await ctx.clientWorkspace();
  if (!ws) ws = BASE_DIR;
  return path.join(resolveSafePath(ws), LOCAL_SCRATCH_DIR, SCRATCH_FILE);
}

export const SCOPE_SCHEMA = (z) =>
  z
    .enum(["local", "global"])
    .optional()
    .describe(
      "local = per-workspace <workspace>/.scratch/scratch.md (default); " +
        "global = ~/.local/share/scratch/scratch.md"
    );

export const WORKSPACE_SCHEMA = (z) =>
  z
    .string()
    .optional()
    .describe(
      "Workspace directory for local scope (pass your current working directory; " +
        "absolute or relative to home). Ignored for global scope. Defaults to the " +
        "client's MCP root if available, else home."
    );
