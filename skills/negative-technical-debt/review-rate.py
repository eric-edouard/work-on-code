#!/usr/bin/env python3
# How much independent reviews still catch, per day: from each merged PR's `## Debt verdict` on GitHub.
# A falling "found/PR" or "found/kLOC" means the gates are taking over the reviews' job.
#   python3 -I review-rate.py [days=14] [owner,...=you on gh] [repo-substring]   (output stays local)
import json, re, subprocess, sys
from collections import defaultdict
from datetime import date, timedelta

DAYS = int(sys.argv[1]) if len(sys.argv) > 1 else 14
OWNERS = ((sys.argv[2:3] or [""])[0] or subprocess.run(["gh", "api", "user", "--jq", ".login"], capture_output=True, text=True).stdout.strip()).split(",")
ONLY = sys.argv[3] if len(sys.argv) > 3 else ""
SINCE = (date.today() - timedelta(days=DAYS)).isoformat()

def gh(*args):
    return json.loads(subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout or "[]")

def field(body, name):
    m = re.search(rf"^{name}:(.*)$", body, re.M)
    return m.group(1) if m else ""

def row(pr, body):
    fixes = len(re.findall(r"\b[0-9a-f]{7,40}\b", field(body, "Fixes after review")))
    issues = len(re.findall(r"(?:#|/issues/)\d+|\b[A-Z]+-\d+\b", field(body, "Tracked issues")))
    risk = field(body, "Risk") or field(body, "Track")  # Track: was the old name
    track = next((t for t in ("strict", "normal") if t in risk.replace("default", "normal")), "other")
    return pr["mergedAt"][:10], track, pr["additions"] + pr["deletions"], fixes, issues

def summary(rows):
    n = len(rows); kloc = sum(r[2] for r in rows) / 1000; fixes = sum(r[3] for r in rows); issues = sum(r[4] for r in rows)
    fixed = sum(1 for r in rows if r[3]); found = fixes + issues
    return (f"{n:4} PRs {kloc:7.1f} kLOC  fixed-after-review {fixed:3} ({100 * fixed // n:2}%)  "
            f"fix-commits {fixes:3}  debt-issues {issues:3}  found/PR {found / n:.2f}  found/kLOC {found / max(kloc, 0.1):.2f}")

if __name__ == "__main__":
    repos = sorted({p["repository"]["nameWithOwner"] for o in OWNERS for p in gh(
        "search", "prs", "--owner", o, "--merged", "--merged-at", f">={SINCE}", '"Debt verdict"',
        "--limit", "1000", "--json", "repository")} - {""})
    rows = defaultdict(list)
    for repo in (r for r in repos if ONLY in r):
        for pr in gh("pr", "list", "-R", repo, "--state", "merged", "--limit", "1000", "--search", f"merged:>={SINCE}",
                     "--json", "body,mergedAt,additions,deletions"):
            parts = re.split(r"(?m)^## Debt verdict\b", pr["body"], maxsplit=1)
            if len(parts) > 1:
                rows[repo].append(row(pr, parts[1]))
    for repo, rs in sorted(rows.items()):
        print(f"\n{repo}   total: {summary(rs)}")
        for day in sorted({r[0] for r in rs}):
            for track in sorted({r[1] for r in rs if r[0] == day}):
                print(f"  {day} {track:8} {summary([r for r in rs if r[0] == day and r[1] == track])}")
