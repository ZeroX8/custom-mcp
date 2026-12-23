# Tool inventory

The server loads 105 raw tool files (104 grouped actions + direct codegraph) and
groups them into 7 exposed MCP tools plus the direct codegraph tool by default.
Call a group with `{ action: "<raw tool name>", args: { ... } }`.
`action: "help"` returns the action list; `args: { tool: "<action>" }` returns
that action's full description and JSON Schema. Set `MCP_GROUPED_TOOLS=0` to
expose raw tools individually.

## memory (41)
`memory_store`, `memory_recall`, `memory_get`, `memory_show`, `memory_list`,
`memory_update`, `memory_delete`, `memory_link`, `memory_link_many`,
`memory_unlink`, `memory_archive`, `memory_unarchive`, `memory_backfill`,
`memory_cluster`, `memory_review`, `memory_history`, `memory_stats`,
`memory_tags`, `memory_duplicates`, `memory_backup`, `memory_retag`,
`memory_restore`, `memory_export`, `memory_import`, `memory_similar`,
`memory_activity`, `memory_doctor`, `memory_merge`, `memory_orphans`,
`memory_graph`, `memory_tag_normalize`, `memory_reindex`, `memory_hot_get`,
`memory_hot_set`, `memory_hot_append`, `memory_hot_history`,
`memory_hot_restore`, `memory_brief`, `memory_analyze_patterns`,
`memory_summarize_recent`, `memory_find_gaps`.

Memory storage defaults to `~/.local/share/mcp-memory/` (`memory.db`,
`backups/`, `hot_profile.md`, optional `venv/` + `hf-cache/`). See README for
environment overrides and Ollama/rerank setup.

## scratch (6)
`scratch_read`, `scratch_write`, `scratch_append`, `scratch_clear`,
`scratch_info`, `scratch_replace`.
Local scope writes `<workspace>/.scratch/scratch.md`; global scope writes
`~/.local/share/scratch/scratch.md`.

## files (27)
File/text: `read_file`, `edit_file`, `multi_edit`, `create_file`,
`delete_file`, `trash_file`, `move_file`, `copy_file`, `append_file`, `mkdir`,
`touch_file`, `symlink_create`, `chmod_file`, `file_info`, `file_diff`,
`text_diff`, `file_hash`, `patch_apply`, `replace_in_files`.
Search/index: `list_files`, `find_files`, `grep_files`, `find_duplicate_files`.
Archives/download: `archive_create`, `archive_extract`, `download_file`.
VCS: `git` (actions: status, diff, log, show, branch, add, commit, stash_list,
blame).

## system (14)
`run_command` (`command`, optional `cwd`, `env`, `stdin`, `timeoutMs`),
`system_info`, `disk_usage`, `port_check`, `process_list`, `service_status`,
`journal_tail`, `which_command`, `network_info`, `dns_lookup`, `ping_host`,
`current_time`, `greet`, `ping`.

## web (5)
`fetch_url`, `http_request`, `web_search`, `rss_fetch`, `url_metadata`.

## data (7)
`json_tool`, `base64_codec`, `regex_test`, `text_stats`, `uuid_generate`,
`date_convert`, `csv_preview`.

## desktop (4)
`notify`, `clipboard_read`, `clipboard_write`, `open_path`.

## codegraph (direct tool, 10 actions)

`explore` (default; matching symbols with line-numbered source,
callers/callees, usages, call paths, blast radius), `search`, `node`,
`callers`, `callees`, `impact`, `files`, `status`, `index`, `sync`.

Heuristic project code graph for JS/TS, Python, Rust, Go, Java, C#, C/C++ and
GDScript. Auto-syncs on file changes; cache in `$MCP_MEMORY_DIR/codegraph/`.
Intended to be called FIRST for code navigation before grep/read.

## Notes

- Files starting with `_` in `tools/` are internal helpers (not exposed as
  tools).
- New/edited tool `.js` files hot-reload and emit
  `notifications/tools/list_changed`; changes to `tools/_lib.js`,
  `tools/_memory.js`, `tools/_codegraph.js`, or `src/index.ts` require
  restarting the server.
- Relative paths resolve against `MCP_BASE_DIR` (default `$HOME`); absolute
  paths are allowed.
