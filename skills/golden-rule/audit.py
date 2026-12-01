#!/usr/bin/env python3
# Where the past days' coding time, tokens, and bottlenecks went across every app
# (from Claude transcripts and the unified ~/.agents/work-on-code-runs.jsonl log).
#   python3 -I audit.py [days=8] [project-substring]
import glob, json, os, re, sys, time, statistics as st
from collections import Counter, defaultdict
from datetime import datetime
from multiprocessing import Pool

DAYS = float(sys.argv[1]) if len(sys.argv) > 1 else 8
ONLY = sys.argv[2] if len(sys.argv) > 2 else ""
CUT = time.time() - DAYS * 86400
CATS = [("review.ts", r"review\.ts\b"), ("land.ts / lock", r"land(\.ts|-lock\.sh)"), ("codex exec", r"\bcodex\s+exec\b"),
        ("agy", r"(?:^|[;&|]\s*)agy\b"),
        ("git push (pre-push check)", r"\bgit\s+push\b"), ("check", r"check\.sh|bun run check"),
        ("tests", r"bun test|vitest|jest|pytest"), ("wait loop", r"\bsleep\s+\d|until\b.*;\s*do"),
        ("git merge base", r"git\s+(merge|pull)\b.*\b(origin/)?(main|master)\b"),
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
    for c, ds in sorted(C.items(), key=lambda a: -sum(a[1]))[:15]:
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

    by_app = Counter(r.get("app", "unknown") for r in runs)
    print("\nwork-on-code events by app:")
    for app, cnt in by_app.most_common():
        print(f"  {cnt:5d}  {app}")

    reviews = [r for r in runs if r.get("event", "review") == "review"]
    if reviews:
        print("\nreview.ts by kind / provider / model:")
        grouped = defaultdict(list)
        for r in reviews:
            grouped[(r.get("kind", "?"), r.get("provider", "?"), r.get("model", "?"))].append(r)
        for (kind, prov, model), rs in sorted(grouped.items(), key=lambda a: -len(a[1])):
            ds = [r["seconds"] for r in rs if isinstance(r.get("seconds"), (int, float))]
            reworks = sum(1 for r in rs if r.get("verdict") == "rework needed")
            errs = sum(1 for r in rs if r.get("outcome") == "error")
            tot_tok = sum((r.get("tokens") or {}).get("input", 0) + (r.get("tokens") or {}).get("output", 0) + (r.get("tokens") or {}).get("cacheRead", 0) for r in rs)
            tok_s = f", {tot_tok / 1e6:.1f}M tok" if tot_tok else ""
            med = f"median {st.median(ds) / 60:.1f}m, total {sum(ds) / 3600:.1f}h" if ds else "no timing"
            print(f"  {kind:8s} {prov}/{model}: n={len(rs)} ({med}, rework={reworks}, err={errs}{tok_s})")

    lands = [r for r in runs if r.get("event") == "land"]
    if lands:
        outcomes = Counter(r.get("outcome", "?") for r in lands)
        ds = [r["seconds"] for r in lands if isinstance(r.get("seconds"), (int, float))]
        med = f", median {st.median(ds):.0f}s" if ds else ""
        print(f"\nland.ts: n={len(lands)}{med} — " + ", ".join(f"{k}={v}" for k, v in outcomes.most_common()))

    gates = [r for r in runs if r.get("event") == "gate"]
    if gates:
        bypasses = sum(1 for r in gates if r.get("outcome") == "bypassed_poc")
        denials = [r for r in gates if r.get("outcome") != "bypassed_poc"]
        reasons = Counter((r.get("app", "unknown"), str(r.get("why", ""))[:70]) for r in denials)
        print(f"\ngate: denials={len(denials)}, poc_bypasses={bypasses}")
        for (app, why), cnt in reasons.most_common(5):
            print(f"  {cnt:4d}  [{app}] {why}")

    wfs = [r for r in runs if r.get("event") == "workflow"]
    if wfs:
        tracks = Counter(r.get("track", "?") for r in wfs)
        reworks = sum(r.get("reworkRounds", 0) for r in wfs)
        print(f"\nworkflows: n={len(wfs)} (rework rounds={reworks}) — " + ", ".join(f"{k}={v}" for k, v in tracks.most_common()))
