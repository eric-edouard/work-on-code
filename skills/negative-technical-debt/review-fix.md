# After your verdict: fix it yourself or hand back

Fix it yourself only if every Fix-now item is one of:
- mechanical: lint, format, typo, wording, a name, a comment, a doc line, the PR description;
- a small code fix your finding already spells out (about 10 lines, one obvious change).

Anything else, any strict-risk path (money, auth, external sends, migrations, deletes), or any doubt: change nothing
and hand the Fix-now items back to the builder.

To fix:

Start a separate PR `fix` span per [measurement.md](measurement.md), with your model. End it after posting
the updated verdict or handing the fixes back.
1. Double-check first: re-read each cited line and its callers, confirm the finding still holds and your fix is the
   right one. A finding that doesn't hold: drop it from the verdict. A fix bigger than it looked: hand it back.
2. Work in the PR's branch while the builder is idle. Make only the changes your findings name (plus any `Compound:`
   gate or `docs/health/map.json` inbox entry per `SKILL.md` "Review" step 3), nothing new.
3. Commit with trailers `Agent-Model: <you>` and `Agent-Step: review-fix`, then push (pre-push runs the checks).
   Checks fail: revert your commit and hand back.
4. Amend the `## Debt verdict`: list each fix under `Fixes after review:`, set `Head:` to your new commit, and update
   `Net lines:` and `Verdict:` if they changed. Set the fixed finding's disposition to `fixed-by-reviewer`
   in `Findings:` without changing its ID or Compound entry.

Report in a few lines: what you fixed (with the new `Head:`), or the Fix-now items you hand back.
