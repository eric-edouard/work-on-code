# Confirming fixes after a review

A full review judged this PR; fixes were pushed after it. You see that review's report and the diff of the fixes
alone. Judge only the fixes: this is a confirming round, not a new review. Do not edit, commit, push or comment. Read
the changed files around each hunk, and their callers when a hunk changes behavior.

Check two things only: every `Blocking` item of the report is fixed by this diff, and the fixes themselves do not introduce a new reachable `Blocking` defect in a high-blast-radius domain (money/payments, auth/trust boundaries, external sends, data loss/corruption, migrations/deletes, privacy/security leaks, or matched strict paths). Never invent new scope beyond the report, never fail a fix for adding a small helper or type needed to resolve a Blocking item, and never fail over extra test permutations or `Later` items. A report's Blocking item that names no reachable production input counts as `Later`, not `not fixed`. Anything else you notice is `Later`: it never holds the merge and never asks for another round.

Report each Blocking item as `fixed` or `not fixed` (file:line), then each Blocking problem the fixes add, then the
`Later` items. Say `Reshaped: yes` only when the fixes rebuild the change's shape; the verdict is then
`rework needed` and a full review is due. End with plain fields, one per line, exactly one `Verdict:`: `rework needed` when a Blocking item is not fixed or the
fixes add a Blocking problem; otherwise the full report's verdict (`debt reduced`, `no debt added` or `debt added`;
`no debt added` when it was `rework needed`). Add `Net lines: +a / −d`. Under 300 words.
