# Small: not production code

POCs, spikes, prototypes, internal docs and comments, data commits, design-only changes, and paths the repo's own
rules call non-production.

- **Negative technical debt here:** leave it no worse. No debt plan, no reviewer, no verdict.
- Apply [Goal verification](../SKILL.md#goal-verification) around the final landing, including direct pushes.
- Make the change, run the checks the repo runs for it (often only its fast pre-push), and commit; push straight to
  the default branch only where the repo's rules allow it, else open a PR and merge it once checks pass.
- It turned out to touch production code: it is medium. Re-route to `medium.md`.
