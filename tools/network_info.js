import { z } from "zod";
import os from "node:os";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => resolve({ code: null, stdout, stderr: err.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export default {
  name: "network_info",
  description:
    "Read-only network snapshot: interfaces (address/CIDR/MAC/family), default routes (`ip route show default`), and nameservers from /etc/resolv.conf.",
  inputSchema: z.object({}),
  handler: async () => {
    try {
      const lines = ["Interfaces:"];
      for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
        for (const a of addrs ?? []) {
          const cidr = a.cidr ? `/${a.cidr.split("/")[1]}` : "";
          lines.push(
            `  ${name}: ${a.family} ${a.address}${cidr}${a.internal ? " (internal)" : ""}` +
              (a.mac && a.mac !== "00:00:00:00:00:00" ? ` mac ${a.mac}` : "")
          );
        }
      }
      const route = await run("ip", ["route", "show", "default"]);
      if (route.code === 0) {
        lines.push("Default routes:");
        lines.push(route.stdout.trim() ? route.stdout.trim().split("\n").map((l) => "  " + l).join("\n") : "  (none)");
      }
      try {
        const resolv = await fs.readFile("/etc/resolv.conf", "utf8");
        const ns = resolv.split("\n").filter((l) => /^\s*nameserver\s+/.test(l)).map((l) => l.trim());
        lines.push("Nameservers:");
        lines.push(ns.length ? ns.map((l) => "  " + l).join("\n") : "  (none)");
      } catch {
        // resolv.conf unreadable
      }
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`network_info failed: ${err.message}`);
    }
  },
};
