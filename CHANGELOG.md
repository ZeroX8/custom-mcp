# Changelog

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
