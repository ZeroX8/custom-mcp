import { z } from "zod";
import { ok } from "./_lib.js";

// Demo tool left for manual testing. Safe to delete this file anytime.
export default {
  name: "ping",
  description: "Hot-reload test tool - returns pong",
  inputSchema: z.object({}),
  handler: () => ok("pong (hot-reloaded at runtime, no restart)"),
};
