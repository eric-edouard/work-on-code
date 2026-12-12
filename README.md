# work-on-code

Agent skills for building code under one rule: **every change leaves less technical debt than before.**

- **`work-on-code`**: the entry point. Diagnoses the work's **size** (small, medium, big) and **risk** (normal,
  strict), then routes to `sizes/<size>.md`. Saying "ship" runs the whole flow unattended (a big size asks two
  questions first: how aggressively to batch PRs, and which models to use).
- **`negative-technical-debt`**: the debt plan, one fresh independent reviewer (cross-provider when available), the
  `## Debt verdict` (`debt reduced` or `debt added`, plus tracked debt items), and telemetry (`log.ts`, `audit.py`,
  `review-rate.py`). Other workflows load it on its own.
- Deterministic checks (the repo's check script, tests, CI) are the hard gate; no confirm loops.

```bash
npx skills add eric-edouard/work-on-code -g
```

Daily report: `python3 -I skills/negative-technical-debt/review-rate.py` (add `--local` for offline use).

Tests: `bun test` and `python3 -I skills/negative-technical-debt/review-rate.test.py`. `golden-rule` and `big-code-work` are rename stubs, removed after 19 Dec 2026.
