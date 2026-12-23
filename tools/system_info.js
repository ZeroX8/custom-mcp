import { z } from "zod";
import os from "node:os";
import fs from "node:fs/promises";
import { ok, fail } from "./_lib.js";

function human(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = Number(bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function humanUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return [d ? `${d}d` : "", h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

export default {
  name: "system_info",
  description:
    "Read-only snapshot of this machine: hostname, OS/kernel/arch, uptime, load average, CPU model/count, memory usage, non-internal network interfaces, and disk usage for / and /home (override with MCP_DISK_MOUNTS, comma-separated).",
  inputSchema: z.object({}),
  handler: async () => {
    try {
      const cpus = os.cpus();
      const total = os.totalmem();
      const free = os.freemem();
      const lines = [
        `Host: ${os.hostname()}`,
        `OS: ${os.platform()} ${os.release()} (${os.arch()})`,
        `Uptime: ${humanUptime(os.uptime())}`,
        `Load: ${os.loadavg().map((n) => n.toFixed(2)).join("  ")} (1m 5m 15m)`,
        `CPU: ${cpus.length} × ${cpus[0]?.model?.trim() ?? "unknown"}`,
        `Memory: ${human(total - free)} used / ${human(total)} total (${human(free)} free)`,
        "Interfaces:",
      ];
      const ifaces = os.networkInterfaces();
      for (const [name, addrs] of Object.entries(ifaces)) {
        for (const a of addrs ?? []) {
          if (a.internal) continue;
          lines.push(`  ${name}: ${a.family} ${a.address}/${a.cidr ?? ""}`.replace(/\/$/, ""));
        }
      }
      lines.push("Disks:");
      const configured = process.env.MCP_DISK_MOUNTS
        ? process.env.MCP_DISK_MOUNTS.split(",").map((m) => m.trim()).filter(Boolean)
        : ["/", "/home"];
      for (const mount of configured) {
        try {
          const st = await fs.statfs(mount);
          const size = st.blocks * st.bsize;
          const avail = st.bavail * st.bsize;
          const used = size - st.bfree * st.bsize;
          const pct = size ? ((used / size) * 100).toFixed(0) : "0";
          lines.push(
            `  ${mount}: ${human(used)} used / ${human(size)} total, ${human(avail)} available (${pct}%)`
          );
        } catch {
          // mount not present on this machine
        }
      }
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`system_info failed: ${err.message}`);
    }
  },
};
