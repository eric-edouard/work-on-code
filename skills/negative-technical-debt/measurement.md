# Local workflow measurement

Use the installed logger, `~/.agents/skills/negative-technical-debt/log.ts`. Run each command at the actual boundary
of the work. If logging is unavailable, continue the workflow. Never make a model call to fill in measurement.

1. Before sourcing or planning, generate a run ID with `bun -p 'crypto.randomUUID()'`. Use the same ID for all
   pre-PR stages of that PR. For shared sourcing or planning, use a separate run ID, add `--shared yes` on
   each start and never link it. Omit the repo for cross-repo work. Pass the run and scope to the agent doing the work.
2. At each stage start, save the span ID printed by
   `bun log.ts --event stage --stage plan --run <run-id> --repo <owner/name> --model <provider/model>`.
   At the stage finish, run `bun log.ts --event stage --end <span-id>` in the same agent session.
   Use `sourcing`, `build`, `review` or `fix` for those stages. End the span before switching work or waiting on another agent.
3. As soon as the PR opens, run
   `bun log.ts --event link --run <run-id> --pr <PR URL> --size <size> --risk <risk>`.
   Use `--pr <PR URL>` in place of `--run` and `--repo` for subsequent spans. A reviewer's fixes have their own `fix` span and model.
4. Except for plan review below, when blocked, bracket the wait with a separate `wait` span (omit `--model`).
   Start at handoff or when work blocks and end on resumption. Waiting can overlap work in another session,
   so read it independently of the work durations.

Stage start options (omit unobserved values, never include prompts or logs):

- Builder assignments on `build` and `fix`: `--builder reuse|compact|fresh` with
  `--reason initial|relevant|capacity|failure|scope|stale|unavailable|rediscovery`.
- `--context N` is the host's observed percent used (integer 0–100) at the decision.
  `--compaction confirmed|failed|unsupported|unconfirmed` records the observed outcome. Compact requires confirmed.
- Start a span per actual attempt with its model, `--attempt N` (1 first, 2+ retry) and `--escalated yes|no`
  when known. Keep the same run or PR. A new assignment begins at 1.

- End planning before handoff. The coordinator starts a `plan-review` span with
  `--model <reviewer> --rubric v2` on the plan run (same shared flag as planning, omit repo across repos).
  End on reply with `--event stage --end <span-id> --result passes|reshape --questions <count>`.
  Count unresolved decisions only. If interrupted, end without result flags. No text, coordinator tokens or
  duplicate wait span. Restart planning only for actual revision work. No review requested means no span.
- The PR reviewer marks its own `review` start with `--rubric v2`. This identifies the prompts, independent of
  attempt number. Severity in `Findings` follows [verdict-review.md](verdict-review.md). Absent labels are unknown.
- For audits, split by observed rubric. Report reshapes and questions per completed plan review with known outcome.
  Count shared work once. Include plan-review elapsed time in total planning, separately showing the handoff.
  Earlier handoffs may sit in plan or wait. Flag that break in timing and missing token coverage.
  A reshape is a recommendation, not proof of a prevented defect.

Completed spans measure elapsed time. The logger samples the current Codex rollout when available, including
in T3. It saves a session hash, sample position and cumulative counts. The report subtracts same-session samples,
excluding overlap, stale positions and observed resets. It shows cached input, uncached input and output when
both splits reconcile. Older totals remain usable. Host flush delays can miss in-flight work. Other providers
have timing only. No prices are inferred.

For bug-fix PRs, add this section when evidence shows a bug escaped to the merged code. Use one row per bug
with its evidence link, confirmed introducing PR or `null`, and the evidenced missed control
(`gate`, `review`, `both`, `other`, or `unknown`). Leave attribution unknown when evidence is inconclusive.

```markdown
## Escaped bugs
Escapes: [{"evidence":"https://github.com/example/project/issues/12","introducedBy":null,"missedControl":"unknown"}]
```

For check callers, `bun log.ts --event gate --repo OWNER/NAME --gate LABEL --code N --tree TREE` records
only positive integer exit codes. Labels use letters, digits, dots, underscores and hyphens. Pass a lowercase
40- or 64-digit Git tree hash for a clean tree or `dirty`. Pass a stable check label and the final result
after retry or flaky rulings. Exclude interrupted siblings. Do not include check output. Exit code zero does
nothing. The first recorded event creates the owner-only log.

`python3 -I review-rate.py [days=14] [owner,...] [repo-substring] [--local]` prints the daily workflow report.
Shared work appears once by UTC start day outside PRs. Other unlinked starts count as incomplete linkage,
including older runs without an explicit shared marker. Days use UTC. PRs use their merge day when available, with spans from any day. Gate failures use the day of
the event, including days with no PRs. GitHub supplies merged verdicts and bug evidence. `--local` makes no GitHub
requests, so verdict fields and escaped-bug evidence are unavailable in that mode. Coverage is measured spans
out of logged starts. A numeric zero is an observed zero and a partial total omits missing spans. Old verdicts
supply fix-commit and issue counts as proxies. Gate counts are recorded failures and have no denominator.
