import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath, ok, fail } from "./_lib.js";

const TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

export default {
  name: "download_file",
  description:
    "Download a URL to a local file path (binary-safe). Creates parent directories; refuses to overwrite an existing file unless overwrite=true; enforces a timeout and maxBytes cap. Relative paths resolve against home.",
  inputSchema: z.object({
    url: z.string().url().describe("HTTP(S) URL to download"),
    path: z.string().describe("Destination file path (relative or absolute)"),
    overwrite: z
      .boolean()
      .optional()
      .describe("Replace an existing destination file (default false)"),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(500 * 1024 * 1024)
      .optional()
      .describe(`Maximum download size in bytes (default ${DEFAULT_MAX_BYTES})`),
  }),
  handler: async ({ url, path: relPath, overwrite, maxBytes }) => {
    const dest = resolveSafePath(relPath);
    const limit = maxBytes ?? DEFAULT_MAX_BYTES;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let tmp = null;
    try {
      if (!overwrite) {
        try {
          await fs.lstat(dest);
          return fail(`Destination ${dest} already exists. Pass overwrite=true to replace it.`);
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
      }
      const res = await fetch(url, { redirect: "follow", signal: controller.signal });
      if (!res.ok) return fail(`Download failed: HTTP ${res.status} ${res.statusText} for ${url}`);
      const declared = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(declared) && declared > limit)
        return fail(`Download refused: content-length ${declared} bytes exceeds maxBytes ${limit}.`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > limit)
        return fail(`Download refused: received ${buf.length} bytes, exceeds maxBytes ${limit}.`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      tmp = `${dest}.part-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, buf);
      await fs.rename(tmp, dest);
      tmp = null;
      return ok(`Downloaded ${url} -> ${dest} (${buf.length} bytes, HTTP ${res.status})`);
    } catch (err) {
      if (err.name === "AbortError")
        return fail(`download_file timed out after ${TIMEOUT_MS / 1000}s for ${url}`);
      return fail(`download_file failed for ${url}: ${err.message}`);
    } finally {
      clearTimeout(timer);
      if (tmp) await fs.rm(tmp, { force: true }).catch(() => {});
    }
  },
};
