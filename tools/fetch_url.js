import { z } from "zod";
import { fetchUrlText, htmlToText, ok, fail, DEFAULT_MAX_CHARS } from "./_lib.js";

export default {
  name: "fetch_url",
  description:
    "Fetch a URL and return its contents as readable text. HTML is converted to plain text; JSON is returned raw.",
  inputSchema: z.object({
    url: z.string().url().describe("The full URL to fetch (http or https)"),
    maxChars: z
      .number()
      .int()
      .min(0)
      .max(200_000)
      .optional()
      .describe(`Maximum number of characters to return (default ${DEFAULT_MAX_CHARS})`),
    include_headers: z
      .boolean()
      .optional()
      .describe("Include HTTP status and response headers in the output (default false)"),
  }),
  handler: async ({ url, maxChars, include_headers }) => {
    const limit = maxChars ?? DEFAULT_MAX_CHARS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      const contentType = res.headers.get("content-type") ?? "";
      const raw = await res.text();
      const isHtml = /text\/html|application\/xhtml/i.test(contentType);
      const body = isHtml ? htmlToText(raw) : raw;
      const truncated = body.length > limit;
      const headerLines = [
        url,
        `HTTP ${res.status} ${res.statusText}`,
        `Content-Type: ${contentType || "unknown"}`,
      ];
      if (include_headers) {
        for (const [k, v] of res.headers) headerLines.push(`${k}: ${v}`);
      }
      return ok(
        headerLines.join("\n") +
          "\n" +
          (truncated ? `[TRUNCATED to ${limit} chars]\n\n` : "\n") +
          body.slice(0, limit)
      );
    } catch (err) {
      const msg = err.name === "AbortError" ? "timed out after 15s" : err.message;
      return fail(`Error fetching ${url}: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  },
};
