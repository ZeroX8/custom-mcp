# Changelog

## 1.1.0 — 2026-12-23

- Added direct **`codegraph`** tool (102 raw tools; 8 exposed tools): heuristic
  local code knowledge graph for JS/TS, Python, Rust, Go, Java, C#, C/C++ and
  GDScript. Actions: `explore` (source + callers/callees + usages + call paths +
  blast radius), `search`, `node`, `callers`, `callees`, `impact`, `files`,
  `status`, `index`, `sync`. Auto-syncs on file changes; private JSON cache
  under `$MCP_MEMORY_DIR/codegraph/`; lexical fallback for unmatched queries.
- Added `tests/test_codegraph.mjs` and wired `npm test` to both test suites.
- README/docs updated with the codegraph-first navigation rule.

## 1.0.0 — 2026-12-23

- Initial public release.
- 101 raw actions grouped behind 7 MCP tools (`memory`, `scratch`, `files`,
  `system`, `web`, `data`, `desktop`); group descriptions list action names and
  parameter signatures only, with full docs/JSON Schema via `action: "help"`.
- Native Node memory engine (`node:sqlite` + FTS5 + Ollama embeddings, links,
  revision history, backups, hot profile) under `~/.local/share/mcp-memory/`.
- Hot-reloadable tool files with `tools/list_changed` notifications, optional
  ungrouped flat mode (`MCP_GROUPED_TOOLS=0`), optional OpenCode hot-profile
  plugin example, and systemd examples.
