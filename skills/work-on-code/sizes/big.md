# Big: more than one PR

Keep sequential PRs and their fixes in this warm thread. Follow `medium.md` per PR, with one shared plan
review and a fresh independent review and verdict for every PR. This thread merges in plan order.

Delegate builds only for independent work that can run concurrently or when the user asks. Keep one stream here.
Use visible child threads for delegated builds and independent reviews (T3 `delegate_task` when available,
otherwise native subagents).

## Two questions first (native ask tool, before any build)

1. **Batching**. Recommend aggressive batching (the fewest cohesive PRs within medium's size limit).
   Explain that fewer reviews save time and tokens but broader reviews can miss details. Offer balanced and granular too.
2. **Models**. Recommend picks from "Picking models" in `../SKILL.md` for plan review, PR reviews and any
   delegated builds. Give alternatives with remaining quota. Keep this thread on the user's model.

Under `ship`, these are the only questions; everything after runs unattended.

## The orchestrator (this thread)

- Holds [the plan](../plan.md), one checkbox per PR, each with `Blocked by:` (items or `none`),
  ending with `## Debt plan`, batched as the user chose, each PR listing the files, areas and tests it owns (written
  before any PR's plan, with disjoint files for concurrent builds). No GitHub planning issues, no workflow swarms.
- Handles user communication and builds the next dependent PR here as soon as it is unblocked.
- Measure each PR in its builder and reviewer sessions per the debt skill's `measurement.md`. Mark shared planning and
  sourcing once on a separate run with `--shared yes`. Never link it to a PR. Record orchestrator waits against the PR when known.
- Ticks the plan the moment a step lands; a scope change is edited into the plan with its why, never dropped silently.

## Chat checkpoints

End meaningful coordinator updates with one compact Markdown checkpoint. Include it on status requests,
wave changes, blockers and completion wakes that change the plan. Batch simultaneous results. Never start
a turn just to report. Keep required handoff lines last.

Show overall progress, wave, completed work in one line, active rows (work, progress, status), then next.
Link agents and PRs when available. Name what each is waiting for. Use verified counts, label estimates
with ~ and use ? for unknowns. Count merged milestones separately from final verification.
Use the bundled formatter or write the same layout directly if unavailable. No host integration required.

```sh
python3 -I ~/.agents/skills/work-on-code/progress.py --plan plan/YYYY-MM-DD-name.md --wave 'Wave 2' --done 'Storage merged' --next 'Review sync' <<'ROWS'
Sync|2/3|Testing
Mobile|?|Waiting on sync
ROWS
```

Use the exact plan for totals. Only without a plan, use `--overall` with a fraction or labelled estimate. Omit rows for solo work.
Pass trusted Markdown links as supplied by the host. Keep literal pipes out of the work label.

## Plan review

Before any build, follow negative-technical-debt’s “Plan review” once for the whole shared plan on the shared run.
Skip if the brief already includes a reviewed plan. Do not repeat it per PR.

## Delegated builds

Weigh useful retained evidence against rediscovery cost, changed
scope, previous failures and remaining capacity when visible. Never probe a model or use a fixed timeout to decide.

- **Reuse** a reliable builder with relevant context and room for the work.
- **Compact and reuse** only when valuable context is under pressure and the host supports it between turns.
  Save the brief first. Confirm success before resuming. Never assume hooks ran or compact every session.
- **Start fresh** when context is stale, scope changed materially, failures persist, or safe reuse is unavailable.
  A restart is fresh. If compaction fails or is uncertain, restore from the brief in a fresh builder.

### Builder brief

- Use separate worktrees for parallel builds, at most 4 builders total including this thread.
- Its brief is self-contained: the user's decisions and constraints, the PR's scope, the files it must not touch, done
  checks, files and lines worth reading and what was ruled out. For fixes, continue on the existing PR branch
  at its verified head and return the new head after pushing. For new PRs: "Branch off up-to-date `origin/<default branch>` (or
  the upstream PR branch when stacking under a review-gated caller). Follow the work-on-code skill's medium size up to
  an open PR, then stop and report the PR url and head sha. Never merge."
- Include the assignment choice, reason and observed attempt details for the builder's stage log. Give every
  builder these recovery instructions up front, updating the brief before handoff:
  "Keep the objective, acceptance checks, constraints, decisions, relevant files, checkout and branch, PR and
  head, open findings, tests and next action. Drop raw logs, duplicate reads and discarded approaches.
  After compaction or replacement, reread the plan at the exact path from the brief and follow its Resume rules.
  Verify checkout, branch, head, diff, findings and test status against live state before acting. Resolve drift
  with the orchestrator."

## Review and merge

1. When each PR opens, start a fresh reviewer on the model picked for PR reviews (strict-risk PRs: the
   strongest), with only what `negative-technical-debt`'s "Review" lists plus the builder's worktree path. The builder
   stays idle until the reviewer reports.
2. The reviewer posts the `## Debt verdict` and fixes small items itself or hands them back. Fix your own PR here.
   Return delegated fixes to the assigned builder and wait for its push.
3. Merge yourself, in plan order: read the verdict on the PR, then the repo's merge door, else
   `gh pr merge --match-head-commit <sha>`. Log it. Tick the plan. When a review-gated caller owns the merge, leave
   reviewed PRs open with the verdict green (stacking dependent PRs off their upstream PR branch when needed) and hand
   back PR urls, head shas and merge order; merge in plan order only after explicit human approval.
4. Continue here unless independent PRs can run in parallel.

## Done

Include the completed plan in the final PR per [plan.md](../plan.md). Apply [Goal verification](../SKILL.md#goal-verification) across all PRs before cleanup and closeout.
