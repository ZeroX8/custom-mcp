import { z } from "zod";
import { fetchUrlText, htmlToText, ok, fail } from "./_lib.js";

export default {
  name: "web_search",
  description:
    "Search the web and return a list of results with title, URL, and snippet.",
  inputSchema: z.object({
    query: z.string().describe("The search query"),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Maximum number of results to return (default 8)"),
    site: z
      .string()
      .max(200)
      .optional()
      .describe("Restrict results to this domain (appends site:domain to the query)"),
    freshness: z
      .enum(["day", "week", "month", "year"])
      .optional()
      .describe("Recency filter (day/week/month/year); support depends on DuckDuckGo HTML"),
  }),
  handler: async ({ query, maxResults, site, freshness }) => {
    const limit = maxResults ?? 8;
    try {
      const q = site ? `${query} site:${site}` : query;
      const dfParam = freshness
        ? { day: "d", week: "w", month: "m", year: "y" }[freshness]
        : "";
      const searchUrl =
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}` +
        (dfParam ? `&df=${dfParam}` : "");
      const { text } = await fetchUrlText(searchUrl);

      const itemRe =
        /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snippetRe = /result__snippet["'][^>]*>([\s\S]*?)<\/a>/gi;

      const links = [];
      const snippets = [];
      let m;
      while ((m = itemRe.exec(text)))
        links.push({ url: m[1], title: htmlToText(m[2]) });
      while ((m = snippetRe.exec(text))) snippets.push(htmlToText(m[1]));

      const results = links.slice(0, limit).map((l, i) => {
        let finalUrl = l.url;
        const uddg = /uddg=([^&]+)/.exec(l.url);
        if (uddg) finalUrl = decodeURIComponent(uddg[1]);
        else if (finalUrl.startsWith("//")) finalUrl = `https:${finalUrl}`;
        return { title: l.title, url: finalUrl, snippet: snippets[i] ?? "" };
      });

      if (results.length === 0) return ok(`No results found for: ${query}`);

      const lines = results.map((r, i) => {
        const parts = [`${i + 1}. ${r.title}`, `   URL: ${r.url}`];
        if (r.snippet) parts.push(`   Snippet: ${r.snippet}`);
        return parts.join("\n");
      });
      return ok(lines.join("\n\n"));
    } catch (err) {
      return fail(`Search failed for "${query}": ${err.message}`);
    }
  },
};
