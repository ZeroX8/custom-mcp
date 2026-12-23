#!/usr/bin/env python3
"""Regression tests for the native memory engine. Run: python3 tests/test_mem.py

Uses a throwaway MEM_DB (and MEM_BACKUP_DIR) - never touches the real store.
The fail-fast check needs ~10s (hanging fake Ollama); --rerank needs the
global venv and cached bge model, and is skipped if the venv is missing.
"""
import glob
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
CLI = os.path.join(os.path.dirname(HERE), "tools", "_mem_cli.js")
fails = []


def check(name, cond, detail=""):
    print(("PASS" if cond else "FAIL"), name, "" if cond else detail)
    if not cond:
        fails.append(name)


def main():
    tmp = tempfile.TemporaryDirectory(prefix="memtest-")
    db = os.path.join(tmp.name, "memory.db")
    base_env = {**os.environ, "MEM_DB": db}

    def run(*args, env=None, timeout=180):
        p = subprocess.run(["node", CLI, *args], capture_output=True,
                           text=True, env={**base_env, **(env or {})}, timeout=timeout)
        try:
            out = json.loads(p.stdout)
        except Exception:
            out = None
        return p.returncode, out, p.stderr.strip()

    # --- store / recall / get ---
    code, out, err = run("store", "the capital of France is Paris", "fact", "geo", "test-suite")
    check("store embedded", code == 0 and out and out.get("embedded") is True, (code, out, err))
    id1 = out["id"]
    code, out, _ = run("store", "cats are small carnivorous mammals", "note")
    id2 = out["id"]
    check("store 2", code == 0 and out.get("embedded") is True)

    code, out, _ = run("get", str(id1))
    check("source roundtrip", code == 0 and out.get("source") == "test-suite", out)
    code, out, _ = run("list", "", "1", "--source", "test-suite")
    check("list source filter", code == 0 and [m["id"] for m in out] == [id1], out)
    code, out, _ = run("list", "", "1", "--offset", "1", "--sort", "created_asc")
    check("list offset+sort", code == 0 and len(out) == 1 and out[0]["id"] != id1, out)
    code, out, _ = run("list", "", "1", "--sort", "created_asc")
    check("list sort created_asc", code == 0 and len(out) == 1 and out[0]["id"] == id1, out)

    code, out, _ = run("recall", "France capital")
    check("recall finds fact", code == 0 and out["results"] and out["results"][0]["id"] == id1, out)
    check("recall reports both signals", out.get("signals") == ["bm25", "vector"], out)
    check("recall returns confidence envelope + match",
          out.get("confidence") in ("high", "medium", "low")
          and out["results"][0].get("match") in ("both", "keyword", "semantic"),
          out)

    code, out, _ = run("store", "x" * 2500)
    check("long content warning", code == 0 and "warning" in out, out)
    run("delete", str(out["id"]))

    # --- dedupe-on-store ---
    code, out, _ = run("store", "the capital of France is Paris", "fact", "geo")
    check("exact duplicate detected",
          code == 0 and out.get("duplicate_of") == id1 and out.get("similarity") == 1.0, out)
    code, out, _ = run("store", "the capital of France is Paris.", "note")
    check("near duplicate detected",
          code == 0 and out.get("duplicate_of") == id1 and out.get("similarity", 0) >= 0.95, out)
    code, out, _ = run("store", "the capital of France is Paris.", "note", "", "", "--no-dedupe")
    check("--no-dedupe forces insert", code == 0 and "id" in out and "duplicate_of" not in out, out)
    run("delete", str(out["id"]))
    code, out, _ = run("store", "the capital of France is Paris.", "note",
                       env={"MEM_DEDUPE_THRESHOLD": "1.01"})
    check("threshold env tunes semantic dedupe", code == 0 and "id" in out, out)
    run("delete", str(out["id"]))
    dead = {"MEM_OLLAMA_URL": "http://127.0.0.1:1"}
    code, out, _ = run("store", "the capital of France is Paris", "fact", env=dead)
    check("exact dedupe works without Ollama", code == 0 and out.get("duplicate_of") == id1, out)
    code, out, _ = run("store", "unique content stored while ollama down", "note", env=dead)
    check("store proceeds unembedded without Ollama",
          code == 0 and "id" in out and out.get("embedded") is False, out)
    run("delete", str(out["id"]))
    code, out, _ = run("recall", "xyzzyqwerty", env=dead)
    check("empty signals when all unavailable",
          code == 0 and out["results"] == [] and out["signals"] == []
          and out.get("confidence") == "low" and isinstance(out.get("hint"), str), out)

    # --- error handling: JSON + exit 1, no traceback ---
    for name, args in [
        ("get not-found", ("get", "99999")),
        ("get bad id", ("get", "abc")),
        ("recall missing arg", ("recall",)),
        ("store missing content", ("store",)),
        ("link missing arg", ("link", "1")),
        ("update bad id", ("update", "abc", "--content", "x")),
        ("update bad kind", ("update", str(id1), "--kind", "bogus")),
        ("history not-found", ("history", "99999")),
        ("restore not-found", ("restore", "99999")),
        ("review bad kind", ("review", "30", "--kinds", "bogus")),
        ("similar not-found", ("similar", "99999")),
        ("similar bad threshold", ("similar", "1", "5", "1.5")),
        ("activity bad action", ("activity", "7", "20", "bogus")),
        ("show not-found", ("show", "99999")),
        ("unknown command", ("frobnicate",)),
    ]:
        code, out, err = run(*args)
        check(name, code == 1 and isinstance(out, dict) and "error" in out and not err,
              (code, out, err))

    # --- update / links ---
    code, out, _ = run("update", str(id1), "--content", "the capital of France is Paris, a city on the Seine")
    check("update content", code == 0 and out["content"].endswith("Seine"), out)
    code, out, _ = run("recall", "Seine")
    check("recall matches updated text", code == 0 and out["results"] and out["results"][0]["id"] == id1, out)

    code, out, _ = run("update", str(id1), "--tags", "geo,updated")
    con = sqlite3.connect(db)
    emb = con.execute("SELECT embedding FROM memories WHERE id=?", (id1,)).fetchone()[0]
    con.close()
    check("tags-only update keeps vector", code == 0 and emb is not None)

    # --- tags / tag filtering ---
    code, out, _ = run("store", "zebra tag filter fact", "fact", "ZZAlpha, zzbeta , zzalpha")
    tag_id = out["id"]
    code, out, _ = run("tags")
    by_tag = {t["tag"]: t["count"] for t in out.get("tags", [])}
    check("tags lists normalized counts", code == 0 and by_tag.get("zzalpha", 0) >= 1
          and by_tag.get("zzbeta", 0) >= 1 and out.get("scope") == "active", out)
    code, out, _ = run("recall", "zebra", "5", "", "--tag", "ZZALPHA")
    check("recall filters by tag", code == 0 and [r["id"] for r in out["results"]] == [tag_id], out)
    code, out, _ = run("recall", "zebra", "5", "", "--tag", "zzbeta")
    check("recall tag matches second tag", code == 0 and [r["id"] for r in out["results"]] == [tag_id], out)
    code, out, _ = run("recall", "zebra", "5", "", "--tag", "no-such-tag")
    check("recall tag no matches", code == 0 and out["results"] == [], out)
    code, out, _ = run("recall", "zebra", "5", "", "--tags", "zzalpha,zzbeta", "--tag-mode", "and")
    check("recall multi-tag and", code == 0 and [r["id"] for r in out["results"]] == [tag_id], out)
    code, out, _ = run("recall", "zebra", "5", "", "--tags", "zzalpha,no-such", "--tag-mode", "or")
    check("recall multi-tag or", code == 0 and [r["id"] for r in out["results"]] == [tag_id], out)
    code, out, _ = run("recall", "zebra", "5", "", "--source", "test-suite")
    check("recall source filter", code == 0
          and all(r["id"] != tag_id for r in out["results"]), out)
    code, out, _ = run("recall", "France", "5", "", "--since", "2999-01-01")
    check("recall since future empty", code == 0 and out["results"] == [], out)
    code, out, _ = run("store", "normalized tag opt-in temp note", "note", " A , b,A ", "", "--normalize-tags")
    nt_id = out["id"]
    code, out, _ = run("get", str(nt_id))
    check("store normalize_tags opt-in", code == 0 and out.get("tags") == "a, b", out)
    run("delete", str(nt_id))
    code, out, _ = run("list", "", "20", "--tag", "zzalpha")
    check("list filters by tag", code == 0 and any(m["id"] == tag_id for m in out)
          and all(m["id"] == tag_id for m in out), out)
    code, out, _ = run("list", "", "20", "--tag", "no-such-tag")
    check("list tag no matches", code == 0 and out == [], out)
    code, out, _ = run("retag", "zzalpha", "zzgamma")
    check("retag renames tag", code == 0 and out["changed"] == 1
          and out["memories"][0]["new_tags"] == "zzbeta, zzgamma", out)
    code, out, _ = run("list", "", "20", "--tag", "zzgamma")
    check("retag new tag filter works", code == 0
          and [m["id"] for m in out] == [tag_id], out)
    code, out, _ = run("tags")
    tag_names = [t["tag"] for t in out["tags"]]
    check("retag removes old tag", "zzalpha" not in tag_names and "zzgamma" in tag_names, tag_names)
    code, out, _ = run("retag", "zzbeta", "")
    check("retag empty new removes tag", code == 0
          and out["memories"][0]["new_tags"] == "zzgamma", out)
    code, out, _ = run("retag", "zzalpha", "zzalpha")
    check("retag rejects identical", code == 1 and "error" in out, out)
    run("delete", str(tag_id))

    code, out, _ = run("update", str(id1), "--kind", "decision", "--source", "test-edit")
    check("update kind+source", code == 0 and out["kind"] == "decision"
          and out["source"] == "test-edit", out)
    code, out, _ = run("history", str(id1))
    check("history records updates", code == 0 and len(out["revisions"]) == 3, out)
    rev = out["revisions"][0]
    ch = rev.get("changes", {})
    check("history captures changed fields", rev["action"] == "update"
          and ch.get("kind") == {"old": "fact", "new": "decision"}
          and ch.get("source") == {"old": "test-suite", "new": "test-edit"}
          and "content" not in ch, rev)
    code, out, _ = run("update", str(id1), "--content",
                       "the capital of France is Paris, a city on the Seine")
    check("no-op update adds no revision", code == 0
          and len(json.loads(subprocess.run(
              ["node", CLI, "history", str(id1)], capture_output=True, text=True,
              env=base_env).stdout)["revisions"]) == 3, out)
    code, out, _ = run("history", str(id1))
    rev_id = out["revisions"][0]["id"]
    code, out, _ = run("restore", str(rev_id))
    check("restore reverts revision", code == 0 and out.get("restored_revision") == rev_id
          and out.get("kind") == "fact" and out.get("source") == "test-suite", out)
    code, out, _ = run("history", str(id1))
    check("restore logs its own revision", code == 0 and len(out["revisions"]) == 4
          and out["revisions"][0]["changes"].get("kind")
          == {"old": "decision", "new": "fact"}, out)
    code, out, _ = run("activity", "1", "50", "update")
    check("activity revision feed + action filter", code == 0 and out["count"] >= 1
          and all(e["action"] == "update" for e in out["entries"]), out)

    code, out, _ = run("link", str(id1), str(id2))
    check("link", code == 0 and out.get("linked") == [id1, id2])
    code, out, _ = run("show", str(id1))
    check("show resolves links", code == 0 and out["links"] and out["links"][0]["id"] == id2)
    code, oout, _ = run("graph", str(id1), "1")
    check("graph returns nodes+edges", code == 0
          and {n["id"] for n in oout["nodes"]} >= {id1, id2}
          and {"source_id": id1, "target_id": id2} in oout["edges"], oout)
    code, oout, _ = run("orphans", "100")
    orphan_ids = [m["id"] for m in oout["memories"]]
    check("orphans excludes linked", code == 0 and id1 not in orphan_ids
          and id2 not in orphan_ids, oout)
    code, oout, _ = run("store", "merge source alpha fact", "fact")
    m1 = oout["id"]
    code, oout, _ = run("store", "merge source beta fact", "fact")
    m2 = oout["id"]
    code, oout, _ = run("merge", f"{m1},{m2}", "--content", "merged alpha beta fact")
    merged_id = oout.get("merged_id")
    check("merge stores+links+archives", code == 0 and merged_id
          and oout.get("linked") == [m1, m2] and oout.get("archived") == [m1, m2], oout)
    code, oout, _ = run("get", str(m1))
    check("merge archived originals", code == 0 and oout.get("archived_at"), oout)
    run("delete", str(m1))
    run("delete", str(m2))
    run("delete", str(merged_id))
    code, out, _ = run("unlink", str(id1), str(id2))
    check("unlink", code == 0 and out.get("unlinked") == 1)
    code, out, _ = run("link_many", str(id1), f"{id2},{id1},99999")
    check("link_many links valid targets", code == 0 and out["linked"] == [id2]
          and len(out["skipped"]) == 2, out)
    code, out, _ = run("link_many", str(id1), str(id2))
    check("link_many reports already linked", code == 0
          and out["already_linked"] == [id2] and out["linked"] == [], out)
    run("unlink", str(id1), str(id2))

    # --- delete / backfill ---
    code, out, _ = run("delete", str(id2))
    check("delete", code == 0 and out == {"deleted": 1})
    code, out, err = run("delete", str(id2))
    check("delete not-found", code == 1 and "error" in out and not err, (code, out, err))
    code, out, _ = run("backfill")
    check("backfill noop", code == 0 and out == {"embedded": 0, "pending": 0}, out)
    code, out, _ = run("backfill", "--force")
    check("backfill --force", code == 0 and out == {"embedded": 1, "pending": 0}, out)

    # --- review: stale preference/fact included, decision excluded ---
    con = sqlite3.connect(db)
    cur = con.execute("INSERT INTO memories (content, kind, created_at) VALUES ('old pref', 'preference', datetime('now','-45 days'))")
    pref_id = cur.lastrowid
    con.execute("INSERT INTO memories (content, kind, created_at) VALUES ('old decision', 'decision', datetime('now','-45 days'))")
    con.commit()
    con.close()
    code, out, _ = run("review", "30")
    kinds = {m["kind"] for m in out["memories"]}
    check("review flags stale preference", code == 0 and "preference" in kinds, out)
    check("review excludes decision", "decision" not in kinds, kinds)
    check("review excludes fresh rows", all(m["kind"] == "preference" for m in out["memories"]), out)
    check("review reports totals", out.get("total_candidates") == out.get("stale_candidates")
          and out.get("truncated") is False, out.get("total_candidates"))
    code, out, _ = run("review", "30", "--limit", "1", "--kinds", "preference,decision")
    check("review limit caps output", code == 0 and len(out["memories"]) == 1
          and out["total_candidates"] == 2 and out["truncated"] is True, out)
    code, out, _ = run("review", "1", "--kinds", "decision")
    check("review custom kinds includes decision", code == 0
          and out.get("kinds") == ["decision"]
          and any(m["kind"] == "decision" for m in out["memories"]), out)

    # --- archive / unarchive ---
    code, out, _ = run("archive", str(id1))
    check("archive", code == 0 and out.get("archived_at"), out)
    code, out, _ = run("recall", "Seine")
    check("recall excludes archived", code == 0 and all(r["id"] != id1 for r in out["results"]), out)
    code, out, _ = run("list")
    check("list excludes archived", all(r["id"] != id1 for r in out), out)
    code, out, _ = run("list", "", "20", "--archived")
    check("list --archived", any(r["id"] == id1 for r in out), out)
    code, out, _ = run("get", str(id1))
    check("get preserves archived", code == 0 and out["id"] == id1 and out["archived_at"], out)
    run("archive", str(pref_id))
    code, out, _ = run("review", "30")
    check("review excludes archived", all(m["id"] != pref_id for m in out["memories"]), out)
    code, out, _ = run("store", "the capital of France is Paris, a city on the Seine", "fact")
    check("dedupe ignores archived", code == 0 and "id" in out and out["id"] != id1, out)
    run("delete", str(out["id"]))
    code, out, err = run("archive", "99999")
    check("archive not-found", code == 1 and "error" in out and not err, (code, out, err))
    code, out, _ = run("unarchive", str(id1))
    check("unarchive", code == 0 and out.get("archived_at") is None, out)
    code, out, _ = run("recall", "Seine")
    check("recall restores unarchived", code == 0 and out["results"] and out["results"][0]["id"] == id1, out)
    code, out, _ = run("history", str(id1))
    acts = [r["action"] for r in out["revisions"]]
    check("history records archive/unarchive", code == 0
          and "archive" in acts and "unarchive" in acts, acts)
    code, out, _ = run("store", "tag normalize temp fact", "note", " Foo , bar , FOO ")
    norm_id = out["id"]
    code, out, _ = run("normalize_tags")
    norm_row = [m for m in out.get("memories", []) if m["id"] == norm_id]
    check("normalize_tags trims/lowercases/dedupes", code == 0 and norm_row
          and norm_row[0]["new_tags"] == "foo, bar", out)
    code, out, _ = run("get", str(norm_id))
    check("normalize_tags persisted", code == 0 and out.get("tags") == "foo, bar", out)
    run("delete", str(norm_id))

    # --- cluster ---
    fx = []
    for text in ("the capital of France is Paris",
                 "Paris is the capital city of France",
                 "France's capital city is Paris"):
        code, out, _ = run("store", text, "fact", "", "", "--no-dedupe")
        fx.append(out["id"])
    code, out, _ = run("cluster", "0.9", "2")
    clustered = {m["id"] for cl in out["clusters"] for m in cl["members"]}
    check("cluster groups related", set(fx) <= clustered, (sorted(clustered), fx))
    check("cluster excludes archived", pref_id not in clustered, clustered)
    check("cluster reports unembedded", out["unembedded"] == 1, out)

    # --- duplicates scan ---
    code, out, _ = run("duplicates", "0.9", "50", "fact")
    check("duplicates finds similar pairs", code == 0 and out["pairs_total"] >= 1
          and len(out["pairs"]) >= 1
          and all(p["similarity"] >= 0.9 for p in out["pairs"]), out)
    code, out, _ = run("duplicates", "1.5")
    check("duplicates rejects bad threshold", code == 1 and "error" in out, out)

    # --- similarity / doctor ---
    code, out, _ = run("similar", str(fx[0]), "5", "0.8")
    sim_ids = [r["id"] for r in out.get("results", [])]
    check("similar returns close neighbors", code == 0 and fx[0] not in sim_ids
          and len(sim_ids) >= 1 and any(i in fx[1:] for i in sim_ids)
          and all(r["similarity"] >= 0.8 for r in out["results"]), out)
    code, out, _ = run("similar", str(fx[0]), "5", "0", "summary")
    check("similar kind filter", code == 0
          and all(r["kind"] == "summary" for r in out["results"]), out)
    code, out, _ = run("doctor")
    check("doctor runs integrity checks", code == 0 and isinstance(out.get("ok"), bool)
          and out["checks"].get("fts_integrity_ok") is True
          and isinstance(out.get("issues"), list), out)
    code, out, _ = run("cluster", "0.9", "10")
    check("cluster min_size filters", out["clusters"] == [], out)
    for i in fx:
        run("delete", str(i))

    # --- backup rotation (isolated dir) ---
    bdir = os.path.join(tmp.name, "backups")
    os.makedirs(bdir)
    for i in range(3):
        open(os.path.join(bdir, f"memory-2020010{i}-000000.db"), "w").close()
    benv = {"MEM_BACKUP_DIR": bdir}
    code, out, _ = run("backup", "2", env=benv)
    check("backup keep=2 rotates", code == 0 and out.get("backups_kept") == 2, out)
    newest = sorted(glob.glob(os.path.join(bdir, "memory-*.db")))[-1]
    con = sqlite3.connect(newest)
    n = con.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    con.close()
    check("backup is valid sqlite", n >= 1, n)
    code, out, _ = run("backup", "0", env=benv)
    check("backup keep=0 deletes all", code == 0 and out.get("backups_kept") == 0, out)
    # Regression: fewer than `keep` backups must not be pruned (negative slice).
    run("backup", "7", env=benv)
    run("backup", "7", env=benv)
    kept = [f for f in glob.glob(os.path.join(bdir, "memory-*.db"))
            if os.path.getsize(f) > 0]
    check("backup keeps all under keep", len(kept) == 2, kept)
    mode = os.stat(kept[0]).st_mode & 0o777
    check("backup files are owner-only", mode == 0o600, oct(mode))
    code, out, _ = run("stats", env=benv)
    check("stats reports store health", code == 0 and out["total"] >= 2
          and out["active"] >= 1 and isinstance(out["by_kind"], dict)
          and out["links"] >= 0 and out["backups"]["count"] == 2
          and out["backups"]["latest_age_hours"] is not None, out)
    code, out, _ = run("export", env=benv)
    check("export writes json snapshot", code == 0
          and out["export"].startswith(bdir) and out["memories"] >= 1, out)
    with open(out["export"]) as fh:
        snap = json.load(fh)
    check("export valid json", isinstance(snap.get("memories"), list)
          and isinstance(snap.get("links"), list), list(snap))
    mode = os.stat(out["export"]).st_mode & 0o777
    check("export owner-only", mode == 0o600, oct(mode))
    code, out, _ = run("export", "--out", os.path.join(bdir, "exp-all.json"), "--archived",
                       env=benv)
    with open(out["export"]) as fh:
        snap_all = json.load(fh)
    check("export --archived includes archived", code == 0
          and snap_all["archived_included"] is True
          and len(snap_all["memories"]) > len(snap["memories"]),
          (len(snap_all["memories"]), len(snap["memories"])))
    code, out, _ = run("export", "--out", os.path.join(bdir, "exp-rev.json"), "--revisions",
                       "--archived", env=benv)
    with open(out["export"]) as fh:
        snap_rev = json.load(fh)
    check("export --revisions includes history", code == 0
          and isinstance(snap_rev.get("revisions"), list)
          and len(snap_rev["revisions"]) >= 1 and out.get("revisions_included") >= 1, out)
    con = sqlite3.connect(db)
    before_total = con.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    con.close()
    code, out, _ = run("import", os.path.join(bdir, "exp-all.json"))
    check("import dry-run reports no changes", code == 0 and out.get("dry_run") is True
          and out.get("would_insert") == len(snap_all["memories"]), out)
    con = sqlite3.connect(db)
    after_dry = con.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    con.close()
    check("import dry-run leaves db untouched", after_dry == before_total,
          (before_total, after_dry))
    code, out, _ = run("import", os.path.join(bdir, "exp-all.json"), "--apply", "--mode", "new_ids")
    con = sqlite3.connect(db)
    after_apply = con.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    con.close()
    check("import apply new_ids inserts", code == 0 and out.get("inserted") == len(snap_all["memories"])
          and after_apply == before_total + out["inserted"], out)
    code, out, _ = run("reindex")
    check("reindex rebuilds fts + backfills", code == 0 and out.get("fts_rebuilt") is True
          and isinstance(out.get("embedding_after"), dict), out)

    # --- WAL ---
    mode = sqlite3.connect(db).execute("PRAGMA journal_mode").fetchone()[0]
    check("WAL enabled", mode == "wal", mode)

    # --- recall fails fast when Ollama hangs (2 endpoints x 10s) ---
    class Hang(BaseHTTPRequestHandler):
        def do_POST(self):
            time.sleep(300)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Hang)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    hurl = f"http://127.0.0.1:{srv.server_address[1]}"
    t0 = time.monotonic()
    code, out, _ = run("recall", "France capital", env={"MEM_OLLAMA_URL": hurl})
    elapsed = time.monotonic() - t0
    srv.shutdown()
    check("recall falls back to BM25 when Ollama hangs",
          code == 0 and out["results"] and out["results"][0]["id"] == id1, out)
    check("degraded recall reports bm25 only", out.get("signals") == ["bm25"], out)
    check("recall fail-fast (~10s, 1x timeout not 2x)", 8 <= elapsed < 20, f"{elapsed:.1f}s")

    # --- rerank via stdin (skipped without the venv) ---
    data_dir = os.environ.get("MCP_MEMORY_DIR") or os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share"), "mcp-memory")
    venv_py = os.path.join(data_dir, "venv", "bin", "python")
    if os.path.exists(venv_py):
        code, out, err = run("recall", "France capital", "5", "", "--rerank", timeout=300)
        check("recall --rerank (stdin IPC)",
              code == 0 and out["results"] and out["results"][0]["id"] == id1, (code, out, err))
        check("rerank signal reported", "rerank" in out.get("signals", []), out)
    else:
        print("SKIP recall --rerank (.venv missing)")

    # --- hot profile tools (isolated MCP_MEMORY_DIR) ---
    hdir = os.path.join(tmp.name, "hot-memory")
    henv = {"MCP_MEMORY_DIR": hdir}
    code, out, _ = run("hot_get", env=henv)
    check("hot_get missing profile", code == 0 and out.get("exists") is False
          and out.get("content") == "", out)
    code, out, _ = run("hot_set", "line1", env=henv)
    check("hot_set creates profile", code == 0 and out.get("exists") is True
          and out.get("chars") == 5 and out.get("changed") is True
          and out.get("previous_revision") is None, out)
    hpath = os.path.join(hdir, "hot_profile.md")
    check("hot profile owner-only", (os.stat(hpath).st_mode & 0o777) == 0o600,
          oct(os.stat(hpath).st_mode & 0o777))
    code, out, _ = run("hot_append", "line2", env=henv)
    check("hot_append adds newline", code == 0
          and out.get("previous_revision") == 1, out)
    code, out, _ = run("hot_get", env=henv)
    check("hot_append content", code == 0 and out.get("content") == "line1\nline2\n", out)
    code, out, _ = run("hot_set", "line1 revised", env=henv)
    code, hist, _ = run("hot_history", "10", env=henv)
    check("hot_history logs previous profiles", code == 0 and len(hist["revisions"]) == 2
          and hist["revisions"][0]["revision_id"] == 2
          and hist["revisions"][0]["content"] == "line1\nline2\n", hist)
    code, out, _ = run("hot_restore", "1", env=henv)
    check("hot_restore restores revision", code == 0 and out.get("restored_revision") == 1
          and out.get("chars") == 5, out)
    code, out, _ = run("hot_get", env=henv)
    check("hot_restore content", code == 0 and out.get("content") == "line1", out)
    code, hist, _ = run("hot_history", "10", env=henv)
    check("hot_restore logs pre-restore content", code == 0
          and hist["revisions"][0]["content"] == "line1 revised", hist)
    code, out, _ = run("brief", "7", "5", env=henv)
    check("brief bundles hot profile + stats + activity", code == 0
          and out.get("hot_profile", {}).get("content") == "line1"
          and isinstance(out.get("stats"), dict) and isinstance(out.get("recent_activity"), list), out)
    code, out, _ = run("hot_restore", "99999", env=henv)
    check("hot_restore missing revision", code == 1 and "error" in out, out)

    # --- synthesis bundles: analyze_patterns / find_gaps / summarize_recent ---
    code, o1, _ = run("store", "solanum tomatoes need full sun and daily watering", "note", "garden", "", "--no-dedupe")
    code, o2, _ = run("store", "solanum tomatoes grow best in raised beds with compost", "note", "garden", "", "--no-dedupe")
    check("store synthesis fixtures", code == 0 and o1.get("id") and o2.get("id"), (o1, o2))
    code, out, _ = run("analyze_patterns", "solanum tomatoes", "10")
    check("analyze_patterns bundle", code == 0 and out.get("matched", 0) >= 2
          and "pattern" in out.get("instruction", "").lower()
          and any("solanum tomatoes" in m.get("content", "") for m in out.get("memories", [])), out)
    code, out, _ = run("find_gaps", "solanum tomatoes", "10")
    check("find_gaps bundle", code == 0 and out.get("matched", 0) >= 2
          and "gap" in out.get("instruction", "").lower()
          and any(t.get("tag") == "garden" and t.get("count", 0) >= 2 for t in out.get("top_tags", [])), out)
    code, out, _ = run("summarize_recent", "7", "100")
    check("summarize_recent bundle", code == 0 and out.get("count", 0) >= 2
          and "digest" in out.get("instruction", "").lower()
          and any(m.get("id") == o1["id"] for m in out.get("memories", [])), out)
    run("delete", str(o1["id"]))
    run("delete", str(o2["id"]))

    tmp.cleanup()
    print("\n" + ("ALL PASS" if not fails else f"FAILURES: {fails}"))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())