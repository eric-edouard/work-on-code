"""Render one Markdown checkpoint from coordinator-supplied facts. No saved state."""
import argparse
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
            if match[1][0] == "~" or "`" not in line[match.end():]:
                fence = match[1]
        elif re.match(r"^#{1,2}\s", line):
            active = line.strip().lower() == "## milestones"
        elif active and (match := re.match(r"^[-*+] \[([ xX])\]\s+(\S.*)", line)):
            tasks.append((match[2].split(" · ", 1)[0].strip(), match[1] != " "))
    if len({name for name, _ in tasks}) != len(tasks):
        raise ValueError("Expected distinct milestone labels under ## Milestones")
    return tasks


def milestones(path):
    tasks = tasks_from_plan(path)
    return f"{sum(done for _, done in tasks)}/{len(tasks)}" if tasks else "?"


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
        status = re.sub(r"(\\*)\|", lambda m: m[1] + ("|" if len(m[1]) % 2 else r"\|"), status)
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
    parser.add_argument("--tasks", action="store_true", help="Show the expected native checklist")
    args = parser.parse_args()
    try:
        if args.tasks:
            if not args.plan:
                parser.error("--tasks requires --plan")
            tasks = tasks_from_plan(args.plan)
            if not tasks:
                parser.error("No milestones found")
            for name, done in tasks:
                print(f"- [{'x' if done else ' '}] {name}")
        elif args.next:
            print(render(args, [] if sys.stdin.isatty() else sys.stdin))
        else:
            parser.error("A checkpoint needs --next")
    except (OSError, ValueError) as error:
        parser.error(str(error))
