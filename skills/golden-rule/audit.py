#!/usr/bin/env python3
# Where the past days' coding time, tokens, and debt verdicts went across every app
# (from Claude transcripts and ~/.agents/work-on-code-runs.jsonl).
#   python3 -I audit.py [days=8] [project-substring]
import glob, json, os, re, sys, time, statistics as st
from collections import Counter, defaultdict
from datetime import datetime
from multiprocessing import Pool

DAYS = float(sys.argv[1]) if len(sys.argv) > 1 else 8
ONLY = sys.argv[2] if len(sys.argv) > 2 else ""
CUT = time.time() - DAYS * 86400
CATS = [("git push (pre-push check)", r"\bgit\s+push\b"), ("check", r"check\.sh|bun run check"),
        ("tests", r"bun test|vitest|jest|pytest"), ("wait loop", r"\bsleep\s+\d|until\b.*;\s*do"),
        ("build/simulator", r"xcodebuild|eas build|expo run|agent-device|simctl")]

def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()

def mine(path):
    if os.path.getmtime(path) < CUT:
        return None
    pending, tools, seen, tok = {}, [], set(), {}
    for line in open(path, errors="ignore"):
        try:
            r = json.loads(line); T = ts(r["timestamp"])
        except Exception:
            continue
        if T < CUT:
            continue
        m = r.get("message") or {}
        if r.get("type") == "assistant":
            u = m.get("usage") or {}
            if m.get("id") not in seen and u:
                seen.add(m.get("id")); k = m.get("model")
                tok[k] = tok.get(k, 0) + sum(u.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
            for c in m.get("content") or []:
                if isinstance(c, dict) and c.get("type") == "tool_use":
                    i = c.get("input") or {}
                    k = next((n for n, rx in CATS if re.search(rx, i.get("command", ""))), None) if c["name"] == "Bash" else c["name"]
                    if k and not i.get("run_in_background"):
                        pending[c["id"]] = (T, k)
        elif r.get("type") == "user" and isinstance(m.get("content"), list):
            for c in m["content"]:
                p = isinstance(c, dict) and pending.pop(c.get("tool_use_id"), None)
                if p:
                    tools.append((p[1], T - p[0]))
    return dict(sub="/subagents/" in path, tok=tok, tools=tools)

if __name__ == "__main__":
    files = [p for base in ("~/.claude", "~/.claude_overflow")
             for p in glob.glob(os.path.expanduser(f"{base}/projects/*/**/*.jsonl"), recursive=True) if ONLY in p]
    with Pool(4) as pool:
        S = [s for s in pool.imap_unordered(mine, files, chunksize=8) if s]
    tok = defaultdict(int); n = defaultdict(int); C = defaultdict(list)
    for s in S:
        for model, t in s["tok"].items():
            k = ("subagent " if s["sub"] else "main ") + str(model); tok[k] += t; n[k] += 1
        for c, d in s["tools"]:
            C[c].append(d)
    print(f"{len(S)} Claude transcripts, last {DAYS:g} days{' in ' + ONLY if ONLY else ''}\n\ntokens read (input + cache):")
    for k, v in sorted(tok.items(), key=lambda a: -a[1])[:8]:
        print(f"  {v / 1e9:6.2f}B  {n[k]:5d} transcripts  {k}")
    print("\nforeground tool time:")
    for c, ds in sorted(C.items(), key=lambda a: -sum(a[1]))[:12]:
        print(f"  {sum(ds) / 3600:6.1f}h  n={len(ds):5d}  median {st.median(ds):4.0f}s  {c}")

    log = os.path.expanduser("~/.agents/work-on-code-runs.jsonl")
    runs = []
    for l in open(log) if os.path.exists(log) else []:
        try:
            r = json.loads(l)
            if ts(r["at"]) >= CUT and ONLY in str(r.get("pr") or r.get("cwd") or ""):
                runs.append(r)
        except Exception:
            pass
    if not runs:
        sys.exit(0)

    prs = [r for r in runs if r.get("event") in ("pr", "workflow")]
    if prs:
        print("\ngolden-rule / orchestrate-code events by app:")
        for app, cnt in Counter(r.get("app", "unknown") for r in prs).most_common():
            print(f"  {cnt:5d}  {app}")
        verdicts = Counter(r.get("verdict", "unknown") for r in prs)
        issues = sum(len(r.get("issues") or []) for r in prs)
        ds = [r["seconds"] for r in prs if isinstance(r.get("seconds"), (int, float))]
        med = f", median {st.median(ds) / 60:.1f}m" if ds else ""
        print(f"\nPRs / workflows: n={len(prs)}{med}, tracked debt issues={issues}")
        for v, cnt in verdicts.most_common():
            print(f"  {cnt:5d}  {v}")

        reviewed = [r for r in prs if r.get("reviewer")]
        if reviewed:
            print("\nPR verdicts by reviewer:")
            for reviewer, count in Counter(r["reviewer"] for r in reviewed).most_common():
                outcomes = Counter(r.get("verdict", "unknown") for r in reviewed if r["reviewer"] == reviewer)
                print(f"  n={count:5d}  {reviewer}: " + ", ".join(f"{v}={n}" for v, n in sorted(outcomes.items())))

    legacy = [r for r in runs if r.get("event", "review") == "review"]
    if legacy:
        print("\nlegacy review.ts runs:")
        for kind in ("advisory", "full", "confirm", "land"):
            ds = [r["seconds"] for r in legacy if r.get("kind") == kind and isinstance(r.get("seconds"), (int, float))]
            if ds:
                print(f"  {kind:8s} n={len(ds):4d}  median {st.median(ds) / 60:.1f}m  total {sum(ds) / 3600:.1f}h")
