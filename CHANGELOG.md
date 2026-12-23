# Changelog

## 1.2.0 — 2026-12-23

- `memory_recall` response now includes `confidence` (`high`/`medium`/`low`),
  optional `hint` (actionable when not high or no matches), and per-result
  `match` (`both`/`keyword`/`semantic`). Existing fields unchanged.
- New memory actions/wrappers (memory group 38 → 41; raw tools 102 → 105):
  `memory_analyze_patterns`, `memory_summarize_recent`, `memory_find_gaps` —
  return a bundle of memories plus an instruction for the caller to synthesize
  patterns/digest/gaps (no LLM call inside).
- Gated pre-response memory capture rule added to AGENTS/docs/hot profile: store
  one atomic memory before answering only when the turn produced a durable user
  fact/preference/decision/correction/milestone; never store chitchat,
  transient state, code-derivable facts, unconfirmed guesses, or own output
  unless asked.
- Tests updated (confidence/hint/match, synthesis actions); test_mem ALL PASS.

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
