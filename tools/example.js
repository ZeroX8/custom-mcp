// Example hot-reloadable tool.
// Each .js file in this directory exports ONE tool as its default export:
//   { name, description, inputSchema, handler }
// Add / edit / delete files here and the server picks them up automatically -
// the client is notified to re-list tools. No restart required.
import { z } from "zod";

export default {
  name: "current_time",
  description: "Return the current UTC timestamp.",
  inputSchema: z.object({
    format: z
      .string()
      .optional()
      .describe('Output format: "iso" (default) or "unix"'),
  }),
  handler: async ({ format }) => {
    const value =
      format === "unix" ? Math.floor(Date.now() / 1000) : new Date().toISOString();
    return { content: [{ type: "text", text: String(value) }] };
  },
};
