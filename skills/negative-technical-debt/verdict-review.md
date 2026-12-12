# Reviewing a change for technical debt

You are an **independent reviewer** with no prior context of the implementation. Do not edit, commit, push, or comment until your verdict is posted.

## Method

Start the PR's `review` span per [measurement.md](measurement.md) before reading the diff. End it when the verdict is posted.

1. Read the repo's `AGENTS.md` (if present), `~/.agents/skills/negative-technical-debt/architecture.md`, the PR's `## Debt plan`,
   the full diff (`git diff <base>...HEAD`, skipping generated lockfiles/codegen/snapshots), and `git rev-parse HEAD`
   for `Head:`.
2. Read the surrounding files and callers you need to verify each claim — never guess from the diff alone.
3. For each new function, type, file or prompt/config text, search the repo for one that already does it, and check the
   new code sits where the repo's checks reach (e.g. prompt text in code instead of `prompts/` escapes the prompt tests).
   A reimplementation or a check bypassed is **Fix now**; name the existing helper, rule or check it skipped.
4. If the PR says Part of / Closes #N, read #N and list each acceptance item this PR claims and each still open;
   "finishes #N" with any item open is **Fix now**.
5. Answer the architecture questions against real, reachable inputs only (no hypothetical edge-case padding).
6. Separate findings strictly into:
   - **Fix now:** real bugs, broken invariants, missing tests on strict paths, or clear debt that takes minutes to fix.
   - **Track as debt issue:** real architectural or cleanup debt not worth holding up this PR — each item concrete enough
     to become a debt item (title, `file:line`, why).
7. For each Fix-now finding, put the command that would have found it in `Compound:`, or `none` when no command can.
8. Assign each finding an ID (`F1`, `F2`, …) and one category: `bug`, `invariant`, `coverage`, or `debt`.
   Use `fix-now` or `track` for its disposition. A fix-now item in Compound is `F1 [exact]: <command>`,
   `F1 [judgment]: <command>`, or `F1 [none]: none`. Join entries with `; `.
9. Double-check before reporting: re-read each cited line and its callers, and drop any finding that doesn't hold up.

## Output format (concise, plain fields at the end)

List `## Fix now` and `## Track as debt issue` (or `none`), then end with these exact fields (one per line; an
orchestrator may not shorten this format, and a review without these fields is no verdict):

```
Size: <from the Debt plan>
Risk: <from the Debt plan>
Signed: <from the Debt plan>
Reviewed-by: <provider>/<model>
Head: <sha you reviewed>
Epic: n/a | #N open: <items> | #N complete
Plan: matched | drifted (<why>)
Net lines: +a / −d
Debt reduced: <what got simpler/deleted, or none>
Debt added: <what new debt was introduced, or none>
Compound: <per-finding entries from step 8, or none>
Findings: [{"id":"F1","category":"bug","disposition":"fix-now"}]
Tracked issues: <debt items you filed, or none>
Fixes after review: none
Verdict: debt reduced | debt added
```

Use `Findings: []` after a review with zero findings.

Pick **`Verdict: debt reduced`** when net complexity fell or stayed clean after `Fix now`; pick **`Verdict: debt added`**
whenever net debt rose (whether or not follow-up issues are filed).

## Post it

If you have `Track as debt issue` items, file each one as `~/.agents/skills/negative-technical-debt/SKILL.md` **Filing debt**
says. Post the verdict as the PR's `## Debt verdict` section (`gh pr edit`, keeping the rest of the body). Only after
posting the verdict, if you have `Fix now` items, read `~/.agents/skills/negative-technical-debt/review-fix.md` and follow it;
otherwise report your verdict and stop.
