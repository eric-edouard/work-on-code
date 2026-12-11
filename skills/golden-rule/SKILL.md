---
name: golden-rule
description: >
  Production code discipline under one rule: every change leaves less technical debt than before. Read before planning,
  writing, fixing, reviewing, or merging production code (bypass for POCs, throwaway spikes, or prototypes by judgment —
  no marker file needed). Single-thread-first: one warm thread owns read → plan → build → fix; an independent
  reviewer produces debt reduced or debt added + tracked debt issues (no confirm loops; the repo's merge door checks
  the verdict). Work spanning several PRs: big-code-work.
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
     available (e.g. via `load-balancer` / `delegate_task` in T3 Code; fallback: a native subagent). Pass only
     what **Review** step 2 lists (`plan-review.md` instead of `verdict-review.md` for a plan; only a plan review is
     read-only).
- **No swarms:** never a Workflow, a second reviewer on the same plan or PR, or more than 4 concurrent builders unless
  the user asks.
- Work spanning several PRs: the `big-code-work` skill when installed (one orchestrator, a warm builder per PR, each
  PR run under this skill).

## Before coding

- Read the area, its callers, and its data end to end. State assumptions; if a request reads two ways, ask.
- Before bolting a feature on, ask what shape makes it *and* existing code simpler, and restructure first.
- A measured fix that misses its target means the shape is suspect: inspect what actually runs (inputs, coverage,
  or a working/best-performing case), name the structural cause, offer redesign options with a pick, never one more layer.
- Verdict on the foundation: **sound** (smallest clean diff), **shaky** (fix foundation first — no behavior flags,
  duplicated logic, synced copies, or timeouts hiding races), or **wrong** (propose rebuilding or file a debt item, see **Filing debt**).
- When adding a function, type, module, or concept, read `architecture.md` first.
- **PR size:** batch related changes by area, but split when a PR would run more than ~100 changed test files or ~1,500
  hand-written diff lines. Decide it from the plan's inventory; recheck after the first commit (`git diff --stat`, the
  changed tests) and split at a seam into stacked PRs if over. Mechanical sweeps (rename, format, codemod) go alone, in a
  PR whose description holds the script that made them.

## Two tracks

| | **Default** (ordinary features, fixes, UI, refactors, tooling) | **Strict** (money/payments, auth/trust boundaries, external sends, migrations/deletes, or `.work-on-code.json` `{"strict": ["glob/..."]}` paths; `"design"` globs skip review) |
|---|---|---|
| **Plan** | 1-line `## Debt plan` (shape + deletes + behavior); non-trivial features and multi-PR plans also run a fresh independent cross-provider `plan-review.md` reviewer (skip for trivial / 1-file fixes) | Full `## Debt plan` (`rg` inventory, shape, state, deletes, behavior, net lines) + fresh independent `plan-review.md` reviewer |
| **Build** | Same warm thread (sign commits with `Agent-Model` trailer) | Same warm thread (sign commits with `Agent-Model` trailer) |
| **Tests** | Fast tests on core logic; run UI/scripts to verify | Full regression coverage on every strict path |
| **Review** | 1 fresh independent cross-provider reviewer (`verdict-review.md`; fallback: native subagent) | 1 fresh independent cross-provider reviewer (`verdict-review.md`, strongest available model; fallback: native subagent) |

## Plan & signing

Every plan ends with `## Debt plan` (copied into the PR description; delete `PLAN.md` at PR time):

```
## Debt plan
Track: default | strict (<trigger>)
Signed: <provider>/<model> (effort: <effort>), thread: <T3 thread title> (<thread id>)
Inventory: <Default: 1-line summary | Strict: file:line + rg ran>
Shape: where the one source of truth lives and what simplifies first
State: <each new piece of state and its owner, or "none">
Deletes: what goes (dead paths, old names, duplicates)
Behavior: per deletion, new limit or threshold: its callers, what the user sees, why that stays the same (or "none")
Net lines: expected +a / −d
```

End every build/fix commit message with standard git trailers (blank line before them):
```
Agent-Model: <provider>/<model> (effort: <effort>)
Agent-Thread: <thread id> (<T3 thread title>)
Agent-Step: build | fix-1
```

In T3 the thread id is `$T3CODE_THREAD_ID` and `t3_thread_read` on it gives the title; outside T3 drop the thread parts.

## Review, track debt & merge

1. **Push branch & open PR** (the repo's `.githooks/pre-push` / CI runs deterministic checks).
2. **Spawn one fresh independent reviewer** (prefer cross-provider when available, fallback to a native subagent
   that can edit; **no implementation context**: do not summarize your reasoning or justify choices). Its task, copied
   as-is with the `<>` filled and nothing added (never "read-only" or "don't edit": it may fix small items):
   `Review <PR url> for technical debt. Checkout: <repo path>, base <base>, head <sha>. Read
   ~/.agents/skills/golden-rule/verdict-review.md and ~/.agents/skills/golden-rule/architecture.md and follow them:
   post the ## Debt verdict, file the debt items, then fix the small Fix-now items yourself as review-fix.md allows,
   or hand them back.` Add the parent issue only if the PR says `Part of` / `Closes #N`.
   Stay idle (no commits) until it reports.
3. **Act on what it hands back (no confirm loop):**
   - Fix the handed-back `Fix now` items in your warm thread (commits marked `Agent-Step: fix-N`), re-run deterministic
     checks, push, and list them on the verdict's own `Fixes after review:` line (the one verdict line a builder edits;
     the merge door reads it only there). No re-review: `Head:` stays the reviewed sha.
   - For each Fix-now finding, `Compound:` names the command that would have found it, or `none`.
     Exact (every hit is a violation, no hits on the fixed tree): extend the repo's existing gate/config in this PR;
     a new gate file needs the owner. Never add a gate that still needs judgment.
     Needs judgment: if `docs/health/map.json` exists, append `{command, why, from}` to its `inbox` list (`from`: PR URL).
     The next re-map places it; no map, or `none`: nothing more to do.
4. **`## Debt verdict`** fields: `Track:`, `Signed:`, `Reviewed-by:`, `Head:` (the sha reviewed; only listed fix
   commits may follow it, anything else needs a new review), `Epic:`, `Plan:`, `Verdict: debt reduced | debt added`, `Net lines:`, `Debt reduced:`, `Debt added:`,
   `Tracked issues:`, `Fixes after review:`, `Compound:`. Nobody shortens it; a "PASS" or "LGTM" is no verdict.
5. **Log & merge:** append one cross-app telemetry line with
   `bun ~/.agents/skills/golden-rule/log.ts --event pr --pr <url> --track <default|strict> --verdict "<debt reduced|debt added>" --model <model> --net "<+a/-d>" [--issues "#1,#2"] [--seconds N]`.
   When a caller owns the merge (`big-code-work`, `mad-issue-workflow`), stop here and return the PR url and head sha
   without merging. Otherwise merge through the repo's merge door when it has one (it checks the verdict), else
   `gh pr merge --match-head-commit <sha>`. An epic closes only through the repo's close door when it has one (else
   only with every box ticked).

## Filing debt

Each debt item goes where the project tracks work, and works the same either way:
- **Where:** on board.madworks.ai when `python3 -I ~/.agents/skills/golden-rule/board-debt.py` prints a project key
  (file with `board-debt.py "<title>" "<body>"`), else a GitHub issue labeled `debt` (`gh issue create -l debt`).
- **What:** a title, then a body with `file:line`, why, and the link of the PR it came from; both get the `debt` label.
- **Tracked:** the printed link goes in the PR's `Tracked issues:`.
- **Closed:** the PR that fixes it says `Closes #N` (GitHub) or `Closes <KEY-N>` (board); merging closes it.

Every follow-up, out-of-scope, not-done or next-step line in a PR body is its own debt item; a parent epic is never the
tracker.

## Telemetry

All `golden-rule` runs append structured JSONL (`at`, `app`, `event`, `pr`, `track`, `model`,
`verdict`, `issues`, `net`, `seconds`) to `~/.agents/work-on-code-runs.jsonl` (`0600`), automatically tagging the host
app (`antigravity`, `claude-code`, `codex`, `t3`, `opencode`, `pi`, `shell`). Analyze anytime with
`python3 -I ~/.agents/skills/golden-rule/audit.py [days] [project]`.
What reviews still catch, per repo, day and track (from merged PRs' verdicts on GitHub; a falling rate means
gates are taking over): `python3 -I ~/.agents/skills/golden-rule/review-rate.py [days] [owner,...] [repo]`.
