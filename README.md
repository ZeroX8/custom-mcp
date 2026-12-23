# custom-mcp

A local-first [Model Context Protocol](https://modelcontextprotocol.io) server that
gives an LLM a compact toolbox for files, shell, web, git, scratchpads, and a
native SQLite memory store.

- **105 raw tools: 104 actions behind 7 grouped tools** (`memory`, `scratch`,
  `files`, `system`, `web`, `data`, `desktop`) plus a direct **`codegraph`**
  tool, so clients do not pay for 100+ separate tool schemas every request.
  Grouping can be disabled with `MCP_GROUPED_TOOLS=0`.
- **`codegraph`** — local code knowledge graph for exploration before grepping:
  `explore`/`search`/`node`/`callers`/`callees`/`impact`/`files`/`status`/
  `index`/`sync`. Heuristic parsers for JS/TS, Python, Rust, Go, Java, C#, C/C++,
  and GDScript; auto-syncs when files change; cache is private under
  `~/.local/share/mcp-memory/codegraph/`.
- **Native memory engine** in Node: SQLite (`node:sqlite`) + FTS5 keyword search
  + Ollama embeddings, link graph, revision history, import/export, backups, an
  MCP-managed hot profile, confidence/hint envelopes on recall, and
  cross-memory synthesis bundles (`memory_analyze_patterns`,
  `memory_summarize_recent`, `memory_find_gaps`).
- **Hot-reloadable tools**: drop/add/edit `.js` tool files in `tools/`; the
  server reloads them and emits `notifications/tools/list_changed`.
- **Local-first storage**: data lives under `$XDG_DATA_HOME/mcp-memory`
  (default `~/.local/share/mcp-memory`), not in arbitrary project paths.

> ⚠️ **Powerful tools.** This server includes `run_command`, file read/write/
> delete, downloads, desktop notifications, and clipboard access, running with
> your user privileges. Keep it behind **stdio** or bind any HTTP bridge to
> `127.0.0.1` (and/or set an API key). Do not expose it to untrusted networks.

## Requirements

- **Node.js >= 24** (uses the built-in `node:sqlite` module).
- Linux is the primary target (systemd/Wayland helpers are optional).
- Optional host tools depending on actions used:
  - `rg` (ripgrep) for `find_files`, `grep_files`, `find_duplicate_files`,
    `replace_in_files`
  - `git` for the `git` action
  - `python3` + `tar`/`unzip` for archive actions
  - `jq` for `json_tool` query mode
  - `gio` for `trash_file`; `notify-send` for `notify`; `wl-copy` / `wl-paste`
    for clipboard actions; `xdg-open` for `open_path`
  - **Ollama** with an embedding model (default `nomic-embed-text`) for memory
    embeddings/recall. Without Ollama, memories can still be stored and recalled
    by keyword, then embedded later with `memory_backfill`.
  - Optional reranker (`scripts/rerank.py`): CPU `torch` +
    `sentence-transformers` in a venv, model `BAAI/bge-reranker-v2-m3`. Memory
    `memory_recall` works without it; `--rerank` is opt-in.

## Install

```sh
git clone https://github.com/ZeroX8/custom-mcp.git
cd custom-mcp
npm ci
npm run build
```

Run over stdio (standard MCP client setup):

```sh
node dist/index.js
```

Example generic MCP client config:

```json
{
  "mcpServers": {
    "custom-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/custom-mcp/dist/index.js"],
      "env": {
        "MCP_BASE_DIR": "/path/to/workspace"
      }
    }
  }
}
```

For OpenCode, add the server under `mcp.servers` (or configure via
`opencode mcp add`) per your OpenCode version. One client connects over HTTP
through `supergateway`; see `examples/systemd/custom-mcp.service` for a user
service that binds **127.0.0.1:8123** and runs stateful streamable HTTP.
`examples/opencode/hot-memory.ts` is an optional OpenCode plugin that injects
the MCP-managed hot profile into each model request.

## Tool groups

Every tool call is `group(action: "<raw tool name>", args: { ... })`. Group
descriptions list only action names to stay compact. Call `action: "help"` with
`args: {}` to list actions with parameter signatures/summaries, or
`args: { tool: "<action>" }` for that action's full description and JSON
Schema.

```json
{ "action": "help", "args": { "tool": "memory_store" } }
```

| Group | Actions | Examples |
|---|---|---|
| `memory` | 41 | `memory_store`, `memory_recall`, `memory_update`, `memory_history`, `memory_doctor`, `memory_hot_get`, `memory_analyze_patterns`, `memory_summarize_recent`, `memory_find_gaps` |
| `scratch` | 6 | `scratch_read`, `scratch_write`, `scratch_append`, `scratch_clear` |
| `files` | 27 | `read_file`, `edit_file`, `multi_edit`, `grep_files`, `find_files`, `git`, `patch_apply`, `archive_extract` |
| `system` | 14 | `run_command`, `system_info`, `disk_usage`, `port_check`, `service_status`, `journal_tail` |
| `web` | 5 | `fetch_url`, `http_request`, `web_search`, `rss_fetch`, `url_metadata` |
| `data` | 7 | `json_tool`, `base64_codec`, `regex_test`, `text_stats`, `csv_preview`, `date_convert` |
| `desktop` | 4 | `notify`, `clipboard_read`, `clipboard_write`, `open_path` |
| `codegraph` (direct tool) | 10 | `explore`, `search`, `node`, `callers`, `callees`, `impact`, `files`, `status`, `index`, `sync` |

### `codegraph` — prioritize for code navigation

Call `codegraph` **before** `grep_files`/`find_files`/`read_file` for
understanding code, locating definitions, tracing calls/flows, or blast-radius
questions. Always pass `path` = the project root (e.g. your workspace):

```json
{ "action": "explore", "path": "/path/to/project", "query": "how does X work / who calls toValidURL" }
```

Suggested client rule (also used in this setup):

> For understanding code, finding definitions/call flows or blast radius, call
> `codegraph` first (`action:"explore"`, `path` = current project root); fall
> back to grep/read only for raw text, non-indexed languages, or no matches.

Notes:
- Heuristic extraction (no tree-sitter dependency): symbols, imports, resolved
  calls, references, source line ranges. It is intentionally lightweight.
- Index rebuilds automatically when supported files change; force with
  `action:"index"`. Cache files live under
  `$MCP_MEMORY_DIR/codegraph/<hash>.json` (0600).
- Non-indexed text still works via `explore`'s lexical fallback.

- Optional client plugins in `examples/opencode/`:
  - `hot-memory.ts` — injects the MCP-managed hot profile into every model
    request via `session.hook("context")`.
  - `context-rag.ts` (+ `context-rag.json`) — **experimental** outgoing-only
    context compression (older large tool results replaced with stubs plus
    lexical retrieval excerpts in the latest user message; chunk scoring uses
    IDF weighting + stopword filtering + recency boost, gated by `minScore`
    default 0.35; tokens shorter than `minTokenLen` (4) are ignored and a
    query needs at least one token of `minQueryTokenLen` (5) or retrieval is
    skipped; near-duplicate chunks and extra chunks from the same tool result
    are skipped; older assistant reasoning parts stripped). Mutates a shallow
    clone of the messages only. Reads its JSON config on every call;
    `apply:false` is dry-run logging to
    `$MCP_MEMORY_DIR/context-rag/proto.log`.

See [`docs/TOOLS.md`](docs/TOOLS.md) for the full action inventory.
Set `MCP_GROUPED_TOOLS=0` (or `false`/`off`/`flat`) to expose all raw tools
individually instead.

## Configuration / environment

| Variable | Default | Purpose |
|---|---|---|
| `MCP_BASE_DIR` | `$HOME` | Base directory for relative file paths / `run_command` cwd |
| `MCP_TOOLS_DIR` | `<repo>/tools` | Directory watched for tool `.js` files |
| `MCP_GROUPED_TOOLS` | enabled | Set `0`/`false`/`off`/`flat` for flat tool list |
| `MCP_MEMORY_DIR` | `$XDG_DATA_HOME/mcp-memory` | Memory data dir (DB, backups, hot profile, venv/cache) |
| `MEM_DB` | `<memory dir>/memory.db` | Explicit SQLite DB path override |
| `MEM_BACKUP_DIR` | `<memory dir>/backups` | Backups/exports directory |
| `MEM_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama HTTP API for embeddings |
| `MEM_EMBED_MODEL` | `nomic-embed-text` | Ollama embedding model |
| `MEM_DEDUPE_THRESHOLD` | `0.95` | Near-duplicate cosine threshold on `memory_store` |
| `MEM_RERANK_PYTHON` | `<memory dir>/venv/bin/python` | Optional reranker interpreter |
| `MEM_RERANK_SCRIPT` | `<repo>/scripts/rerank.py` | Optional reranker script |
| `MCP_DISK_MOUNTS` | `/ , /home` | Comma-separated mounts for `disk_usage`/`system_info` |

### Memory storage & privacy

Everything memory-related is local and user-owned:

```
~/.local/share/mcp-memory/
├── memory.db             # SQLite: memories, FTS5, links, revisions (0600)
├── backups/              # daily/on-demand backups and JSON exports (0600)
├── hot_profile.md        # MCP-managed always-on hot profile (0600)
├── venv/                 # optional reranker Python environment
└── hf-cache/             # optional reranker model cache
```

`memory_recall` returns `{results, signals, confidence, hint?}`; each result
carries `match: "both" | "keyword" | "semantic"`. Read `confidence`/`hint` and
verify medium/low hits with `memory_get` before citing them. Synthesis actions
(no LLM call inside — return a bundle + instruction): `memory_analyze_patterns`,
`memory_summarize_recent`, `memory_find_gaps`.

The hot profile is updated with memory actions `memory_hot_get/set/append/
history/restore` and also returned with live stats by `memory_brief`. The
bundled OpenCode plugin reads `hot_profile.md` and appends it to system
instructions before each model request. A suggested capture rule: before the
final answer, store one atomic memory only if the turn produced a durable user
fact/preference/decision/correction/project milestone; skip chitchat,
transient state, code-derivable facts, unconfirmed guesses, and your own output
unless asked. Do **not** store secrets in memories; see the memory tool
descriptions for the full policy.

Backups can be created with `memory_backup` (SQLite copy, rotation) and
`memory_export` (JSON snapshot, optionally archived/revisions). The example
systemd service/timer in `examples/systemd/` runs a daily backup.

## Development

```sh
npm run build       # compile src/ -> dist/
npm run start       # node dist/index.js (stdio)
npm run dev         # build + start
```

- Tool implementations live in `tools/*.js` and hot-reload while the server is
  running. Files starting with `_` are helper modules and are not loaded as
  tools; changing `tools/_lib.js` or `tools/_memory.js` requires restarting the
  server.
- `src/index.ts` contains the MCP server, dynamic tool registry, grouping
  dispatcher, and hot-reload watcher. Rebuild and restart after changing it.
- Tests: `npm test` runs `python3 tests/test_mem.py` (needs a reachable Ollama
  for embedding checks; rerank checks are skipped if the optional venv is
  absent) followed by `node tests/test_codegraph.mjs` (throwaway sample
  project, no external services). `tests/test_mem.py` uses a throwaway `MEM_DB`
  and temp directories.
- Tool files are plain ESM JavaScript with zod schemas; server-side schemas are
  enforced before handlers run.

## License

MIT — see [LICENSE](LICENSE).
