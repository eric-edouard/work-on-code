---
name: golden-rule
description: >
  Production code discipline under one rule: every change leaves less technical debt than before. Read before planning,
  writing, fixing, reviewing, or merging production code (bypass for POCs, throwaway spikes, or prototypes by judgment —
  no marker file needed). Single-thread-first: one warm thread owns read → plan → build → fix; two tracks (Default
  advisory vs Strict blast-radius), fresh review.ts verdict, safe land.ts, and unified cross-app telemetry. For AFK T3
  workflows or multi-provider orchestration, invoke orchestrate-code explicitly.
---

# golden-rule

**Production code only — bypass for POCs.** If the work is a throwaway POC, spike, or prototype, rely on your judgment
and skip this skill entirely (no `.poc` marker file needed; to push a scratch POC repo straight to `main` when it has no
`.work-on-code.json`, prefix `POC=1 git push …`).

**Every production change leaves less technical debt than before, features included.** Negative net lines is the target;
deleting code is the best outcome. Deterministic checks (`bun run check`, tests, lints) are the hard gate everywhere; a
single fresh LLM review catches real bugs without trapping ordinary work in confirm loops.

## Single-thread-first (default)

- **Stay in your one warm thread** for read → plan → build → fix (faster, 2×–5× fewer tokens, zero handoff context loss).
  Never run a 3-proposition model interview or offload ordinary builds to T3 threads or other CLIs; use the session model
  you are already in.
- **Delegate only for 3 jobs**, using native live subagents in your host app (never opaque shell CLIs except `review.ts`):
  1. **Noisy bulk read-only scans / log triage** (offload `rg` sweeps, caller inventories, or huge logs to a cheap
     `intern` subagent so the main thread avoids context rot).
  2. **True parallel independent fan-out** (N unrelated files, modules, or repos at once).
  3. **Fresh adversarial review** (`plan-review.md`, `base-review.md`, `review.ts` where isolation prevents bias).
- For AFK T3 durable workflows or multi-provider routing, invoke the opt-in `orchestrate-code` skill explicitly.

## Before coding

- Read the area, its callers and its data end to end. State assumptions; if a request reads two ways, ask.
- Before bolting a feature on, ask what shape makes it *and* existing code simpler, and restructure first.
- Verdict on the foundation: **sound** (smallest clean diff), **shaky** (fix foundation first — no behavior flags,
  duplicated logic, synced copies, or timeouts hiding races) or **wrong** (propose rebuilding the module or file a
  `debt` issue if urgent).
- When adding a function, type, module or concept, read `architecture.md` first.

## Two tracks

| | **Default** (ordinary features, fixes, UI, refactors, tooling) | **Strict** (money/payments, auth/trust boundaries, external sends, migrations/deletes, or `.work-on-code.json` `strict`/`reviewer` policy) |
|---|---|---|
| **Plan** | 1-line `## Debt plan` (shape + deletes) | Full `## Debt plan` (`rg` inventory, shape, state, deletes, net lines) + fresh `plan-review.md` check |
| **Build** | Same warm thread (commits signed with `Agent-Model` trailer) | Same warm thread (commits signed with `Agent-Model` trailer) |
| **Tests** | Fast tests on core logic; check UI/scripts by running them | Full regression coverage on every strict path |
| **Review** | **1 single fresh advisory pass** (`review.ts`, `medium` effort). Fix the real bugs, run tests, **no confirm loop.** | **Hard-blocking fresh verdict** (`review.ts --strict`, `high` effort) + bounded confirm (max 2). **Only findings touching strict blast-radius domains may block**; anything else is `Later`. |
| **Merge gate** | Passing deterministic checks + 1 posted advisory review | Passing deterministic checks + passing strict `debt-verdict` on head |

## Plan & signing

Every plan ends with `## Debt plan` (copied into the PR description; delete `PLAN.md` at PR time):

```
## Debt plan
Track: default | strict (<trigger>)
Signed: <provider>/<model> (effort: <effort>)
Inventory: <Default: 1-line summary | Strict: file:line + rg ran>
Shape: where the one source of truth lives and what simplifies first
State: <each new piece of state and its owner, or "none">
Deletes: what goes (dead paths, old names, duplicates)
Net lines: expected +a / −d
```

End every build/fix commit message with standard git trailers (blank line before them):
```
Agent-Model: <provider>/<model> (effort: <effort>)
Agent-Step: build | fix-1 | fix-2
```

## Review, Compound & Land

1. **Push once** (the repo's pre-push hook runs the deterministic check). Never merge `main` mid-review except on a real
   conflict.
2. **Run one fresh review** from outside the checkout (prefer a different fresh provider when available; never burn a
   near-cap subscription — honor live quota or user preference):
   - Default (advisory): `cd ~ && bun ~/.agents/skills/golden-rule/review.ts <checkout> <pr> <codex|claude|agy> <model> medium`
   - Strict (blocking): `cd ~ && bun ~/.agents/skills/golden-rule/review.ts <checkout> <pr> --strict <codex|claude|agy> <model> high`
   - Never hardcode a model slug; discover live models (`agy models`, `codex debug models`, `claude --help`) and skip
     nano/Haiku-tier (<\$1/M output) models for reviews.
3. **Act on findings:**
   - **Default track:** fix real bugs found, run tests, push, write `## Debt verdict` to the PR body, and **land — no
     confirm loop.**
   - **Strict track:** fix every strict-domain `Blocking` item, push, and run `review.ts <checkout> <pr> confirm <cli> <model> medium`
     (at most 2 confirms; `Reshaped: yes` triggers one fresh strict review). If still blocked after confirm #1/#2,
     escalate to the user. **Never close and reopen a PR to reset `MAX_CONFIRMS`.**
4. **Compound:** if the review's `Compound:` line names a repeatable bug class a fast lint, test, or one-line `AGENTS.md`
   rule would catch in seconds, add it or file a `compound` issue.
5. **Write `## Debt verdict`** in the PR description (`Reviewed:`, `Track:`, `Signed:`, `Verdict:`, `Net lines:`,
   `Debt reduced:`, `Debt added:`, `Fixes after review:`, `Compound:`).
6. **Land in trains:** run `bun ~/.agents/skills/golden-rule/land.ts <pr> [area...]` (from `~` with `LAND_DIR=<checkout>`
   or from the checkout). On exit `3` (base touched PR files), run `base-review.md` and pass `LAND_BASE_CHECKED=<sha>`.
   On conflict, resolve, push, and run `review.ts <checkout> <pr> land <cli> <model> medium`.
7. **Report & clean up:** report verdict, reworks, net lines, merge (on passing gate), and sweep the merged worktree
   (`worktree-sweep.sh`).

## Rules & Telemetry

- Code reaches a default branch only through a branch and PR (`gate.ts` enforces this via `PreToolUse` and global
  `pre-push`, see `gate.md`). Docs, memory, data, and `.work-on-code.json` `design` globs skip review; agent instructions
  (`AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `prompts/`, `skills/`) are functional code.
- Generated files (lockfiles, codegen, snapshots) are skipped by reviewers and excluded from net lines.
- **Cross-app logs:** `gate.ts`, `review.ts`, and `land.ts` (plus `orchestrate-code`'s workflow) all append structured
  JSONL records (`at`, `app`, `event`, `provider`, `model`, `effort`, `verdict`, `tokens`, `seconds`, `outcome`) to
  `~/.agents/work-on-code-runs.jsonl` (`0600`) regardless of host app. Analyze bottlenecks anytime with
  `python3 -I ~/.agents/skills/golden-rule/audit.py [days] [project]`.
