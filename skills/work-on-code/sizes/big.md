# Big: more than one PR

Keep sequential PRs and their fixes in this warm thread. Follow `medium.md` per PR, with one shared plan
review and a fresh independent review and verdict for every PR. This thread merges in tracker order.

Delegate builds only for independent work that can run concurrently or when the user asks. Keep one stream here.
Use visible child threads for delegated builds and independent reviews (T3 `delegate_task` when available,
otherwise native subagents).

## Two questions first (native ask tool, before any builder)

1. **Batching**. Recommend aggressive batching (the fewest cohesive PRs within medium's size limit).
   Explain that fewer reviews save time and tokens but broader reviews can miss details. Offer balanced and granular too.
2. **Models**. Recommend picks from "Picking models" in `../SKILL.md` for plan review, PR reviews and any
   delegated builds. Give alternatives with remaining quota. Keep this thread on the user's model.

Under `ship`, these are the only questions; everything after runs unattended.

## The orchestrator (this thread)

- Holds the tracker: `PLAN.md` at its branch root, one checkbox per PR, each with `Blocked by:` (items or `none`),
  ending with `## Debt plan`, batched as the user chose, each PR listing the files, areas and tests it owns (written
  before any PR's plan, with disjoint files for concurrent builds). No GitHub planning issues, no workflow swarms.
- Handles user communication and builds the next dependent PR here as soon as it is unblocked.
- Measure each PR in its builder and reviewer sessions per the debt skill's `measurement.md`. Mark shared planning and
  sourcing once on a separate run with `--shared yes`. Never link it to a PR. Record orchestrator waits against the PR when known.
- Keeps its context small: tracker state, PR numbers and stages, decisions. Ticks the tracker the moment a step
  lands; a scope change is edited into the tracker with its why, never dropped silently.

## Plan review

Before any builder starts, a fresh cross-provider reviewer checks the whole `PLAN.md` (skip if the brief already
includes a reviewed plan), told to read `~/.agents/skills/negative-technical-debt/plan-review.md` and check the plan
against the repo. `Plan: reshape`: reshape the tracker first. `Questions:` not `none`: ask the user before building.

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
  After compaction or replacement, reread the tracker. If PLAN.md is gone, use the PR plan and current brief.
  Verify checkout, branch, head, diff, findings and test status against live state before acting. Resolve drift
  with the orchestrator."

## Review and merge

1. When each PR opens, start a fresh reviewer on the model picked for PR reviews (strict-risk PRs: the
   strongest), with only what `negative-technical-debt`'s "Review" lists plus the builder's worktree path. The builder
   stays idle until the reviewer reports.
2. The reviewer posts the `## Debt verdict` and fixes small items itself or hands them back. Fix your own PR here.
   Return delegated fixes to the assigned builder and wait for its push.
3. Merge yourself, in tracker order: read the verdict on the PR, then the repo's merge door, else
   `gh pr merge --match-head-commit <sha>`. Log it. Tick the tracker. When a review-gated caller owns the merge, leave
   reviewed PRs open with the verdict green (stacking dependent PRs off their upstream PR branch when needed) and hand
   back PR urls, head shas and merge order; merge in tracker order only after explicit human approval.
4. Continue here unless independent PRs can run in parallel.

## Done

Every box ticked and merged: wrap up (leftovers, cleanup), then delete `PLAN.md` (under a review-gated caller, only
once human approval merged the PRs).
