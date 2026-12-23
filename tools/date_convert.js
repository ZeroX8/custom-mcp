import { z } from "zod";
import { ok, fail } from "./_lib.js";

export default {
  name: "date_convert",
  description:
    "Parse a timestamp (ISO 8601 date/datetime, epoch seconds, or epoch milliseconds) and return ISO UTC, Unix seconds/ms, and local time. Omitting input uses now.",
  inputSchema: z.object({
    input: z.string().max(100).optional().describe("Timestamp text (default now)"),
  }),
  handler: async ({ input }) => {
    let date;
    if (input === undefined || input.trim() === "") {
      date = new Date();
    } else {
      const s = input.trim();
      if (/^-?\d+(\.\d+)?$/.test(s)) {
        const n = Number(s);
        date = new Date(Math.abs(n) >= 1e11 ? n : n * 1000);
      } else {
        date = new Date(s);
      }
    }
    if (Number.isNaN(date.getTime())) return fail(`Could not parse timestamp: ${input}`);
    const ms = date.getTime();
    const lines = [
      `ISO UTC: ${date.toISOString()}`,
      `UTC string: ${date.toUTCString()}`,
      `Local: ${date.toString()}`,
      `Unix seconds: ${Math.floor(ms / 1000)}`,
      `Unix milliseconds: ${ms}`,
    ];
    return ok(lines.join("\n"));
  },
};
