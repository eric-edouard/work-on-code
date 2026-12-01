# work-on-code

One agent skill for working on code under one rule: **every change leaves less technical debt than before.** Two tracks:
**Default** (1-line plan, single cross-provider advisory review, no confirm loop, merge on passing deterministic checks)
and **Strict** (money/payments, auth/trust boundaries, external sends, migrations/deletes, or `.work-on-code.json`
`strict`/`reviewer` policy: full plan + plan review + hard-blocking verdict + bounded confirm). Includes durable T3 Code
workflows (`t3-workflow.ts`) with live-usage 3-proposition provider selection and standard `Agent-Model` git trailers.

```bash
npx skills add eric-edouard/work-on-code -g
```

Works with Claude Code, Codex and the other agents the [skills CLI](https://skills.sh) supports.

`skills/work-on-code/SKILL.md` is the playbook; the files beside it are read only by the agent that needs them
(reviewer prompts, the architecture questions, the gate). To run some ranks on another CLI (say reviews on Codex
from Claude Code), or the builds on a cheaper model through `pi` when you ask for it, list your picks in
`~/.agents/work-on-code.json`, as `SKILL.md` describes. The optional gate
hook and the base branch’s reviewer policy (`.work-on-code.json`) are described in
[`gate.md`](skills/work-on-code/gate.md). Tests: `bun test`.
