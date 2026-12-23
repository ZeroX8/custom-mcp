#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import fs from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const server = new Server(
  { name: "my-mcp-server", version: "1.0.0" },
  // listChanged: tool files are watched and reloaded; clients that honor
  // notifications/tools/list_changed can refresh without reconnecting.
  { capabilities: { tools: { listChanged: true } } }
);

// ---------- Dynamic tool registry ----------
// Tools can be registered at runtime (and removed/re-added on reload), so the
// advertised tool list always reflects whatever is currently in `tools`.
type ToolResult = { content: any[]; isError?: boolean };
// Second handler argument: optional per-request context. `clientWorkspace`
// lazily resolves the client's MCP root (roots/list) when the client
// advertises roots support; returns undefined otherwise.
type ToolContext = { clientWorkspace: () => Promise<string | undefined> };
type ToolHandler = (args: any, ctx: ToolContext) => Promise<ToolResult> | ToolResult;
// inputSchema may be a resolved ZodType (z.object(...)) or a plain shape
// object of Zod fields ({ name: z.string(), ... }). Both are accepted.
type ToolInputSchema = z.ZodTypeAny | Record<string, z.ZodTypeAny>;
type ToolDef = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  handler: ToolHandler;
};

const tools = new Map<string, ToolDef>();

/** Normalize a schema to a Zod object so it can be converted to JSON Schema. */
function toZod(schema: ToolInputSchema): z.ZodTypeAny {
  if (schema instanceof z.ZodType) return schema;
  return z.object(schema);
}

function listToolDefs(): { name: string; description: string; inputSchema: any }[] {
  return [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(toZod(t.inputSchema)),
  }));
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: listToolDefs(),
}));

async function getClientWorkspace(): Promise<string | undefined> {
  const caps = server.getClientCapabilities();
  if (!caps?.roots) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      server.listRoots(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("roots/list timed out")), 2000);
      }),
    ]);
    for (const root of result.roots) {
      try {
        if (root.uri.startsWith("file://")) return fileURLToPath(root.uri);
      } catch {
        // skip malformed root URI
      }
    }
  } catch (err) {
    console.error(`[tools] roots/list failed: ${(err as Error).message}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return undefined;
}

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = tools.get(req.params.name);
  if (!tool) {
    return {
      content: [
        { type: "text" as const, text: `Unknown tool: ${req.params.name}` },
      ],
      isError: true,
    };
  }
  // Enforce the advertised schema server-side: clients may skip validation,
  // and handlers assume well-typed args. Parsed data also applies defaults
  // and strips undeclared keys.
  const parsed = toZod(tool.inputSchema).safeParse(req.params.arguments ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return {
      content: [
        {
          type: "text" as const,
          text: `Invalid arguments for ${req.params.name}: ${issues}`,
        },
      ],
      isError: true,
    };
  }
  try {
    return await tool.handler(parsed.data, { clientWorkspace: getClientWorkspace });
  } catch (err) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Tool ${req.params.name} failed: ${(err as Error).message}`,
        },
      ],
      isError: true,
    };
  }
});

// ---------- Tool files (watched + reloaded dynamically) ----------
// Drop .js/.cjs/.mjs files into TOOLS_DIR (a sibling `tools/` directory by
// default). Each file should export a single tool, either as an object:
//   export default { name, description, inputSchema, handler }
// or via a registerTool helper:
//   export const tool = { name, description, inputSchema, handler }
// Files are loaded at startup and re-imported when tool files are added,
// changed, or deleted. Changed files get a ?m=<mtime> query to bypass the
// ESM cache; helper modules like _lib.js keep their cached instance (restart
// after editing them). On change, clients are notified via
// notifications/tools/list_changed (if connected).

const SERVER_ROOT = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = path.resolve(
  process.env.MCP_TOOLS_DIR || path.join(SERVER_ROOT, "..", "tools")
);
const TOOL_FILE_RE = /\.(js|cjs|mjs)$/i;
const RELOAD_DEBOUNCE_MS = 250;

function validateToolObject(obj: any, file: string): boolean {
  return (
    obj &&
    typeof obj.name === "string" &&
    typeof obj.description === "string" &&
    obj.inputSchema != null &&
    typeof obj.handler === "function"
  );
}

/** filename -> tool name of the last successfully loaded version. */
let fileToolNames = new Map<string, string>();
let connected = false;

// ---------- Tool grouping (compact advertised surface) ----------
// The raw tool files are loaded as-is; when grouping is enabled (default)
// they are exposed through a handful of action-dispatch tools instead of
// advertising ~100 separate tool schemas on every request. Set
// MCP_GROUPED_TOOLS=0 (or false/off/flat) to expose raw tools individually.
const rawTools = new Map<string, ToolDef>();
const GROUPED_ENABLED = !/^(0|false|off|flat)$/i.test(
  process.env.MCP_GROUPED_TOOLS ?? ""
);

const GROUP_MEMBER_SETS: Record<string, Set<string>> = {
  files: new Set([
    "read_file", "edit_file", "multi_edit", "create_file", "delete_file",
    "trash_file", "move_file", "copy_file", "append_file", "mkdir",
    "touch_file", "symlink_create", "chmod_file", "patch_apply",
    "replace_in_files", "file_info", "file_diff", "text_diff", "file_hash",
    "find_files", "grep_files", "list_files", "find_duplicate_files",
    "archive_create", "archive_extract", "download_file", "git",
  ]),
  system: new Set([
    "run_command", "system_info", "disk_usage", "port_check", "process_list",
    "service_status", "journal_tail", "which_command", "network_info",
    "dns_lookup", "ping_host", "current_time", "greet", "ping",
  ]),
  web: new Set(["fetch_url", "web_search", "http_request", "rss_fetch", "url_metadata"]),
  data: new Set([
    "text_stats", "json_tool", "base64_codec", "regex_test", "uuid_generate",
    "date_convert", "csv_preview",
  ]),
  desktop: new Set(["notify", "clipboard_write", "clipboard_read", "open_path"]),
};

type GroupSpec = {
  name: string;
  intro: string;
  match: (toolName: string) => boolean;
};

const GROUPS: GroupSpec[] = [
  {
    name: "memory",
    intro:
      "Persistent memory store (SQLite + FTS5 + embeddings), hot profile, audit and maintenance actions.",
    match: (n) => n.startsWith("memory_"),
  },
  {
    name: "scratch",
    intro: "Scratch pads (local per-workspace .scratch/scratch.md or global ~/.local/share/scratch/scratch.md).",
    match: (n) => n.startsWith("scratch_"),
  },
  {
    name: "files",
    intro: "File, archive, search, hash, diff, download, and git operations.",
    match: (n) => GROUP_MEMBER_SETS.files.has(n),
  },
  {
    name: "system",
    intro: "Shell/process/system/network diagnostics and small utilities (run_command, system_info, ports, journal, time, ping, greet).",
    match: (n) => GROUP_MEMBER_SETS.system.has(n),
  },
  {
    name: "web",
    intro: "HTTP and web: fetch_url, web_search, http_request, rss_fetch, url_metadata.",
    match: (n) => GROUP_MEMBER_SETS.web.has(n),
  },
  {
    name: "data",
    intro: "Text/data utilities: json_tool, base64_codec, regex_test, text_stats, uuid_generate, date_convert, csv_preview.",
    match: (n) => GROUP_MEMBER_SETS.data.has(n),
  },
  {
    name: "desktop",
    intro: "Desktop actions: notify, clipboard_read, clipboard_write, open_path. Use sparingly.",
    match: (n) => GROUP_MEMBER_SETS.desktop.has(n),
  },
];

function paramList(schema: ToolInputSchema): string {
  try {
    const json = zodToJsonSchema(toZod(schema)) as any;
    const props = Object.keys(json.properties ?? {});
    const required = new Set<string>(json.required ?? []);
    return props.map((p) => p + (required.has(p) ? "*" : "?")).join(", ");
  } catch {
    return "";
  }
}

function shortDescription(desc: string): string {
  const flat = desc.replace(/\s+/g, " ").trim();
  const dot = flat.search(/\.(\s|$)/);
  const first = dot >= 0 ? flat.slice(0, dot) : flat;
  return first.length > 160 ? first.slice(0, 157) + "…" : first;
}

function helpActionList(groupName: string, members: ToolDef[]): string {
  return (
    `Actions in "${groupName}":\n` +
    members
      .map((m) => `- ${m.name}(${paramList(m.inputSchema)}): ${shortDescription(m.description)}`)
      .join("\n") +
    `\n\nRun ${groupName}({action:"help", args:{tool:"<action>"}}) for full details and JSON Schema.`
  );
}

function makeGroupTool(group: GroupSpec, members: ToolDef[]): ToolDef {
  const sorted = [...members].sort((a, b) => a.name.localeCompare(b.name));
  const actionNames = sorted.map((m) => m.name);
  const docLines = [
    `Grouped tool "${group.name}" — ${group.intro}`,
    `Call with action:"<action>" and args:{...}. Only action names are listed here — call action "help" with args:{} for action signatures/summaries, or args:{tool:"<action>"} for that action's full description + JSON Schema.`,
    `Actions (${sorted.length}):`,
    ...sorted.map((m) => `- ${m.name}`),
  ];
  return {
    name: group.name,
    description: docLines.join("\n"),
    inputSchema: {
      action: z.string().min(1).describe(`Action name in "${group.name}" (see description; or "help")`),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Action arguments object (default {})"),
    },
    handler: async (input: any, ctx: ToolContext) => {
      const action = String(input?.action ?? "").trim();
      const rawArgs =
        input && input.args && typeof input.args === "object" && !Array.isArray(input.args)
          ? input.args
          : {};
      if (action === "help") {
        const wanted = typeof rawArgs.tool === "string" ? rawArgs.tool : "";
        if (!wanted) {
          return {
            content: [
              {
                type: "text" as const,
                text: helpActionList(group.name, sorted),
              },
            ],
          };
        }
        const target = sorted.find((m) => m.name === wanted);
        if (!target) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Unknown action "${wanted}" in "${group.name}". Available: ${actionNames.join(", ")}`,
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  action: target.name,
                  description: target.description,
                  parameters: zodToJsonSchema(toZod(target.inputSchema)),
                },
                null,
                2
              ),
            },
          ],
        };
      }
      const target = sorted.find((m) => m.name === action);
      if (!target) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Unknown action "${action}" in "${group.name}". ` +
                `Available: ${actionNames.join(", ")}. ` +
                `Use action:"help" for details.`,
            },
          ],
          isError: true,
        };
      }
      const parsedArgs = toZod(target.inputSchema).safeParse(rawArgs);
      if (!parsedArgs.success) {
        const issues = parsedArgs.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        return {
          content: [
            {
              type: "text" as const,
              text: `Invalid arguments for ${group.name}.${action}: ${issues}`,
            },
          ],
          isError: true,
        };
      }
      return await target.handler(parsedArgs.data, ctx);
    },
  };
}

function buildExposedTools(raw: Map<string, ToolDef>): Map<string, ToolDef> {
  if (!GROUPED_ENABLED) return new Map(raw);
  const grouped = new Map<string, ToolDef[]>();
  const exposed = new Map<string, ToolDef>();
  for (const def of raw.values()) {
    const group = GROUPS.find((g) => g.match(def.name));
    if (!group) {
      exposed.set(def.name, def);
      continue;
    }
    if (!grouped.has(group.name)) grouped.set(group.name, []);
    grouped.get(group.name)!.push(def);
  }
  for (const group of GROUPS) {
    const members = grouped.get(group.name);
    if (members && members.length) exposed.set(group.name, makeGroupTool(group, members));
  }
  const assigned = [...grouped.values()].reduce((n, arr) => n + arr.length, 0);
  const unassigned = [...raw.values()].length - assigned;
  if (unassigned > 0) {
    // Any raw tool not matching a group is exposed directly (above).
  }
  return exposed;
}

/**
 * Re-read TOOLS_DIR into fresh maps and swap them in (build-then-swap, so
 * callers never see a half-loaded registry). A file that fails to import
 * keeps its last working raw tool; a deleted file's tool is removed.
 * Advertised tools are grouped unless MCP_GROUPED_TOOLS disables grouping.
 * Returns true if the advertised tool list (name/description/schema) changed.
 */
async function reloadTools(): Promise<boolean> {
  const before = JSON.stringify(listToolDefs());
  let entries: string[] = [];
  try {
    entries = await fs.readdir(TOOLS_DIR);
  } catch {
    entries = [];
  }

  const nextRaw = new Map<string, ToolDef>();
  const nextFiles = new Map<string, string>();
  for (const file of entries) {
    if (file.startsWith("_")) continue; // skip helper modules like _lib.js
    if (!TOOL_FILE_RE.test(file)) continue;
    const full = path.join(TOOLS_DIR, file);
    try {
      const st = await fs.stat(full);
      if (!st.isFile()) continue;
      const url = pathToFileURL(full);
      url.searchParams.set("m", String(Math.trunc(st.mtimeMs)));
      const mod = await import(url.toString());
      const exported = mod.default ?? mod;
      if (!validateToolObject(exported, file)) {
        console.error(`[tools] ${file}: not a valid tool export; skipped`);
        continue;
      }
      nextRaw.set(exported.name, {
        name: exported.name,
        description: exported.description,
        inputSchema: exported.inputSchema,
        handler: exported.handler,
      });
      nextFiles.set(file, exported.name);
    } catch (err) {
      const prevName = fileToolNames.get(file);
      const prev = prevName ? rawTools.get(prevName) : undefined;
      if (prev) {
        nextRaw.set(prev.name, prev);
        nextFiles.set(file, prev.name);
      }
      console.error(`[tools] failed to load ${file}: ${(err as Error).message}`);
    }
  }

  const nextExposed = buildExposedTools(nextRaw);
  rawTools.clear();
  for (const [name, def] of nextRaw) rawTools.set(name, def);
  tools.clear();
  for (const [name, def] of nextExposed) tools.set(name, def);
  fileToolNames = nextFiles;
  return before !== JSON.stringify(listToolDefs());
}

let reloadTimer: ReturnType<typeof setTimeout> | undefined;
let reloadChain: Promise<void> = Promise.resolve();

function scheduleReload(): void {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = undefined;
    reloadChain = reloadChain.then(async () => {
      let changed = false;
      try {
        changed = await reloadTools();
      } catch (err) {
        console.error(`[tools] reload failed: ${(err as Error).message}`);
      }
      console.error(
        `[tools] reloaded ${tools.size} tools from ${TOOLS_DIR}` +
          (changed ? " (list changed)" : "")
      );
      if (changed && connected) {
        try {
          await server.sendToolListChanged();
          console.error("[tools] sent notifications/tools/list_changed");
        } catch (err) {
          console.error(
            `[tools] list_changed notification failed: ${(err as Error).message}`
          );
        }
      }
    });
  }, RELOAD_DEBOUNCE_MS);
}

function watchTools(): void {
  try {
    const watcher = watch(TOOLS_DIR, (_eventType, filename) => {
      if (
        filename &&
        (filename.startsWith("_") || !TOOL_FILE_RE.test(filename))
      ) {
        return;
      }
      scheduleReload();
    });
    watcher.on("error", (err) =>
      console.error(`[tools] watcher error: ${err.message}`)
    );
  } catch (err) {
    console.error(`[tools] cannot watch ${TOOLS_DIR}: ${(err as Error).message}`);
  }
}

async function main() {
  // Load file-based tools BEFORE accepting client messages so the first
  // tools/list already includes them.
  await reloadTools();
  watchTools();

  const transport = new StdioServerTransport();
  await server.connect(transport);
  connected = true;
  console.error(
    `MCP server running on stdio (${tools.size} exposed tools; ${rawTools.size} raw tool definitions loaded from ${TOOLS_DIR}; grouped=${GROUPED_ENABLED})`
  );
}

main().catch((error) => {
  console.error("Error starting server:", error);
  process.exit(1);
});
