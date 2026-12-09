---
name: golden-rule
description: >
  Production code discipline under one rule: every change leaves less technical debt than before. Read before planning,
  writing, fixing, reviewing, or merging production code (bypass for POCs, throwaway spikes, or prototypes by judgment —
  no marker file needed). Single-thread-first: one warm thread owns read → plan → build → fix; an independent
  reviewer produces debt reduced or debt added + tracked debt issues (no confirm loops; the repo's merge door checks
  the verdict). For AFK T3 workflows or multi-provider builds, invoke orchestrate-code explicitly.
---

# golden-rule

**Production code only — bypass for POCs and internal docs.** If the work is a throwaway POC, spike, or prototype, rely on your judgment and skip this skill completely (no `.poc` file needed). Internal-only docs, markdown, and code comments (`.md`, comments) also skip independent review — never exempt public/client-facing pages, rendered UI/copy, or `AGENTS.md`/skill files.

**Every production change leaves less technical debt than before, features included.** Negative net lines is the target;
deleting code is the best outcome. Deterministic checks (`bun run check`, tests, lints) are the hard gate; an
independent reviewer gives honest debt signal without blocking loops.

## Single-thread-first (default)

- **Stay in your one warm thread** for read → plan → build → fix (faster, 2×–5× fewer tokens, zero handoff loss). Use
  the session model you are already in — never run a 3-proposition model interview or offload ordinary builds to T3 or
  shell CLIs.
- **Scoped turns:** finish one clean milestone and hand back instead of chaining 30+ min mega-runs that block the main
  thread, unless the user explicitly asked for an end-to-end or AFK run.
- **Delegate only for 3 jobs**, using **live subagents** in your host app (visible in UI, never opaque CLI scripts;
  native subagents for jobs 1–2, cross-provider when available for job 3):
  1. **Noisy bulk read-only scans / log triage** (offload `rg` sweeps, caller inventories, or huge logs to a cheap
     `intern` / fast subagent so the main thread stays lean).
  2. **True parallel independent fan-out** (N unrelated files, modules, or repos at once).
  3. **Fresh independent review** — **zero context of the implementation**: prefer a **cross-provider** reviewer when
     available (e.g. via `load-balancer` / `delegate_task` in T3 Code; fallback: native read-only subagent). Pass only
     the git diff range and HEAD sha, the PR's `## Debt plan` (and parent issue `#N` if any), `architecture.md`, and
     `verdict-review.md` (or `plan-review.md`).
- For AFK T3 durable workflows or multi-provider builds, invoke the opt-in `orchestrate-code` skill explicitly.

## Before coding

- Read the area, its callers, and its data end to end. State assumptions; if a request reads two ways, ask.
- Before bolting a feature on, ask what shape makes it *and* existing code simpler, and restructure first.
- Verdict on the foundation: **sound** (smallest clean diff), **shaky** (fix foundation first — no behavior flags,
  duplicated logic, synced copies, or timeouts hiding races), or **wrong** (propose rebuilding or file a `debt` issue).
- When adding a function, type, module, or concept, read `architecture.md` first.

## Two tracks

| | **Default** (ordinary features, fixes, UI, refactors, tooling) | **Strict** (money/payments, auth/trust boundaries, external sends, migrations/deletes, or `.work-on-code.json` `{"strict": ["glob/..."]}` paths; `"design"` globs skip review) |
|---|---|---|
| **Plan** | 1-line `## Debt plan` (shape + deletes); non-trivial features / multi-issue batches also run a fresh independent `plan-review.md` reviewer (skip for trivial / 1-file fixes) | Full `## Debt plan` (`rg` inventory, shape, state, deletes, net lines) + fresh independent `plan-review.md` reviewer |
| **Build** | Same warm thread (sign commits with `Agent-Model` trailer) | Same warm thread (sign commits with `Agent-Model` trailer) |
| **Tests** | Fast tests on core logic; run UI/scripts to verify | Full regression coverage on every strict path |
| **Review** | 1 fresh independent cross-provider reviewer (`verdict-review.md`; fallback: native subagent) | 1 fresh independent cross-provider reviewer (`verdict-review.md`, strongest available model; fallback: native subagent) |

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
Agent-Step: build | fix-1
```

## Review, track debt & merge

1. **Push branch & open PR** (the repo's `.githooks/pre-push` / CI runs deterministic checks).
2. **Spawn one fresh independent reviewer** (prefer cross-provider when available, fallback to native read-only
   subagent; **no implementation context** — do not summarize your reasoning or justify choices). Give it only:
   - The repo checkout path, `git diff <base>...HEAD`, and the reviewed HEAD sha (`git rev-parse HEAD`)
   - The PR's `## Debt plan` (and the parent issue if the PR says `Part of` / `Closes #N`)
   - Instructions to read `~/.agents/skills/golden-rule/verdict-review.md` and
     `~/.agents/skills/golden-rule/architecture.md`
3. **Act on the review (no confirm loop):**
   - Fix real bugs (`Fix now`) in your warm thread, re-run deterministic checks, and push.
   - File any remaining technical debt (`Track as debt issue`) as GitHub issues labeled `debt` (with file:line and why)
     and link them in `## Debt verdict`. Every follow-up, out-of-scope, not-done or next-step line in a PR body is its
     own open issue linked there; a parent epic or a later lane is never the tracker.
   - If `Compound:` names a repeatable bug class a fast lint, test, or one-line `AGENTS.md` rule catches in seconds, add
     it or file a `compound` issue.
4. **Write `## Debt verdict`** in the PR description:
   `Track:`, `Signed:`, `Reviewed-by:`, `Head:` (the sha reviewed; re-review after any later push), `Epic:`,
   `Plan:`, `Verdict: debt reduced | debt added`, `Net lines:`, `Debt reduced:`, `Debt added:`, `Tracked issues:`,
   `Fixes after review:`, `Compound:`. An orchestrator never shortens it; a "PASS" or "LGTM" is no verdict.
5. **Log & merge:** append one cross-app telemetry line with
   `bun ~/.agents/skills/golden-rule/log.ts --event pr --pr <url> --track <default|strict> --verdict "<debt reduced|debt added>" --model <model> --net "<+a/-d>" [--issues "#1,#2"] [--seconds N]`,
   merge through the repo's merge door when it has one (it checks the verdict), else
   `gh pr merge --match-head-commit <sha>`, and sweep merged worktrees (`worktree-sweep.sh`). Then strip your own
   worktree instead of removing it (a T3 thread may revive it): delete its `node_modules`, build output, downloads,
   datasets and scratch files (never `.env`), and the servers, simulators and VMs the run started. An epic closes only
   through the repo's close door when it has one (else only with every box ticked); the thread that ran it never
   reviews its train or closes it.

## Telemetry

All `golden-rule` and `orchestrate-code` runs append structured JSONL (`at`, `app`, `event`, `pr`, `track`, `model`,
`verdict`, `issues`, `net`, `seconds`) to `~/.agents/work-on-code-runs.jsonl` (`0600`), automatically tagging the host
app (`antigravity`, `claude-code`, `codex`, `t3`, `opencode`, `pi`, `shell`). Analyze anytime with
`python3 -I ~/.agents/skills/golden-rule/audit.py [days] [project]`.
