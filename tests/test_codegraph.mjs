// Smoke tests for the heuristic codegraph tool (uses a throwaway project).
// Run: node tests/test_codegraph.mjs
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cg-test-"));
const cache = path.join(tmp, "cache");
process.env.MCP_MEMORY_DIR = cache;
const root = path.join(tmp, "proj");
await fs.mkdir(path.join(root, "src"), { recursive: true });
await fs.mkdir(path.join(root, "py"), { recursive: true });
await fs.mkdir(path.join(root, "rust"), { recursive: true });
await fs.mkdir(path.join(root, "gd"), { recursive: true });

await fs.writeFile(path.join(root, "src/math.js"),
  `export function add(a, b) { return a + b; }\nexport const mul = (a, b) => { return a * b; };\n`);
await fs.writeFile(path.join(root, "src/app.js"),
  'import { add } from "./math.js";\nexport function runApp(x) { return add(x, 2); }\nclass App {\n  start(y) { return runApp(y); }\n}\n');
await fs.writeFile(path.join(root, "py/util.py"), "def greet(name):\n    return 'hi ' + name\n");
await fs.writeFile(path.join(root, "py/service.py"),
  "from py.util import greet\nclass Service:\n    def run(self, x):\n        return self.helper(greet(x))\n    def helper(self, y):\n        return y\n");
await fs.writeFile(path.join(root, "rust/lib.rs"),
  "pub struct Thing { pub x: i32 }\npub fn alpha() { beta(); }\nfn beta() {}\n");
await fs.writeFile(path.join(root, "gd/player.gd"),
  "extends Node\nfunc _ready():\n\tvar x = helper_func()\nfunc helper_func():\n\treturn 1\n");

const tool = (await import("../tools/codegraph.js")).default;
async function call(args) {
  const r = await tool.handler(args);
  const text = r.content?.[0]?.text ?? "";
  return { text, isError: !!r.isError };
}

let r = await call({ action: "index", path: root });
assert.equal(r.isError, false, r.text);
assert.match(r.text, /files: 6/);
assert.match(r.text, /built\/updated/);

r = await call({ action: "search", path: root, query: "add" });
assert.equal(r.isError, false, r.text);
assert.match(r.text, /add \[function\] src\/math\.js/);

r = await call({ action: "search", path: root, query: "greet" });
assert.match(r.text, /greet \[function\] py\/util\.py/);

r = await call({ action: "callers", path: root, symbol: "add" });
assert.match(r.text, /1 resolved call edge/);
assert.match(r.text, /runApp \(src\/app\.js:2\)/);

r = await call({ action: "callers", path: root, symbol: "greet" });
assert.match(r.text, /Service\.run \(py\/service\.py:4\)/);

r = await call({ action: "callers", path: root, symbol: "beta" });
assert.match(r.text, /alpha \(rust\/lib\.rs:2\)/);

r = await call({ action: "callers", path: root, symbol: "helper_func" });
assert.match(r.text, /_ready \(gd\/player\.gd:2\)/);

r = await call({ action: "explore", path: root, query: "how does runApp use add" });
assert.equal(r.isError, false, r.text);
assert.match(r.text, /runApp/);
assert.match(r.text, /return add\(x, 2\)/);

r = await call({ action: "impact", path: root, file: "src/math.js" });
assert.match(r.text, /Dependent files via imports/);
assert.match(r.text, /src\/app\.js/);

r = await call({ action: "node", path: root, symbol: "App.start" });
assert.match(r.text, /App\.start \[method\] — src\/app\.js:4/);

// auto-sync: new function after index is picked up without explicit index call
await fs.appendFile(path.join(root, "src/math.js"), "export function zzzNew() { return 1; }\n");
r = await call({ action: "status", path: root });
assert.match(r.text, /built\/updated/); // rebuilt due to mtime/size change
r = await call({ action: "search", path: root, query: "zzzNew" });
assert.match(r.text, /zzzNew \[function\] src\/math\.js:3/);

await fs.rm(tmp, { recursive: true, force: true });
console.log("codegraph tests: ALL PASS");
