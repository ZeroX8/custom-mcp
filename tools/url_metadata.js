import { z } from "zod";
import { ok, fail } from "./_lib.js";

const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

export default {
  name: "url_metadata",
  description:
    "Inspect a URL without returning its body: follows redirects manually and reports the status code and key headers for each hop (content-type, content-length, last-modified, etag, location) plus the final URL. Uses GET and cancels the body once headers arrive.",
  inputSchema: z.object({
    url: z.string().url().describe("HTTP(S) URL to inspect"),
  }),
  handler: async ({ url }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      let current = url;
      const hops = [];
      for (let i = 0; i <= MAX_REDIRECTS; i++) {
        const res = await fetch(current, { redirect: "manual", signal: controller.signal });
        const interesting = {};
        for (const h of ["content-type", "content-length", "last-modified", "etag", "location", "server"]) {
          const v = res.headers.get(h);
          if (v) interesting[h] = v;
        }
        hops.push({ url: current, status: res.status, statusText: res.statusText, headers: interesting });
        try {
          await res.body?.cancel();
        } catch {}
        const loc = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && loc) {
          if (i === MAX_REDIRECTS) return fail(`url_metadata: too many redirects for ${url}`);
          current = new URL(loc, current).toString();
          continue;
        }
        break;
      }
      const lines = hops.map(
        (h, i) =>
          `[${i + 1}] ${h.status} ${h.statusText} ${h.url}\n` +
          Object.entries(h.headers).map(([k, v]) => `    ${k}: ${v}`).join("\n")
      );
      return ok(`Final URL: ${hops[hops.length - 1].url}\n` + lines.join("\n"));
    } catch (err) {
      if (err.name === "AbortError")
        return fail(`url_metadata timed out after ${TIMEOUT_MS / 1000}s for ${url}`);
      return fail(`url_metadata failed for ${url}: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  },
};
