# work-on-code

Agent skills for building code under one rule: **every change leaves less technical debt than before.**

- **`work-on-code`**: the entry point. Diagnoses the work's **size** (small, medium, big) and **risk** (normal,
  strict), then routes to `sizes/<size>.md`. Saying "ship" runs the whole flow unattended (a big size asks two
  questions first: how aggressively to batch PRs, and which models to use).
- **`negative-technical-debt`**: the debt plan, one fresh independent reviewer (cross-provider when available), the
  `## Debt verdict` (`debt reduced` or `debt added`, plus tracked debt items), and telemetry (`log.ts`, `audit.py`,
  `review-rate.py`). Other workflows load it on its own.
- Optional [goal verification](skills/work-on-code/SKILL.md#goal-verification) uses a separately installed `intent-verifier` to check the delivered outcome across PRs.
- [Permanent plans](skills/work-on-code/plan.md) keep decisions, milestones and outcomes together in version control.
- [Big projects](skills/work-on-code/sizes/big.md#chat-checkpoints) get compact chat checkpoints. The optional Markdown formatter uses Python 3.8+ and no provider APIs.
- Deterministic checks (the repo's check script, tests, CI) are the hard gate; no confirm loops.

```bash
npx skills add eric-edouard/work-on-code -g
```

Daily report: `python3 -I skills/negative-technical-debt/review-rate.py` (add `--local` for offline use).

Tests: `bun test`, `python3 -B skills/work-on-code/progress.test.py` and `python3 -I skills/negative-technical-debt/review-rate.test.py`. `golden-rule` and `big-code-work` are rename stubs, removed after 19 Dec 2026.

## Review sources

The v2 prompts adapt these public sources. Reviewers use the local rules without fetching upstream prompts.

- Planning draws on [Codex plan mode](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/collaboration-mode-templates/templates/plan.md)
  for decisions and [Anthropic’s evaluator](https://www.anthropic.com/research/harness-design-long-running-apps) for testable acceptance criteria.
- Code review draws on [Codex’s rubric](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/prompts/templates/review/rubric.md)
  for actionable regressions, [Anthropic’s validation step](https://github.com/anthropics/claude-plugins-official/blob/c976f697a0dd0ea98e9836908c6954f490674239/plugins/code-review/commands/code-review.md)
  and [PR toolkit](https://github.com/anthropics/claude-plugins-official/tree/c976f697a0dd0ea98e9836908c6954f490674239/plugins/pr-review-toolkit) for failure paths and tests.
