---
name: work-on-code
description: >
  How to work on code: every change leaves less technical debt than before. Read before planning, writing, fixing,
  reviewing or merging code. Two tracks: Default (fast, 1-line plan, 1 cross-provider advisory review, no confirm loop)
  and Strict (money/payments, auth/trust boundaries, external sends, migrations/deletes, or repo strict/reviewer
  policy). Includes live-usage 3-proposition provider selection, T3 Code workflows, step model signing, and Compound
  checks.
---

# work-on-code

**Every change leaves less technical debt than before, features included.** Negative net lines is the target; deleting
code is the best outcome. Deterministic checks (`bun run check`, tests, lints) are the hard gate everywhere; LLM review
catches real bugs without trapping ordinary work in multi-round confirm loops.

## Before coding

- Read the area, its callers and its data end to end. State assumptions; if a request reads two ways, ask.
- Before bolting a feature on, ask what shape makes it *and* existing code simpler, and restructure first.
- Verdict on the foundation: **sound** (smallest clean diff), **shaky** (fix foundation first — no behavior flags,
  duplicated logic, synced copies, or timeouts hiding races) or **wrong** (propose rebuilding the module or file a
  `debt` issue if urgent).
- When adding a function, type, module or concept, read `architecture.md` first.

## Two tracks (no mode juggling)

| | **Default** (ordinary features, fixes, UI, refactors, tooling) | **Strict** (money/payments, auth/trust boundaries, external sends, migrations/deletes, or `.work-on-code.json` `strict`/`reviewer` policy) |
|---|---|---|
| **Plan** | 1-line `## Debt plan` (shape + deletes) | Full `## Debt plan` (`rg` inventory, shape, state, deletes, net lines) + fresh `plan-review.md` check |
| **Build** | One warm thread (read → plan → build → fix, signed with `Agent-Model` trailer) | One warm thread (plan → fresh `plan-review` → build → fix, signed with `Agent-Model` trailer) |
| **Tests** | Fast tests on core logic; check UI/scripts by running them | Full regression coverage on every strict path |
| **Review** | **1 single cross-provider advisory pass** (`review.ts`, `medium` effort). Fix the real bugs, run tests, **no confirm loop.** | **Hard-blocking cross-provider verdict** (`review.ts --strict`, `high` effort) + bounded confirm (max 2). **Only findings touching strict blast-radius domains may block**; anything else in the PR is `Later`. |
| **Merge gate** | Passing deterministic checks + 1 posted advisory review | Passing deterministic checks + passing strict `debt-verdict` on head |

## Models: zero hardcoded slugs, live quota & cross-provider review

- **Never hardcode a model slug anywhere.** Discover live models from the active provider (`codex debug models`, `agy models`
  for non-orchestrator `gemini-*` base slugs, `claude --help`, or T3 `model-manifest.json` + `usage-model-rates.json`) and
  map them to four ranks: **frontier** › **senior** › **junior** › **intern** (skipping Haiku, orchestrator, and
  vision/computer-use models).
- **Always ask — zero saved picks config.** Never save or reuse a config JSON of past model picks. Before planning or
  delegating, check configured CLIs (`command -v`, `codex login status`), read **real live quota %** (`usageLimitSources` in
  `~/.t3/userdata/settings.json` / `agy --print /usage --output-format json`, latest `~/.codex/sessions/.../*.jsonl`
  `rate_limits`, and each Claude instance's `homePath` — never assuming missing cache buckets are `0`), and ask **one clear
  question with 3 usage-aware propositions**:
  1. **Balanced (Recommended)** — lightest fresh subscriptions, cross-provider review.
  2. **Fast & Light** — fastest junior builder + cross-provider review.
  3. **Careful / Max Quality** — strongest fresh frontier model + independent cross-provider review.
- **Mechanical work → `intern` / `junior`:** Route pre-plan `rg`/caller inventories, long log reads, mechanical multi-file
  edits/renames/deletes, standalone targeted PR fixes, `base-review`, Default advisory/confirm/land checks, and PR
  housekeeping to the lightest fresh provider's `intern`/`junior` rank instead of burning `senior`/`frontier`.
- **Single thread first; live subagents over shell CLIs:** Keep coupled plan → build → fix work in one warm thread (faster,
  2×–5× fewer tokens, zero handoff loss). Delegate only for noisy bulk reads/logs, true parallel independent fan-out, or
  fresh adversarial reviews — using native in-app subagents (same provider) or `t3 thread start` / `t3-workflow.ts`
  (cross-provider) so work stays live and visible. Reserve opaque CLI invocations strictly for `review.ts` (which keeps
  raw CLI safety flags: `codex exec` needs `-c allow_login_shell=false -c 'shell_environment_policy.inherit="core"' </dev/null`
  and `-s read-only`; `agy` reviews run under `env -i` with `--sandbox --disable-slash-commands` and read-only deny
  permissions; Codex builds use `-s danger-full-access` so they can commit and push).
- **Cross-provider review:** run `review.ts` on a **different provider** than the builder when a fresh second provider is
  available (or honor the user's chosen setup when other subscriptions are near cap). Never burn heavily loaded `codex`
  frontier by default — use `medium` effort on a fresh `senior`/`junior` model (reserve `high` strictly for Strict PRs).

## T3 Code: durable single-thread workflows

- **Full durable lifecycle (`t3-workflow.ts`, installed at `~/.t3/workflows/work-on-code.ts`):**
  - New task: `t3 workflow start work-on-code --key <key> --input '{"project":"<path>","goal":"...","strict":false}'`
  - Existing PR: `t3 workflow start work-on-code-review --key <key> --input '{"project":"<path>","pr":123,"worktreePath":"<path>"}'`
  - Plan, Build, and Fix run in **one warm live T3 worktree thread** (watch tool calls, edits, diffs and steer live on
    Mac or phone); fresh `plan-review` and `base-review` appear as separate live read-only threads, and setup / strict
    escalations / land retries appear as native T3 `ask()` cards.
- **Interactive sessions (Antigravity, Claude Code, Codex):** stay in your current warm thread for read → plan → build →
  fix instead of offloading builds to `t3 thread start`. Use native in-app subagents (or `t3 thread start` only when
  cross-provider visibility is needed) strictly for the 3 delegation jobs above, and keep read-only verdicts on `review.ts`.

## Signing every step (model provenance)

Standard, queryable provenance with zero code comments or git tags:
- **Git commits (build, fix):** end every commit message with standard git trailers (blank line before them):
  ```
  Agent-Model: <provider>/<model> (effort: <effort>)
  Agent-Step: build | fix-1 | fix-2
  ```
  Query anytime: `git log --format='%h %s | %(trailers:key=Agent-Model,valueonly,separator= )'`.
- **Plan, Verdict & Telemetry:** include `Signed: <provider>/<model> (effort: <effort>)` in `## Debt plan` and `## Debt verdict`;
  `gate.ts`, `review.ts`, `land.ts`, and `t3-workflow.ts` all append structured JSONL records (`at`, `app`, `event`,
  `provider`, `model`, `effort`, `verdict`, `tokens`, `seconds`, `outcome`) to `~/.agents/work-on-code-runs.jsonl` (`0600`)
  regardless of which host app invoked them.

## Bundles & session hygiene

- Batch related work into one PR per goal (split out strict paths when a feature mixes ordinary and high-risk changes).
  Push when ready so pre-push checks run once; run only focused tests while iterating.
- Keep main session context lean: delegate bulk reads/searches to `intern`, read files by range, tail/filter command
  output, never poll in sleep loops, and keep plan state in `PLAN.md` (moved into the PR body and deleted at PR time).
- Stop signals: replay a failing run end to end before fixing; revert a failed fix before the next; fix flaky tests at
  their root cause, never by raising timeouts.

## Plan (before code)

Every plan ends with `## Debt plan` (copied into the PR description):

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

## Review, Compound & Land

1. **Push once** (the repo's pre-push hook runs the deterministic check). Never merge `main` mid-review except on a real
   conflict.
2. **Run one fresh cross-provider review** from outside the checkout:
   - Default (advisory): `cd ~ && bun ~/.agents/skills/work-on-code/review.ts <checkout> <pr> <codex|claude|agy> <model> medium`
   - Strict (blocking): `cd ~ && bun ~/.agents/skills/work-on-code/review.ts <checkout> <pr> --strict <codex|claude|agy> <model> high`
3. **Act on findings:**
   - **Default track:** fix real bugs found, run tests, push, write `## Debt verdict` to the PR body, and **land — no
     confirm loop.**
   - **Strict track:** fix every strict-domain `Blocking` item, push, and run `review.ts <checkout> <pr> confirm <cli> <model> medium`
     (at most 2 confirms; `Reshaped: yes` triggers one fresh strict review). If still blocked after confirm #1/#2,
     escalate to the user (T3 `ask()`). **Never close and reopen a PR to reset `MAX_CONFIRMS`.**
4. **Compound:** if the review's `Compound:` line names a repeatable bug class that a fast lint, test or one-line
   `AGENTS.md` rule would catch in seconds, add it or file a `compound` issue so LLM reviews never spend time on it again.
5. **Write `## Debt verdict`** in the PR description (`Reviewed:`, `Track:`, `Signed:`, `Verdict:`, `Net lines:`,
   `Debt reduced:`, `Debt added:`, `Fixes after review:`, `Compound:`).
6. **Land in trains:** run `bun ~/.agents/skills/work-on-code/land.ts <pr> [area...]` (from `~` with `LAND_DIR=<checkout>`
   or from the checkout). On exit `3` (base touched PR files), run `base-review.md` and pass `LAND_BASE_CHECKED=<sha>`.
   On conflict, resolve, push, and run `review.ts <checkout> <pr> land <cli> <model> medium`.
7. **Report & clean up:** report verdict, reworks, net lines, merge (on passing gate), and sweep the merged worktree
   (`worktree-sweep.sh`).

## Rules

- Code reaches a default branch only through a branch and PR (`gate.ts` enforces this via `PreToolUse` and global
  `pre-push`, see `gate.md`). Docs, memory, data, and `.work-on-code.json` `design` globs skip review; agent instructions
  (`AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `prompts/`, `skills/`) are functional code.
- Generated files (lockfiles, codegen, snapshots) are skipped by reviewers and excluded from net lines.
- Measure bottlenecks with data: `python3 -I ~/.agents/skills/work-on-code/audit.py [days] [project]`.
