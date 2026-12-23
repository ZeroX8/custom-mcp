import { z } from "zod";
import { resolveSafePath, ok, fail } from "./_lib.js";

const TIMEOUT_MS = 15_000;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

export default {
  name: "http_request",
  description:
    "Make an HTTP/HTTPS request with any method and optional headers/body; returns status, content-type, and the response body as text (JSON is pretty-printed). Unlike fetch_url this does not throw on 4xx/5xx, so error bodies are visible. Binary bodies are reported, not returned.",
  inputSchema: z.object({
    url: z.string().url().describe("Full HTTP(S) URL"),
    method: z.enum(METHODS).optional().describe("HTTP method (default GET)"),
    headers: z
      .record(z.string())
      .optional()
      .describe('Request headers, e.g. {"Authorization": "Bearer ..."}'),
    body: z
      .string()
      .max(100_000)
      .optional()
      .describe("Request body text (for POST/PUT/PATCH/DELETE)"),
    maxChars: z
      .number()
      .int()
      .min(0)
      .max(500_000)
      .optional()
      .describe("Max response body characters to return (default 20000)"),
    include_headers: z
      .boolean()
      .optional()
      .describe("Include the full response headers block (default false)"),
  }),
  handler: async ({ url, method, headers, body, maxChars, include_headers }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: method ?? "GET",
        headers: headers ?? {},
        body,
        signal: controller.signal,
        redirect: "follow",
      });
      const contentType = res.headers.get("content-type") ?? "";
      const buf = Buffer.from(await res.arrayBuffer());
      const headLines = [
        `HTTP ${res.status} ${res.statusText}`,
        `Content-Type: ${contentType || "(none)"}`,
        `Content-Length: ${buf.length}`,
      ];
      if (include_headers) {
        for (const [k, v] of res.headers) headLines.push(`${k}: ${v}`);
      }
      const head = headLines.join("\n");
      if (res.request?.method === "HEAD" || (method ?? "GET") === "HEAD") {
        return ok(head);
      }
      if (buf.includes(0)) {
        return ok(head + `\n\n[binary body omitted: ${buf.length} bytes]`);
      }
      let text = buf.toString("utf8");
      if (contentType.includes("json") || /^\s*[[{]/.test(text)) {
        try {
          text = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          // leave as-is when it is not valid JSON
        }
      }
      const limit = maxChars ?? 20_000;
      const truncated = text.length > limit;
      return ok(
        head +
          "\n\n" +
          (truncated ? `[TRUNCATED to ${limit} chars of ${text.length}]\n` : "") +
          text.slice(0, limit)
      );
    } catch (err) {
      if (err.name === "AbortError")
        return fail(`http_request timed out after ${TIMEOUT_MS / 1000}s for ${url}`);
      return fail(`http_request failed for ${url}: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  },
};
