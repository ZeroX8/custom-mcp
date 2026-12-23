#!/usr/bin/env python3
"""rerank.py - bge-reranker-v2-m3 cross-encoder scorer for the memory system.

Usage:
  echo '{"query": "...", "docs": ["...", ...]}' | rerank.py

Input: JSON on stdin (not argv - keeps memory content out of `ps` output
and avoids ARG_MAX). Output: JSON {"scores": [s1, s2, ...]} with
sigmoid-scaled 0-1 scores (higher = more relevant). Deterministic - no
sampling, no LLM judgment.
"""
import json
import os
import sys

_data = os.environ.get("MCP_MEMORY_DIR") or os.path.join(
    os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share"),
    "mcp-memory",
)
os.environ.setdefault("HF_HOME", os.path.join(_data, "hf-cache"))
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def main():
    req = json.load(sys.stdin)
    query = req["query"]
    docs = req["docs"]

    from sentence_transformers import CrossEncoder
    model = CrossEncoder("BAAI/bge-reranker-v2-m3")
    scores = model.predict([(query, d) for d in docs], apply_sigmoid=True)
    print(json.dumps({"scores": [float(s) for s in scores]}))


if __name__ == "__main__":
    main()