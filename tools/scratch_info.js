import { z } from "zod";
import fs from "node:fs/promises";
import { ok, fail } from "./_lib.js";
import { resolveScratch, SCOPE_SCHEMA, WORKSPACE_SCHEMA } from "./_scratch.js";

async function describe(abs) {
  try {
    const st = await fs.stat(abs);
    return `${abs} — exists, ${st.size} bytes, modified ${st.mtime.toISOString()}`;
  } catch (err) {
    if (err.code === "ENOENT") return `${abs} — does not exist`;
    return `${abs} — error: ${err.message}`;
  }
}

export default {
  name: "scratch_info",
  description:
    "Show scratch pad file info (path, existence, size, mtime). With scope, reports that pad; without scope, reports both local (per-workspace) and global pads.",
  inputSchema: z.object({
    scope: SCOPE_SCHEMA(z),
    workspace: WORKSPACE_SCHEMA(z),
  }),
  handler: async ({ scope, workspace }, ctx) => {
    try {
      if (scope === "local" || scope === "global") {
        const abs = await resolveScratch(scope, workspace, ctx);
        return ok(`[${scope}] ${await describe(abs)}`);
      }
      const local = await resolveScratch("local", workspace, ctx);
      const global = await resolveScratch("global", workspace, ctx);
      return ok(`[local] ${await describe(local)}\n[global] ${await describe(global)}`);
    } catch (err) {
      return fail(`scratch_info error: ${err.message}`);
    }
  },
};
