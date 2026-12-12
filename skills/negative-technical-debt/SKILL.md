---
name: negative-technical-debt
description: >
  The debt plan, independent review and debt verdict that keep every production change leaving less technical debt
  than before: plan format and signing, the fresh reviewer's task, acting on its findings, filing debt items, and
  telemetry. Loaded by the work-on-code skill (medium and big sizes) and by any workflow that reviews code for debt.
---

# negative-technical-debt

Every production change leaves less technical debt than before. Which size and risk need which part:
`~/.agents/skills/work-on-code/SKILL.md`.

## Debt plan & signing

End each production plan with `## Debt plan`. Copy it into the PR description and link the retained plan when safe:

```
## Debt plan
Size: medium | big
Risk: normal | strict (<trigger>)
Signed: <provider>/<model> (effort: <effort>), thread: <thread title> (<thread id>)
Inventory: <normal: 1-line summary | strict: file:line + rg ran>
Shape: where the one source of truth lives and what simplifies first
State: <each new piece of state and its owner, or "none">
Deletes: what goes (dead paths, old names, duplicates)
Behavior: per deletion, new limit or threshold: its callers, what the user sees, why that stays the same (or "none")
Net lines: expected +a / −d
```

End every build/fix commit message with standard git trailers (blank line before them):
```
Agent-Model: <provider>/<model> (effort: <effort>)
Agent-Thread: <thread id> (<thread title>)
Agent-Step: build | fix-1
```

In T3 the thread id is `$T3CODE_THREAD_ID` and `t3_thread_read` on it gives the title; outside T3 drop the thread parts.

## Plan review

Send one fresh independent reviewer (cross-provider when available, per work-on-code) the plan, checkout,
original requirements (issue/spec link or relevant verbatim owner text) and instructions to read `~/.agents/skills/negative-technical-debt/plan-review.md`.
Keep it read-only. The coordinator times the handoff per [measurement.md](measurement.md).
On `Plan: reshape`, revise before building. Ask the owner any remaining `Questions:` first.

## Review

1. **Push branch & open PR** (the repo's pre-push hook or CI runs deterministic checks).
2. **Spawn one fresh independent reviewer** (cross-provider when available, else a native subagent that can edit;
   **no implementation context**: do not summarize your reasoning or justify choices). Its task, copied as-is with the
   `<>` filled and nothing added (never "read-only", "don't edit", `architecture.md`, or `review-fix.md`:
   `verdict-review.md` reveals each step when it applies):
   `Review <PR url> for technical debt. Checkout: <repo path>, base <base>, head <sha>. Requirements: <issue/spec link or relevant verbatim owner text>. Read
   ~/.agents/skills/negative-technical-debt/verdict-review.md and follow it end to end.`
   Keep private requirements in the task only. Never copy them into public output or telemetry.
   Stay idle (no commits) until it reports.
3. **Act on what it hands back (no confirm loop):**
   - Fix the handed-back `Fix now` items in the assigned builder thread (commits marked `Agent-Step: fix-N`), re-run deterministic
     checks, push, and list them on the verdict's own `Fixes after review:` line (the one verdict line a builder edits;
     the merge door reads it only there). Attach finding IDs when resolved, e.g. `abcdef1 [F1,F2]`. No re-review: `Head:` stays the reviewed sha.
   - For each Fix-now finding, `Compound:` names the command that would have found it, or `none`.
     Exact (every hit is a violation, no hits on the fixed tree): extend the repo's existing gate/config in this PR;
     a new gate file needs the owner. Never add a gate that still needs judgment.
     Needs judgment: if `docs/health/map.json` exists, append `{command, why, from}` to its `inbox` list (`from`: PR URL).
     The next re-map places it; no map, or `none`: nothing more to do.
4. **`## Debt verdict`** fields: `Size:`, `Risk:`, `Signed:`, `Reviewed-by:`, `Head:` (the sha reviewed; only listed
   fix commits may follow it, anything else needs a new review), `Epic:`, `Plan:`, `Verdict: debt reduced | debt added`,
   `Net lines:`, `Debt reduced:`, `Debt added:`, `Tracked issues:`, `Fixes after review:`, `Compound:`. Nobody
   shortens it; a "PASS" or "LGTM" is no verdict.
5. **Log:** append one telemetry line with
   `bun ~/.agents/skills/negative-technical-debt/log.ts --event pr --pr <url> --size <medium|big> --risk <normal|strict> --verdict "<debt reduced|debt added>" --model <model> --net "<+a/-d>" [--issues "#1,#2"] [--seconds N]`.
   Merging is the caller's (work-on-code's sizes, or a review-gated workflow): through the repo's merge door when it
   has one (it checks the verdict). An epic closes only through the repo's close door when it has one (else only with
   every box ticked).

## Filing debt

Each debt item goes where the project tracks work, and works the same either way:
- **Where:** on board.madworks.ai when `python3 -I ~/.agents/skills/negative-technical-debt/board-debt.py` prints a
  project key (file with `board-debt.py "<title>" "<body>"`), else a GitHub issue labeled `debt` (`gh issue create -l debt`).
- **What:** a title, then a body with `file:line`, why, and the link of the PR it came from; both get the `debt` label.
- **Tracked:** the printed link goes in the PR's `Tracked issues:`.
- **Closed:** the PR that fixes it says `Closes #N` (GitHub) or `Closes <KEY-N>` (board); merging closes it.

Every follow-up, out-of-scope, not-done or next-step line in a PR body is its own debt item; a parent epic is never the
tracker.

## Telemetry

Record sourcing, builder assignments, stage boundaries, wait time, gate failures and evidenced escaped bugs using [measurement.md](measurement.md).
All counters and timing stay in the owner-only (`0600`) JSONL at `~/.agents/work-on-code-runs.jsonl`.
Run `python3 -I ~/.agents/skills/negative-technical-debt/review-rate.py [days] [owner,...] [repo-substring] [--local]`
for daily costs, findings and coverage. `audit.py [days] [project]` still shows the older cross-app and Claude
transcript aggregates.
