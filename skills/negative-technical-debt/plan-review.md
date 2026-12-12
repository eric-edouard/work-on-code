# Checking a plan

Review independently before code. Read the original requirements, repo instructions, architecture and spec if present.
Search the live repo for each affected concept and caller yourself. Do not edit or delegate.

1. Map each requirement to a planned change and an observable acceptance check. Flag omissions, scope drift and
   material decisions left to the builder. Preserve settled choices. Resolve technical questions from the repo.
2. Try to break the approach with a reachable input or sequence. Trace it across the relevant interfaces, including
   partial failure, retry, migration or rollout order where applicable. What test would expose the failure?
3. Check every question in [architecture.md](architecture.md). Look for a simpler solution using existing owners
   and helpers. Trace each deletion and new limit in the debt plan to callers and user-visible behavior.
   An unmigrated caller or unstated behavior change requires a reshape.

Return under 300 words. Require changes only for concrete gaps. Cite the requirement or file:line, consequence
and smallest correction. Do not invent objections to fill a quota.

- `Plan: passes` or `Plan: reshape` (with each concrete change)
- `Questions:` one per unresolved product or design decision that changes the plan, or `none`.
