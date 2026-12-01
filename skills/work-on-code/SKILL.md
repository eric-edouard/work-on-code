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
| **Build** | Visible T3 worktree thread (junior/fast rank, signed with `Agent-Model` trailer) | Visible T3 worktree thread (frontier rank, signed with `Agent-Model` trailer) |
| **Tests** | Fast tests on core logic; check UI/scripts by running them | Full regression coverage on every strict path |
| **Review** | **1 single cross-provider advisory pass** (`review.ts`, `medium` effort). Fix the real bugs, run tests, **no confirm loop.** | **Hard-blocking cross-provider verdict** (`review.ts --strict`, `high` effort) + bounded confirm (max 2). **Only findings touching strict blast-radius domains may block**; anything else in the PR is `Later`. |
| **Merge gate** | Passing deterministic checks + 1 posted advisory review | Passing deterministic checks + passing strict `debt-verdict` on head |

## Models: zero hardcoded slugs, live usage & cross-provider review

- **Never hardcode a model slug anywhere.** Discover live models from the active provider (T3 `model-manifest.json` +
  `usage-model-rates.json`, `codex debug models`, `claude --help`, or `agy models`) and map them to four ranks:
  **frontier** › **senior** › **junior** › **intern** (skipping Haiku, orchestrator, and vision/computer-use models).
- **Per-user picks** live in `~/.agents/work-on-code.json` (by rank, never model slug; optional `pi` picks are the only
  place a model id is named). Keep raw CLI safety flags when invoking outside T3: `codex exec` needs
  `-c allow_login_shell=false -c 'shell_environment_policy.inherit="core"' </dev/null` and `-s read-only|workspace-write`
  (or `danger-full-access` when `codexBuildSandbox` sets it); `pi` runs under `env -i`; `agy` reviews run under `env -i`
  with `--sandbox --disable-slash-commands` and read-only deny permissions.
- **Cross-provider review:** always run `review.ts` on a **different provider** than the builder when two review-capable
  providers (`claude`, `codex`, `agy`) are available. Never burn heavily loaded `codex` frontier (`astra`) by default — use
  `medium` effort on a fresh cross-provider `senior`/`junior` model (reserve `high` strictly for Strict PRs).
- **Initial session prompt (3 plain-English propositions):** before planning or delegating, check configured CLIs are
  ready (`command -v`, `codex login status`, `pi --list-models`), read live 24h/7d subscription usage (from
  `~/.t3/userdata/settings.json` and `usage-scan-cache-v17.json` on Mac), and ask **one clear question with 3
  usage-aware propositions** (plus any configured optional pick):
  1. **Balanced (Recommended)** — lightest fresh subscriptions, cross-provider review.
  2. **Fast & Light** — fastest junior builder + cross-provider review.
  3. **Careful / Max Quality** — strongest fresh frontier model + independent cross-provider review.

## T3 Code: full UI visibility & durable workflows

- **Full durable lifecycle (`t3-workflow.ts`, installed at `~/.t3/workflows/work-on-code.ts`):**
  - New task: `t3 workflow start work-on-code --key <key> --input '{"project":"<path>","goal":"...","strict":false}'`
  - Existing PR: `t3 workflow start work-on-code-review --key <key> --input '{"project":"<path>","pr":123,"worktreePath":"<path>"}'`
  - Plan, Build, Fix, and Base Review all run as **live T3 threads** (watch tool calls, edits, diffs and steer live on
    Mac or phone); the 3-proposition setup picker, strict confirm escalations, and land retries appear as native T3
    `ask()` cards.
- **Standalone delegated runs** (when running from an interactive session with T3 active): launch builders via
  `t3 thread start <project> "<prompt>" --title "<step>" --provider <id> --model <slug> [--option <effort>] [--worktree <ref> --branch <name>] --wait --json`
  and follow-ups via `t3 thread send <id> "<msg>" --wait --json`. Keep read-only reviews on `review.ts`.

## Signing every step (model provenance)

Standard, queryable provenance with zero code comments or git tags:
- **Git commits (build, fix):** end every commit message with standard git trailers (blank line before them):
  ```
  Agent-Model: <provider>/<model> (effort: <effort>)
  Agent-Step: build | fix-1 | fix-2
  ```
  Query anytime: `git log --format='%h %s | %(trailers:key=Agent-Model,valueonly,separator= )'`.
- **Plan & Verdict:** include `Signed: <provider>/<model> (effort: <effort>)` in `## Debt plan` and `## Debt verdict`;
  `review.ts` also logs `provider`, `model`, `effort` and `kind` to `~/.agents/work-on-code-runs.jsonl`.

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
