# Changelog

## 1.2.6 — 2026-12-23 (context-RAG excerpts moved to system prompt)

- `examples/opencode/context-rag.ts`: retrieved excerpts are now injected into
  `event.system` (outgoing system prompt) instead of being appended to the
  latest user message, so the user's text stays exactly as typed in the request
  and UI. Verified live: next user message had no excerpt block; log showed 3
  excerpts/2,909 chars injected via system.

## 1.2.5 — 2026-12-23 (context-RAG short-token guard + clone safety)

- `examples/opencode/context-rag.ts`: retrieval tokens now require
  `minTokenLen` (4) and the query needs at least one token of
  `minQueryTokenLen` (5), preventing filler ("nice", "lol") from matching —
  notably a real bug where "lol" lowercased matched the code identifier `loL`
  in a cached `tools/_memory.js` shell dump. Messages/parts are now shallow
  cloned and handed back as `event.messages`, so outgoing modifications cannot
  leak into stored session history.
- Verified live: "nice, how's it looking now lol" → queryTokens 1,
  retrievalExcerpts 0; compression still ~86% (1,960,279 → ~274,935 chars
  estimated).


## 1.2.4 — 2026-12-23 (context-RAG false-positive / duplicate guard)

- `examples/opencode/context-rag.ts`: expanded stopword list (generic verbs and
  filler like look/see/show/check/try); retrieval is skipped when the query has
  fewer than 2 meaningful tokens or a single token shorter than 6 chars.
  Added near-duplicate chunk skipping (token Jaccard ≥ 0.55 against picked
  chunks) and `maxChunksPerResult` enforcement (default 2). Prevents
  single-generic-word queries (e.g. "how does it look now" matching "look-back"
  in old schema dumps) from injecting irrelevant/duplicated excerpts.
- Live check: generic query → `retrievalExcerpts: 0` with compression still
  applied; meaningful multi-token queries retrieve normally.


## 1.2.3 — 2026-12-23 (context-RAG retrieval quality)

- `examples/opencode/context-rag.ts`: chunk scoring now uses IDF weighting over
  matching chunks, filters common English stopwords from queries/chunks, raises
  recency boost to 0.75, and uses `minScore` 0.35 (IDF scale) with `maxChunks`
  3 / `retrievalChars` 2500. Low-information messages (e.g. "sure") now produce
  no retrieval block at all; config hot-reloads per request (live log shows
  `minScore: 0.35`, `retrievalExcerpts: 0` for a short query, no errors).


## 1.2.2 — 2026-12-23 (context-RAG tuning)

- `examples/opencode/context-rag.ts`: retrieval excerpts now recency-weighted
  (`recencyBoost` 0.5, newer eligible tool results score higher) and gated by
  `minScore` (default 0.45) so low-confidence lexical matches are omitted
  instead of injecting irrelevant excerpts. Logs include `minScore` and
  `topCandidateScore`; config updated with both keys.


## 1.2.1 — 2026-12-23 (experimental client plugin)

- Added `examples/opencode/context-rag.ts` + `context-rag.json`: experimental
  OpenCode outgoing-context RAG plugin. Replaces older large tool results in the
  outgoing request with short stubs + top lexical excerpts appended to the
  latest user message, and optionally strips old assistant reasoning parts.
  Config hot-reloads per request (`enabled`, `apply` for dry-run logging,
  thresholds, keep-tail counts, retrieval budget). Persisted transcript is
  untouched.
- Prototype run in OpenCode: on a 1.8M-char session request, tool-result
  compression + reasoning stripping cut outgoing message content to ~253K chars
  (~86% reduction); a second session dropped ~79%. All requests succeeded; no
  plugin errors; `afterEstimatedChars` 252,955 from 1,855,692.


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