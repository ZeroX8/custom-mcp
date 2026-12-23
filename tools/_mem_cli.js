#!/usr/bin/env node
// CLI wrapper around the native memory engine (used by the mem.py shim,
// tests, and the daily backup systemd unit).
import { runMemNative } from "./_memory.js";

const r = await runMemNative(process.argv.slice(2));
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exitCode = r.code ?? 1;
