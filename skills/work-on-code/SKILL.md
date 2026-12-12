---
name: work-on-code
description: >
  How code gets built, under one rule: every change leaves less technical debt than before. Read before planning,
  writing, fixing, reviewing, or merging production code, and whenever the user says "ship". Diagnoses the work's size
  (small, medium, big) and risk (normal, strict), then routes to that size's flow; the debt plan, review and verdict
  come from the negative-technical-debt skill.
---

# work-on-code

**The rule: every change leaves less technical debt than before, features included.** Negative net lines is the target;
deleting code is the best outcome. Deterministic checks (the repo's check script, tests, lints) are the hard gate; the
`negative-technical-debt` skill (`~/.agents/skills/negative-technical-debt/SKILL.md`) gives the debt plan, the
independent review and the verdict.

## 1. Diagnose size and risk

**Size: how much work is it?**

| Size | When | Flow |
|---|---|---|
| **small** | not production code: POCs, throwaway spikes, prototypes, internal docs and comments, data commits, design-only changes, and paths the repo's own rules call non-production | `sizes/small.md` |
| **medium** | production code that fits one PR (a one-line fix included) | `sizes/medium.md` |
| **big** | work that outgrows one PR | `sizes/big.md` |

Never small: public or client-facing pages, rendered UI or copy, `AGENTS.md` and skill files.

**Risk: how dangerous is the area?**

| Risk | When | Changes |
|---|---|---|
| **normal** | ordinary features, fixes, UI, refactors, tooling | 1-line debt plan; plan review only for non-trivial features and multi-PR plans; fast tests on core logic |
| **strict** | money and payments, auth and trust boundaries, external sends, migrations and deletes, or the repo's `.work-on-code.json` `{"strict": ["glob/..."]}` paths (its `"design"` globs skip review) | full debt plan and plan review, always; full regression coverage on every strict path; the strongest reviewer |

Strict risk is never small. Say both in one line before starting (`Size: medium · Risk: strict (migrations)`), then
read the size's file next to this one and follow it.

## Plans

Follow [the plan convention](plan.md) for medium and big work and whenever small work has a plan.
Read it before planning. Keep the same plan when size changes. Mirror it with native tasks per that guide.

## Single-thread-first (every size)

- Build sequential PRs and fixes in this warm thread on the user's model. For delegated builds use the builder
  decision and recovery brief in `sizes/big.md`. Independent reviews always start fresh.
- **Scoped turns:** finish one clean milestone and hand back instead of chaining 30+ min mega-runs, unless the user
  asked for an end-to-end or AFK run (`ship` is one).
- **Delegate only for these jobs**, using live subagents in your host app (visible in its UI, never opaque CLI scripts):
  1. bounded read-only sourcing (below);
  2. true parallel independent fan-out (N unrelated files, modules, or repos);
  3. a fresh independent review (see `negative-technical-debt`),
  4. final goal verification when configured below.
- **No swarms:** never a workflow, a second reviewer on the same plan or PR, or more than 4 concurrent builders unless
  the user asks.

## Sourcing

Before planning or log triage, search locally and check existing evidence. Only delegate when unfamiliar,
noisy material would crowd out the work. Request one bounded read-only inventory of file:line references,
callers, tests, invariants and gaps. Keep decisions here. Verify key references and reuse the inventory across
PRs, refreshing only changed or missing evidence. Measure sourcing separately per the debt skill's `measurement.md`.

## Picking models

For delegated work, respect the user's picks.
- If installed, use `model-router` for roles, eligibility, retries, escalation and attempt limits. For routine
  sourcing restrict eligible targets to inexpensive options before ranking. Stay local if none qualify.
  Carry evidence forward, retry only missing work and disclose any change of target. Never silently substitute.
- Otherwise, best effort: list what this machine can run (the host's own subagents and model list, T3's
  `orchestrator_capabilities`, provider CLIs on `PATH`) and any quota or usage each exposes. Reviewers get the highest
  tier of a **different provider** than the author when one is available, else the highest tier of the same. Builders get
  a strong model with quota to spare, or the host's default. Use only known cheap targets for sourcing.

## Goal verification

When `intent-verifier` is installed or required, the coordinator keeps private references to the original requests,
corrections and approved scope throughout planning and delivery. Follow the skill before the final landing so
the session stays active. Run it once per goal as soon as all changes reach their default branches, including
direct pushes and externally merged work. Only PASS allows completion. Missing required verification blocks closeout.
Builders and PR reviewers return to the coordinator without launching it. Without this integration the usual flow applies.

## Ship

When the user says "ship" (anywhere in the message), take the current work all the way to merged, unprompted:
1. **Diagnose** size and risk from the branch diff and the conversation; say it in one line.
2. **Preflight:** never on the default branch (branch first). Commit any uncommitted work, run the repo's check, fix
   what this branch broke.
3. **Run the size's flow to the end** without asking: small commits and pushes as the repo allows; medium opens the
   PR (description from the actual diff), runs the review (which posts the verdict), fixes, logs and merges through
   the repo's merge door; big asks its two questions first (batching, then models; `sizes/big.md`), then runs unattended.
4. **Bring the root checkout along** when it sits on the default branch: `git -C <root> fetch && git -C <root> merge
   --ff-only origin/<default>`; report if it can't fast-forward, never force.
5. Apply **Goal verification** above before claiming completion.
6. **Report:** size and risk, the verdict, net lines, the PR link and merge status, the tracked debt items.

Stop on an unresolved verification blocker, when something is genuinely broken or the verdict says `debt added` with untracked debt.
