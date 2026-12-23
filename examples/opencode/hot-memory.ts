// Injects the MCP-managed hot memory profile into every model request.
// Profile file: $MCP_MEMORY_DIR/hot_profile.md (default ~/.local/share/mcp-memory/hot_profile.md).
// Managed via MCP tools memory_hot_get / memory_hot_set / memory_hot_append etc.
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"

function hotProfilePath(): string {
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  const dir = process.env.MCP_MEMORY_DIR || join(dataHome, "mcp-memory")
  return join(dir, "hot_profile.md")
}

export default Plugin.define({
  id: "hot-memory",
  async setup(ctx) {
    await ctx.session.hook("context", async (event) => {
      try {
        const text = (await readFile(hotProfilePath(), "utf8")).trim()
        if (!text) return
        event.system.push({
          type: "text",
          text:
            `\n--- HOT MEMORY (MCP-managed profile: ~/.local/share/mcp-memory/hot_profile.md; ` +
            `update via memory_hot_set / memory_hot_append, inspect via memory_hot_get) ---\n` +
            `${text}\n` +
            `--- END HOT MEMORY ---`,
        })
      } catch {
        // Missing/unreadable profile: skip injection silently.
      }
    })
  },
})
