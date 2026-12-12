# One plan per effort

Create `plan/` at the repository root. Use `plan/YYYY-MM-DD-short-name.md` with the local creation date
and a descriptive kebab-case name. Keep the path stable. Resume only the identified effort. Create exclusively,
checking other branches for collisions. Append a distinguishing word or number if taken.
Move a confirmed active legacy `PLAN.md` here with its decisions intact. Leave unrelated files alone.

## Record

Start with `# Title [DRAFTING]`. Change only the suffix as work moves through READY, IMPLEMENTING,
AMENDING (revisiting decisions), REVIEWING, BLOCKED or PAUSED. Finish with DONE, CANCELLED (give the reason)
or SUPERSEDED (link its replacement). Keep the title as the only status field.

Use separate lines for Created:, Updated:, Branch: (exact owning branch), Thread:, Worktree: and PRs:.
Omit unavailable or sensitive values. Use identifiers safe for the repository audience. Never publish credentials,
private conversations or machine paths. Keep small plans brief.

- Objective: goal and acceptance checks.
- Current state: progress, blockers and next action.
- Decisions: one stable ID per choice. Record date, origin (owner, owner-approved or agent), choice and why.
- Open questions: unresolved proposals and assumptions awaiting confirmation.
- Milestones: checkboxes referencing decision IDs. Tick as work lands.
- Outcome: delivered scope, checks, limits and follow-ups.
- End production plans with the debt skill's `## Debt plan`.

## Native tasks

Use the provider’s task tools when available, including outside plan mode. The dated plan owns scope and
completion. For each top-level box under `## Milestones`, start with a stable, unique short label before
` · ` (e.g. `- [ ] M1 Import · D01`). Keep details after that separator.

- Coordinator: mirror all labels in order. Only checked boxes are complete. Mark actual work in progress
  within provider limits. Workers track their own subtasks without replacing the coordinator list.
- On start, resume, handoff, scope changes, reopening and before reporting, compare the native list with
  the plan. Verify conflicting evidence, update the plan first, then repair the list with native tools.
  Report unresolved drift. If the host lacks task tools, continue from the plan alone.
- `python3 ~/.agents/skills/work-on-code/progress.py --plan PATH --tasks` prints the expected checklist.
  When a fresh snapshot is available, use `--check` instead with a JSON array on stdin (text or step,
  status pending/running/in_progress/completed). It checks order, labels and completion. Never invent
  a snapshot or send a separate model turn to check it.

## Update before acting

Capture consequential decisions immediately during planning and execution, including corrections, rejected
alternatives, constraints, scope changes and review findings that change direction. Keep proposals open until
settled. Amend the same entry with the current choice first and dated prior choices and reasons underneath.
Update affected tasks, current state and Updated: together. Reopen any affected completed work.

Example: **D01 · 2026-01-12 · Owner** Keep the cache local for offline use.
History: 2026-01-10 · Agent proposed a shared cache to reduce duplication. Rejected because it needs a network.

Commit and push the initial plan and each decision, task or status checkpoint to the working branch with
related code when ready. Follow repository gates and explicit read-only limits. Report any unpushed checkpoint.
Link the plan in each PR and copy its debt section. Keep one coordinator writing the shared plan across PRs
and repositories. Pass the exact absolute path privately in every handoff. Use a safe summary in public PRs
when the plan is private. Carry the latest version forward to the final PR without overwriting other updates.

DONE records the implementation outcome in the final reviewed change before merge. It cannot certify
post-merge verification. Track that separately in the coordinating thread. Record merge
state separately in the PR. Never claim an unconfirmed merge. Reopen on new findings and refresh the
review as required. Retain the file permanently, including cancelled and superseded plans, through the
normal review process. Never bypass a merge gate to publish a plan.

## Resume

Resume pending goal verification even for DONE plans. After compaction or handoff read the exact active plan before acting. Recover decisions, open asks and
the next task. Apply newer owner corrections first. If missing, recover the latest checkpoint from its
owning branch or coordinator. Never guess by date, reopen settled choices without cause or start a duplicate.
