import { z } from "zod";
import { fetchUrlText, htmlToText, ok, fail } from "./_lib.js";

function clean(s) {
  if (!s) return "";
  const unwrapped = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return htmlToText(unwrapped).replace(/\s+/g, " ").trim();
}

function firstTag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
    const m = re.exec(block);
    if (m) return m[1];
  }
  return "";
}

export default {
  name: "rss_fetch",
  description:
    "Fetch and parse an RSS 2.0 or Atom feed URL into a readable list of entries (title, link, date, summary snippet), limited to N items.",
  inputSchema: z.object({
    url: z.string().url().describe("Feed URL (RSS or Atom)"),
    limit: z.number().int().min(1).max(50).optional().describe("Max entries (default 15)"),
  }),
  handler: async ({ url, limit }) => {
    try {
      const { text } = await fetchUrlText(url);
      const rawItems = [
        ...(text.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? []).map((b) => ({ kind: "rss", b })),
        ...(text.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? []).map((b) => ({ kind: "atom", b })),
      ];
      if (!rawItems.length) return ok(`No RSS/Atom entries found at ${url}`);
      const items = rawItems.slice(0, limit ?? 15).map(({ kind, b }) => {
        const title = clean(firstTag(b, ["title"])) || "(untitled)";
        let link = "";
        if (kind === "rss") link = clean(firstTag(b, ["link"]));
        if (!link) {
          const lm = /<link[^>]*href=["']([^"']+)["']/i.exec(b);
          if (lm) link = lm[1];
        }
        if (!link) link = clean(firstTag(b, ["guid", "id"]));
        const date = clean(firstTag(b, ["pubDate", "published", "updated", "dc:date"]));
        const summaryRaw = firstTag(b, ["description", "summary", "content:encoded", "content"]);
        let summary = clean(summaryRaw);
        if (summary.length > 300) summary = summary.slice(0, 300) + "…";
        return { title, link, date, summary };
      });
      const lines = items.map((it, i) => {
        const parts = [`${i + 1}. ${it.title}`];
        if (it.link) parts.push(`   Link: ${it.link}`);
        if (it.date) parts.push(`   Date: ${it.date}`);
        if (it.summary) parts.push(`   ${it.summary}`);
        return parts.join("\n");
      });
      return ok(`Feed ${url} — ${items.length} entry(ies)\n\n` + lines.join("\n\n"));
    } catch (err) {
      return fail(`rss_fetch failed for ${url}: ${err.message}`);
    }
  },
};
