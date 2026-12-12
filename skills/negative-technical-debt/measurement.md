# Local workflow measurement

Use the installed logger, `~/.agents/skills/negative-technical-debt/log.ts`. Run each command at the actual boundary
of the work. If logging is unavailable, continue the workflow. Never make a model call to fill in measurement.

1. Before PR-specific planning, generate a run ID with `bun -p 'crypto.randomUUID()'`. Use the same ID for all
   pre-PR stages of that PR. For a shared plan across multiple PRs, use a separate run ID and leave it unlinked.
   Omit the repo when the plan spans multiple repositories.
2. At each stage start, save the span ID printed by
   `bun log.ts --event stage --stage plan --run <run-id> --repo <owner/name> --model <provider/model>`.
   At the stage finish, run `bun log.ts --event stage --end <span-id>` in the same agent session.
   Use `build`, `review` or `fix` for those stages. End the span before switching work or waiting on another agent.
3. As soon as the PR opens, run
   `bun log.ts --event link --run <run-id> --pr <PR URL> --size <size> --risk <risk>`.
   Use `--pr <PR URL>` in place of `--run` and `--repo` for subsequent spans. A reviewer's fixes have their own `fix` span and model.
4. When blocked on someone or something else, bracket the wait with a separate `wait` span (omit `--model`).
   Start at handoff or when work blocks and end on resumption. Waiting can overlap work in another session,
   so read it independently of the work durations.

Each completed span records wall-clock time between its commands. In Codex, including through T3 when the
same session exposes its local rollout, the logger samples its cumulative provider token counter before and
after the span. The report subtracts counters from the same session only and omits overlapping spans from
token totals. Samples reflect what the host has flushed at each boundary and can miss a response still in
flight. Sampled deltas may include cached input as defined by the provider. A missing counter or session switch
leaves tokens missing. Other providers currently have timing only. The logger only stores numeric counters
and a hash to compare session identity, plus structured workflow metadata.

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
Days use UTC. PRs use their merge day when available, with spans from any day. Gate failures use the day of
the event, including days with no PRs. GitHub supplies merged verdicts and bug evidence. `--local` makes no GitHub
requests, so verdict fields and escaped-bug evidence are unavailable in that mode. Coverage is measured spans
out of logged starts. A numeric zero is an observed zero and a partial total omits missing spans. Old verdicts
supply fix-commit and issue counts as proxies. Gate counts are recorded failures and have no denominator.
