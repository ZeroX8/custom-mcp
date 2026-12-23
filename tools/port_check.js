import { z } from "zod";
import net from "node:net";
import { spawn } from "node:child_process";
import { ok, fail } from "./_lib.js";

export default {
  name: "port_check",
  description:
    "Two modes: with `port`, probes TCP connectivity to host:port (default host 127.0.0.1) and reports open/closed/timeout; without `port`, lists listening TCP sockets (via `ss -ltnp`) optionally filtered by substring.",
  inputSchema: z.object({
    host: z.string().max(255).optional().describe("Host to probe (default 127.0.0.1)"),
    port: z.number().int().min(1).max(65535).optional().describe("TCP port to probe"),
    filter: z.string().max(200).optional().describe("Substring filter for the listening-socket listing"),
  }),
  handler: async ({ host, port, filter }) =>
    new Promise((resolve) => {
      if (port !== undefined) {
        const h = host ?? "127.0.0.1";
        const started = Date.now();
        const sock = net.connect({ host: h, port });
        let done = false;
        const finish = (msg) => {
          if (done) return;
          done = true;
          sock.destroy();
          resolve(ok(msg));
        };
        sock.setTimeout(3000);
        sock.on("connect", () => finish(`${h}:${port} is OPEN (${Date.now() - started}ms)`));
        sock.on("timeout", () => finish(`${h}:${port} TIMED OUT after 3000ms`));
        sock.on("error", (err) => finish(`${h}:${port} is CLOSED (${err.code || err.message})`));
        return;
      }
      const child = spawn("ss", ["-ltnp"]);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (err) => resolve(fail(`port_check failed: ${err.message}`)));
      child.on("close", (code) => {
        if (code !== 0) return resolve(fail(`port_check failed: ${(stderr || stdout).trim()}`));
        let lines = stdout.trimEnd().split("\n");
        if (filter) {
          const header = lines[0];
          lines = [header, ...lines.slice(1).filter((l) => l.includes(filter))];
        }
        resolve(ok(lines.join("\n")));
      });
    }),
};
