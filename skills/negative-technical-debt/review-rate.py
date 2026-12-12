#!/usr/bin/env python3
# Local report. GitHub contributes merged verdicts, never receives local events.
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

PR = re.compile(r"https://github\.com/([a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*)/pull/([1-9][0-9]*)/?", re.I)
REPO = re.compile(r"[a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*", re.I)
GATE = re.compile(r"[a-z0-9][a-z0-9_.-]{0,79}", re.I)
TREE = re.compile(r"dirty|[a-f0-9]{40}|[a-f0-9]{64}")
MODEL = re.compile(r"[a-z0-9][a-z0-9_.:-]*(?:/[a-z0-9][a-z0-9_.:-]*)?", re.I)
UUID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", re.I)
STAGES = ("sourcing", "plan", "plan-review", "build", "review", "fix", "wait")
CATEGORIES = ("bug", "invariant", "coverage", "debt")
DISPOSITIONS = ("fix-now", "track", "fixed-by-reviewer")
UNKNOWN = "unknown"


def match(pattern, value):
    return pattern.fullmatch(value) if isinstance(value, str) else None


def canonical_pr(value):
    m = match(PR, value)
    return f"https://github.com/{m[1].lower()}/pull/{m[2]}" if m else None


def repo_of(pr):
    return PR.fullmatch(pr)[1]


def read_runs(path=None):
    path = path or Path.home() / ".agents/work-on-code-runs.jsonl"
    try:
        with path.open(encoding="utf-8", errors="replace") as stream:
            rows, skipped = [], 0
            for line in stream:
                try:
                    row = json.loads(line)
                    at = datetime.fromisoformat(row["at"].replace("Z", "+00:00"))
                    if not at.tzinfo:
                        raise ValueError("missing timezone")
                    rows.append((at.astimezone(timezone.utc), row))
                except (ValueError, TypeError, AttributeError, KeyError):
                    skipped += 1
            return rows, skipped
    except FileNotFoundError:
        return [], 0


def gh(*args):
    return json.loads(subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout or "[]")


def field(body, name):
    m = re.search(rf"^{name}:[ \t]*(.*)$", body, re.M)
    return m[1].strip() if m else ""


def section(body, name, subheadings=()):
    body = (body or "").replace("\r\n", "\n")
    start = None
    for heading in re.finditer(r"(?m)^(#{1,2})[ \t]+(.+)$", body):
        level, title = heading[1], heading[2].strip()
        if start is None:
            if level == "##" and title == name:
                start = heading.end()
        elif level == "#" or title not in subheadings:
            return body[start:heading.start()]
    return body[start:] if start is not None else ""


def records(body, name):
    try:
        rows = json.loads(field(body, name))
        if isinstance(rows, list) and all(isinstance(row, dict) for row in rows):
            return rows
    except ValueError:
        pass
    return None


def findings(verdict):
    rows = records(verdict, "Findings")
    if rows is None:
        return None
    compound = dict(re.findall(r"(?:^|; )(?P<id>F[1-9][0-9]*) \[(exact|judgment|none)\]:", field(verdict, "Compound")))
    fixes = field(verdict, "Fixes after review")
    builder_fixes = {key for ids in re.findall(r"\b[0-9a-f]{7,64} \[(F[1-9][0-9]*(?:,F[1-9][0-9]*)*)\]", fixes)
                     for key in ids.split(",")}
    found = {}
    for row in rows:
        key, category, disposition = (row.get(k) for k in ("id", "category", "disposition"))
        if not match(re.compile(r"F[1-9][0-9]*"), key) or category not in CATEGORIES or disposition not in DISPOSITIONS:
            return None
        if disposition == "fix-now" and key in builder_fixes:
            disposition = "fixed-by-builder"
        severity = row.get("severity")
        value = (category, disposition, compound.get(key, UNKNOWN) if disposition != "track" else None,
                 severity if severity in ("P0", "P1", "P2", "P3") else UNKNOWN)
        if key in found and found[key] != value:
            return None
        found[key] = value
    return list(found.values())


def escapes(body):
    rows = records(section(body, "Escaped bugs"), "Escapes")
    if rows is None:
        return {}
    result = {}
    for row in rows:
        evidence = row.get("evidence")
        if not match(re.compile(r"https://[a-z0-9.-]+/[^\s<>\x00-\x1f\x7f]+", re.I), evidence):
            continue
        introducing = canonical_pr(row.get("introducedBy"))
        missed = row.get("missedControl")
        result[evidence] = (introducing, missed if missed in ("gate", "review", "both", "other") else UNKNOWN)
    return result


def risk_of(value):
    m = re.match(r"(strict|normal|default)\b", value or "") if isinstance(value, str) else None
    return m[1].replace("default", "normal") if m else UNKNOWN


def model_of(value):
    return value if match(MODEL, value) else UNKNOWN


def int_at_least_zero(value):
    return type(value) is int and 0 <= value < 2**53


def counter(row):
    value = row.get("counter")
    if isinstance(value, dict) and match(re.compile(r"[a-f0-9]{64}"), value.get("source")) and int_at_least_zero(value.get("tokens")):
        return value


PARTS = ("cached", "uncached", "output")


def token_delta(start, end):
    for sample in (start, end):
        if "sample" in sample and not int_at_least_zero(sample["sample"]):
            return {}
    if "sample" in start and "sample" in end and end["sample"] <= start["sample"]:
        return {}
    total = end["tokens"] - start["tokens"]
    if total < 0:
        return {}
    result = {"tokens": total}
    for sample in (start, end):
        split = sample.get("split")
        if not isinstance(split, dict) or not all(int_at_least_zero(split.get(k)) for k in PARTS):
            return result
        if sum(split[k] for k in PARTS) != sample["tokens"]:
            return result
    delta = {k: end["split"][k] - start["split"][k] for k in PARTS}
    return {**result, **delta} if min(delta.values()) >= 0 else {}


def assignment(row):
    options = {
        "builder": "reuse|compact|fresh",
        "reason": "initial|relevant|capacity|failure|scope|stale|unavailable|rediscovery",
        "compaction": "confirmed|failed|unsupported|unconfirmed",
        "context": "100|[1-9]?[0-9]",
        "attempt": "[1-9][0-9]{0,5}",
        "escalated": "yes|no",
    }
    return " ".join(f"{key}={row[key]}" + ("%" if key == "context" else "")
                    for key, pattern in options.items() if match(re.compile(pattern), row.get(key)))


def measured_stages(rows, links):
    starts, ends = {}, {}
    for at, row in rows:
        if row.get("event") != "stage":
            continue
        if match(UUID, row.get("span")) and row.get("stage") in STAGES:
            starts.setdefault(row["span"], (at, row))
        elif match(UUID, row.get("end")):
            ends.setdefault(row["end"], (at, row))

    by_source = defaultdict(list)
    spans = []
    for key, (at, row) in starts.items():
        run = row.get("run")
        pr = canonical_pr(row.get("pr")) or (links.get(run) if match(UUID, run) else None)
        end_at, end_row = ends.get(key, (None, {}))
        seconds = (end_at - at).total_seconds() if end_at and end_at >= at else None
        tokens = {}
        stage = row["stage"]
        start_counter, end_counter = counter(row), counter(end_row)
        if stage not in ("wait", "plan-review") and seconds is not None and start_counter and end_counter:
            source = start_counter["source"]
            if source == end_counter["source"]:
                tokens = token_delta(start_counter, end_counter)
                by_source[source].append((at, end_at, key))
        repo = row.get("repo")
        shared = row.get("shared") == "yes" and stage in ("sourcing", "plan", "plan-review") and bool(match(UUID, run))
        if shared:
            pr = None
        details = assignment(row)
        if stage in ("plan-review", "review"):
            rubric = "v2" if row.get("rubric") == "v2" else UNKNOWN
            details = f"rubric={rubric} {details}".rstrip()
        if stage == "plan-review" and seconds is not None:
            result, questions = end_row.get("result"), end_row.get("questions")
            if result in ("passes", "reshape") and match(re.compile(r"0|[1-9][0-9]{0,2}"), questions):
                details += f" result={result} questions={questions}"
            else:
                details += " result=unknown"
        spans.append((key, pr, repo.lower() if match(REPO, repo) else "", at.date(), stage,
                      seconds, tokens, model_of(row.get("model")), details, shared))

    overlapping = set()
    for intervals in by_source.values():
        latest_end, latest_key = None, None
        for at, end_at, key in sorted(intervals):
            if latest_end and at < latest_end:
                overlapping.update((latest_key, key))
            if not latest_end or end_at > latest_end:
                latest_end, latest_key = end_at, key
    for key, pr, repo, day, stage, seconds, tokens, model, details, shared in spans:
        yield pr, repo, day, stage, (seconds, {} if key in overlapping else tokens, model, details), shared


def merged_prs(since, owners, only):
    owners = owners or gh("api", "user")["login"]
    repos = sorted({p["repository"]["nameWithOwner"] for owner in owners.split(",")
                    for heading in ('"Debt verdict"', '"Escaped bugs"') for p in gh(
                        "search", "prs", "--owner", owner, "--merged", "--merged-at", f">={since}", heading,
                        "--limit", "1000", "--json", "repository") if p["repository"]["nameWithOwner"]})
    for repo in repos:
        if only in repo.lower():
            yield from gh("pr", "list", "-R", repo, "--state", "merged", "--limit", "1000", "--search", f"merged:>={since}",
                          "--json", "url,body,mergedAt,additions,deletions")


def cost(values, unit):
    known = [value for value in values if value is not None]
    total = "missing"
    if known:
        value = sum(known)
        total = str(value) if unit == "" else f"{value:.3f}".rstrip("0").rstrip(".") + unit
    return f"{total} ({len(known)}/{len(values)}{' partial' if 0 < len(known) < len(values) else ''})"


def print_stages(stages, shared=False):
    for stage in STAGES:
        spans = stages.get(stage, [])
        if not spans:
            if not shared and stage != "plan-review":
                print(f"      {stage} missing (no start)")
            continue
        timing = cost([s[0] for s in spans], "s")
        summary = [f"      {stage} {timing}"]
        if stage != "wait":
            for key in ("tokens", *PARTS):
                summary.append(f"{key} {cost([s[1].get(key) for s in spans], '')}")
        print(" | ".join(summary))
        for _, _, model, details in spans:
            if details or stage == "sourcing" or shared:
                print(f"        {model} {details}".rstrip())


def report(rows, merged, since, only="", skipped=0):
    prs, links, conflicts = {}, {}, set()
    gates = defaultdict(Counter)
    seen_gates = set()
    rows = sorted(rows, key=lambda item: item[0])
    for at, row in rows:
        day, event = at.date(), row.get("event")
        pr, repo, gate, code = canonical_pr(row.get("pr")), row.get("repo"), row.get("gate"), row.get("code")
        tree = row.get("tree")
        if (event == "gate" and day >= since and match(REPO, repo) and only in repo.lower()
                and match(GATE, gate) and match(TREE, tree) and type(code) is int and code > 0):
            entry = (at, repo.lower(), gate, code, tree, str(row.get("app")))
            if entry not in seen_gates:
                gates[repo.lower(), day][gate, code] += 1
                seen_gates.add(entry)
        if not pr or only not in repo_of(pr):
            continue
        if event in ("link", "pr"):
            prs[pr] = {**prs.get(pr, {}), **row, "day": day}
        run = row.get("run")
        if event == "link" and match(UUID, run):
            if links.setdefault(run, pr) != pr:
                conflicts.add(run)
    for run in conflicts:
        del links[run]

    for item in merged:
        pr = canonical_pr(item.get("url"))
        if not pr or only not in repo_of(pr):
            continue
        body = item.get("body") or ""
        verdict = section(body, "Debt verdict", ("Fix now", "Track as debt issue"))
        escaped = escapes(body)
        if pr in prs or verdict or escaped:
            prs[pr] = {**prs.get(pr, {}), "day": datetime.fromisoformat(item["mergedAt"]).astimezone(timezone.utc).date(),
                       "debt": verdict, "escapes": escaped, "loc": item["additions"] + item["deletions"]}

    stages = defaultdict(lambda: defaultdict(list))
    shared = defaultdict(lambda: defaultdict(list))
    unlinked = 0
    for pr, repo, day, stage, span, is_shared in measured_stages(rows, links):
        if pr and only in repo_of(pr):
            prs.setdefault(pr, {"day": day})
            stages[pr][stage].append(span)
        elif pr is None and day >= since and only in repo:
            if is_shared:
                shared[repo or "(cross-repo)", day][stage].append(span)
            else:
                unlinked += 1

    groups = defaultdict(list)
    for pr, item in prs.items():
        if item["day"] >= since:
            verdict = item.get("debt", "")
            risk = risk_of(field(verdict, "Risk") or field(verdict, "Track") or item.get("risk"))
            groups[repo_of(pr), item["day"], risk].append(pr)

    print(f"Daily workflow report since {since} UTC | unreadable rows {skipped} | unlinked stage starts {unlinked}")
    print("PRs use merge day when available. Timing and token coverage is measured spans / recorded starts.")
    for repo, day in sorted({key[:2] for key in groups} | gates.keys() | shared.keys()):
        gate_counts = gates.get((repo, day), {})
        print(f"\n{repo}  {day}  gate failures {sum(gate_counts.values())} recorded")
        for (gate, code), count in sorted(gate_counts.items()):
            print(f"  {gate} (exit {code}) {count}")
        if (repo, day) in shared:
            print("  Shared work")
            print_stages(shared[repo, day], shared=True)
        for _, _, risk in sorted(key for key in groups if key[:2] == (repo, day)):
            group = sorted(groups[repo, day, risk])
            breakdown = Counter()
            findings_coverage = Counter()
            finding_counts = Counter()
            legacy_fixes = legacy_fixed_prs = legacy_issues = legacy_prs = legacy_loc = 0
            for pr in group:
                item = prs[pr]
                verdict = item.get("debt", "")
                size = field(verdict, "Size") or item.get("size", UNKNOWN)
                size = size if size in ("small", "medium", "big") else UNKNOWN
                stage_models = {stage: sorted({m for _, _, m, _ in spans if m != UNKNOWN}) for stage, spans in stages[pr].items()}
                builder = ", ".join(stage_models.get("build", [])) or model_of(item.get("model") or field(verdict, "Signed").split(" ", 1)[0])
                reviewer = ", ".join(stage_models.get("review", [])) or model_of(field(verdict, "Reviewed-by").split(" ", 1)[0])
                breakdown[size, builder, reviewer] += 1
                found = findings(verdict)
                findings_coverage["measured" if found is not None else "missing"] += 1
                if found is not None:
                    finding_counts.update(found)
                elif verdict:
                    legacy_prs += 1
                    legacy_loc += item["loc"]
                    fixes = len(re.findall(r"\b[0-9a-f]{7,64}\b", field(verdict, "Fixes after review")))
                    legacy_fixes += fixes
                    legacy_fixed_prs += bool(fixes)
                    legacy_issues += len(re.findall(r"(?:#|/issues/)\d+|\b[A-Z]+-\d+\b", field(verdict, "Tracked issues")))
            escaped_count = sum(len(prs[pr].get("escapes", {})) for pr in group)
            print(f"  {risk} | {len(group)} PRs | findings coverage {findings_coverage['measured']}/{len(group)} | escaped bugs documented {escaped_count}")
            for (size, builder, reviewer), count in sorted(breakdown.items()):
                print(f"    {size} | builder {builder} | reviewer {reviewer} | {count} PRs")
            for (category, disposition, gateability, severity), count in sorted(finding_counts.items()):
                print(f"    {category} / {disposition} / gateability {gateability or 'n/a'} | {count} | severity {severity}")
            if legacy_prs:
                print(f"    legacy proxies | {legacy_prs} verdicts, {legacy_loc / 1000:g} kLOC, {legacy_fixes} fix commits across {legacy_fixed_prs} PRs, {legacy_issues} debt issues")
            for pr in group:
                item = prs[pr]
                print(f"    {pr}")
                print_stages(stages[pr])
                for evidence, (introducing, missed) in sorted(item.get("escapes", {}).items()):
                    print(f"      escaped bug {evidence} | introducing PR {introducing or UNKNOWN} | missed control {missed}")


if __name__ == "__main__":
    # Positional arguments are kept for the existing CLI. --local never calls gh.
    local = "--local" in sys.argv[1:]
    args = [arg for arg in sys.argv[1:] if arg != "--local"]
    if len(args) > 3 or "--help" in args:
        print("usage: python3 -I review-rate.py [days=14] [owner,...] [repo-substring] [--local]")
        sys.exit(0 if "--help" in args else 1)
    days, owners, only = (args + [None] * 3)[:3]
    since = datetime.now(timezone.utc).date() - timedelta(days=int(days or 14))
    only = (only or "").lower()
    rows, skipped = read_runs()
    try:
        merged = list(merged_prs(since, owners, only)) if not local else []
    except (OSError, subprocess.CalledProcessError):
        print("GitHub verdicts unavailable. Showing local coverage.", file=sys.stderr)
        merged = []
    report(rows, merged, since, only, skipped)
