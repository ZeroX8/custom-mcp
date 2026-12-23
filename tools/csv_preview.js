import { z } from "zod";
import fs from "node:fs/promises";
import { resolveSafePath, ok, fail } from "./_lib.js";

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

export default {
  name: "csv_preview",
  description:
    "Parse a CSV file (comma-separated, RFC-style quoted fields) and show the column headers, total row count, and the first N rows as objects. Read-only.",
  inputSchema: z.object({
    path: z.string().describe("CSV file path"),
    rows: z.number().int().min(1).max(200).optional().describe("Rows to preview (default 10)"),
    offset: z.number().int().min(0).max(1_000_000).optional().describe("Row offset to start at (default 0)"),
  }),
  handler: async ({ path: relPath, rows, offset }) => {
    try {
      const abs = resolveSafePath(relPath);
      const text = await fs.readFile(abs, "utf8");
      const all = parseCsv(text);
      if (!all.length) return ok("CSV is empty.");
      const headers = all[0];
      const dataRows = all.slice(1);
      const start = offset ?? 0;
      const slice = dataRows.slice(start, start + (rows ?? 10));
      const objects = slice.map((r) => {
        const obj = {};
        headers.forEach((h, i) => (obj[h] = r[i] ?? ""));
        return obj;
      });
      const lines = [
        `File: ${abs}`,
        `Columns (${headers.length}): ${headers.join(", ")}`,
        `Data rows: ${dataRows.length}`,
        `Previewing rows ${start + 1}-${start + slice.length}:`,
        JSON.stringify(objects, null, 2),
      ];
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`csv_preview error: ${err.message}`);
    }
  },
};
