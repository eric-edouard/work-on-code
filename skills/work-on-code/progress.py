"""Render one Markdown checkpoint from coordinator-supplied facts. No saved state."""
import argparse
import json
import re
import sys
from pathlib import Path


def tasks_from_plan(path):
    """Only count top-level tasks under the plan's Milestones heading."""
    active = False
    fence = None
    tasks = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if fence:
            if re.fullmatch(r" {0,3}" + fence[0] + "{%d,}" % len(fence) + r"\s*", line):
                fence = None
        elif match := re.match(r" {0,3}(`{3,}|~{3,})", line):
            fence = match[1]
        elif re.match(r"^#{1,2}\s", line):
            active = line.strip().lower() == "## milestones"
        elif active and (match := re.match(r"^[-*+] \[([ xX])\]\s+(.+)", line)):
            tasks.append((match[2].split(" · ", 1)[0].strip(), match[1] != " "))
    return tasks


def milestones(path):
    tasks = [done for _, done in tasks_from_plan(path)]
    return f"{sum(tasks)}/{len(tasks)}" if tasks else "?"


class Drift(ValueError):
    pass


class Unsupported(ValueError):
    pass


def reconcile(path, snapshot=None, unordered=False):
    tasks = tasks_from_plan(path)
    if not tasks or len({name for name, _ in tasks}) != len(tasks):
        raise ValueError("Expected distinct milestone labels under ## Milestones")
    if snapshot is None:
        return "\n".join(f"- [{'x' if done else ' '}] {name}" for name, done in tasks)
    steps = json.load(snapshot)
    if not isinstance(steps, list):
        raise ValueError("Expected a JSON list of native steps")
    actual = []
    for item in steps:
        if not isinstance(item, dict) or not isinstance(item.get("status"), str):
            raise ValueError("Expected a task with a status")
        names = [item[key] for key in ("step", "text", "subject", "content") if key in item]
        if not names or item["status"] not in ("pending", "running", "in_progress", "completed"):
            raise Unsupported("Unsupported task format or status")
        if len(names) != 1 or not isinstance(names[0], str) or not names[0].strip():
            raise ValueError("Expected one nonempty task label")
        actual.append((names[0], item["status"] == "completed"))
    if unordered:
        actual.sort()
        tasks.sort()
    if actual != tasks:
        raise Drift("Native tasks differ. Reconcile against --tasks.")
    return "Milestones match"


def bar(value, width):
    if value == "?":
        return "Unknown"
    if match := re.fullmatch(r"(\d+)/(\d+)", value):
        done, total = map(int, match.groups())
        if not 0 <= done <= total or not total:
            raise ValueError(f"Invalid count: {value}")
    elif match := re.fullmatch(r"~(\d{1,2})%", value):
        done, total = int(match[1]), 100
    else:
        raise ValueError("Use done/total, ~0% to ~99%, or ?")
    filled = done * width // total
    return "🟩" * filled + "⬜" * (width - filled) + " " + value


def render(args, rows):
    overall = milestones(args.plan) if args.plan else args.overall
    lines = [f"**{bar(overall, 10)}** {'milestones' if args.plan else 'overall'}"]
    if args.wave:
        lines[0] += " · " + args.wave
    if args.done:
        lines.append("✅ " + args.done)
    table = []
    for row in rows:
        if not row.strip():
            continue
        parts = [field.strip() for field in row.split("|", 2)]
        if len(parts) != 3 or not all(parts):
            raise ValueError("Expected work|count|status")
        work, count, status = parts
        status = status.replace("|", r"\|")
        table.append(f"| {work} | {bar(count, 5)} | {status} |")
    if table:
        lines.append("\n".join(["| Work | Progress | Status |", "|---|---|---|", *table]))
    lines.append("**Next** " + args.next)
    return "\n\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Optional stdin: one work|count|status per line")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--plan", type=Path)
    source.add_argument("--overall", default="?", help="done/total, ~integer%% estimate, or ?")
    parser.add_argument("--wave")
    parser.add_argument("--done")
    parser.add_argument("--next")
    parser.add_argument("--unordered", action="store_true", help="Compare owned labels without order")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--tasks", action="store_true", help="Show the native task projection")
    mode.add_argument("--check", action="store_true", help="Check native steps from stdin")
    try:
        args = parser.parse_args()
        if args.unordered and not args.check:
            parser.error("--unordered requires --check")
        if args.tasks or args.check:
            if not args.plan:
                parser.error("--tasks and --check require --plan")
            print(reconcile(args.plan, sys.stdin if args.check else None, args.unordered))
        elif args.next:
            print(render(args, [] if sys.stdin.isatty() else sys.stdin))
        else:
            parser.error("A checkpoint needs --next")
    except Drift as error:
        parser.exit(1, str(error) + "\n")
    except Unsupported as error:
        parser.exit(3, str(error) + "\n")
    except (OSError, ValueError) as error:
        parser.error(str(error))
