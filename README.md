# golden-rule

One lean, single-thread-first agent skill for production code under one rule: **every change leaves less technical debt
than before.** Bypassed automatically by AI judgment for POCs, throwaway spikes, or prototypes (no `.poc` marker needed).

Two tracks: **Default** (one warm thread, 1-line plan, single fresh advisory review, no confirm loop) and **Strict**
(money/payments, auth/trust boundaries, external sends, migrations/deletes, or repo `.work-on-code.json` policy: full
plan + plan review + hard-blocking verdict + bounded confirm). Includes unified cross-app telemetry
(`~/.agents/work-on-code-runs.jsonl` + `audit.py`) and standard `Agent-Model` git trailers.

```bash
npx skills add eric-edouard/work-on-code -g
```

Works with Claude Code, Codex, Antigravity, OpenCode, Pi, and other agents the [skills CLI](https://skills.sh) supports.

`skills/golden-rule/SKILL.md` is the playbook; the files beside it are read only by the agent that needs them (reviewer
prompts, the architecture questions, the gate). The optional gate hook and repo-level reviewer policy
(`.work-on-code.json`) are described in [`gate.md`](skills/golden-rule/gate.md). Tests: `bun test`.
