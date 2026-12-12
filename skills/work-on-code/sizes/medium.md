# Medium: one production PR

Default to the user's one warm thread for planning, building and fixes. Delegated assignments follow
`big.md`’s builder decision and recovery brief. Flow: read → plan → build → PR → independent review & verdict → fix → merge.
**Negative technical debt here:** the debt plan before code, one fresh reviewer, the debt verdict before merge
(`~/.agents/skills/negative-technical-debt/SKILL.md`).

## Before coding

- Read the area, its callers, and its data end to end. State assumptions; if a request reads two ways, ask.
- Before bolting a feature on, ask what shape makes it *and* existing code simpler, and restructure first.
- A measured fix that misses its target means the shape is suspect: inspect what actually runs (inputs, coverage,
  or a working/best-performing case), name the structural cause, offer redesign options with a pick, never one more layer.
- Verdict on the foundation: **sound** (smallest clean diff), **shaky** (fix foundation first: no behavior flags,
  duplicated logic, synced copies, or timeouts hiding races), or **wrong** (propose rebuilding or file a debt item).
- When adding a function, type, module, or concept, read `negative-technical-debt/architecture.md` first.
- **PR size:** batch related changes by area, but split when a PR would run more than ~100 changed test files or ~1,500
  hand-written diff lines. Decide it from the plan's inventory; recheck after the first commit (`git diff --stat`, the
  changed tests) and split at a seam into stacked PRs if over (that makes it big). Mechanical sweeps (rename, format,
  codemod) go alone, in a PR whose description holds the script that made them.

## Steps

Record actual sourcing, plan, build, wait, review and fix boundaries per the debt skill's `measurement.md`. Link the run
to the PR when it opens. For a bug-fix PR, use the same guide to record evidence of a bug that escaped.

1. **Plan:** start the plan span, open or create the [plan](../plan.md) and write the `## Debt plan` (normal risk: 1 line each; strict: full inventory). Strict risk (always) or
   non-trivial normal-risk features: a fresh plan reviewer first (`negative-technical-debt`, "Plan review").
2. **Build** in this thread in its own span; sign commits with the trailers. Tests per risk (`../SKILL.md`).
3. **Review:** push and open the PR. When `big.md` owns review and merge, stop here and return the PR url and head
   sha; otherwise spawn the one fresh reviewer and stay idle until it reports (`negative-technical-debt`, "Review").
4. **Fix** handed-back items in the assigned thread in a fix span, list them on `Fixes after review:`, apply `Compound:`.
5. Coordinator: follow [Goal verification](../SKILL.md#goal-verification) around the final landing.
   **Log and merge:** log the run; merge through the repo's merge door, else `gh pr merge --match-head-commit <sha>`.
   When a review-gated workflow owns the merge, stop at the verdict and return the PR url and head sha.
