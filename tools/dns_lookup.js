import { z } from "zod";
import dns from "node:dns/promises";
import net from "node:net";
import { ok, fail } from "./_lib.js";

const TYPES = ["A", "AAAA", "MX", "TXT", "CNAME", "NS", "PTR"];

export default {
  name: "dns_lookup",
  description:
    "Resolve DNS records for a hostname: A (default), AAAA, MX, TXT, CNAME, NS, or PTR (reverse lookup for an IP address).",
  inputSchema: z.object({
    hostname: z.string().min(1).max(300).describe("Hostname to resolve (or IP for PTR)"),
    type: z.enum(TYPES).optional().describe("Record type (default A)"),
  }),
  handler: async ({ hostname, type }) => {
    const t = type ?? "A";
    try {
      let result;
      if (t === "A") result = await dns.resolve4(hostname);
      else if (t === "AAAA") result = await dns.resolve6(hostname);
      else if (t === "MX") result = await dns.resolveMx(hostname);
      else if (t === "TXT") result = await dns.resolveTxt(hostname);
      else if (t === "CNAME") result = await dns.resolveCname(hostname);
      else if (t === "NS") result = await dns.resolveNs(hostname);
      else {
        if (!net.isIP(hostname)) return fail("PTR lookup requires an IP address.");
        result = await dns.reverse(hostname);
      }
      return ok(`${hostname} ${t}:\n` + JSON.stringify(result, null, 2));
    } catch (err) {
      return fail(`dns_lookup ${t} ${hostname}: ${err.code || err.message}`);
    }
  },
};
