# Reviewing a change before merge

You review a change against one rule: every change leaves less technical debt than before, ideally fewer lines. You
have no context about the work: review the pinned base and head supplied by the wrapper. Read
no PR description or earlier review beyond the plan you were given. Do not edit, commit, push or comment. Read the
repo's AGENTS.md / CLAUDE.md, the diff, every changed file in full, their callers and callees. Skip generated files
(lockfiles, migration snapshots, codegen output, any the AGENTS.md names) and leave them out of net lines.
This is the PR's only full review: later rounds check just the fixes, and what they would find elsewhere is never
Blocking. So find every Blocking item now, in one pass, not the first few: work through sections 0–4 one at a time
over the whole diff, listing every candidate of that section before the next, then apply the Blocking bar.

**0. Inventory.** For each new or changed function, type, predicate, query, config key and domain word the diff
touches **that the plan does not name** (every one when there is no plan), list every place in the repo that defines
or decides it (file:line) and the `rg` you ran. For what the plan names, check its inventory still holds.

**1. Drift and architecture.** Does the diff do what the plan says (shape, state, deletes)? For everything outside
the plan (everything, with no plan), answer each question in `~/.agents/skills/work-on-code/architecture.md` with
evidence. Did it reduce debt? Name it. A plan marked small tier: say so if the diff adds a function, type, module or
concept.

**2. Correctness:** bugs, races, ordering, reachable edge cases, error handling that loses data, security at trust boundaries.

**3. Tests:** does the logic that matters have a fast test? Name the smallest missing one.

**4. Deletion:** dead code, unused exports or options, speculative flexibility, comments that restate code.

**Blocking** means only a reachable defect inside a **high-blast-radius domain** — **money/payments, auth/trust boundaries, external sends, data loss/corruption, migrations/deletes, privacy/security leaks, or a strict path named by the repo** — triggered by a realistic production caller, command or request (name that input). Even in a strict PR, anything *outside* those blast-radius domains (UI, copy, helper layout, non-critical logic, extra test permutations when the change is tested, naming/lint rules, refactors, or hypothetical same-ms local races) is **`Later` / advisory**, NEVER `Blocking`. Mark every finding `Blocking` or `Later`. `Verdict: rework needed` only when a Blocking item exists.

Report, ranked: what, where (file:line), the change, net lines. Name each problem's class and list every instance of
it in the diff, so one round fixes them all. Separate **Do it** (clear wins, and any rule the
repo's AGENTS.md sets that the change breaks), **Rework** (architecture changes, each with a short plan and size)
and **Judgment calls**. End with plain fields, one per line. Write exactly one `Verdict:` with one value:
`debt reduced`, `no debt added`, `debt added` or `rework needed`. Include
`Plan: matched | drifted: <what> | none (full review)`,
`Debt reduced:`, `Debt added:`, `Net lines: +a / −d`, `Smaller shape: none (<why>) | <reshape, size>`, and
`Compound: none | <one fast lint, check or AGENTS.md rule that catches a repeated bug class found here>`. Skeptical
and specific, no style nits. Under 800 words plus the inventory.
