# golden-rule

One lean, single-thread-first agent skill for production code under one rule: **every change leaves less technical debt
than before.** Bypassed by AI judgment for POCs, throwaway spikes, or prototypes (no `.poc` file needed).

- **Single-thread-first:** one warm thread owns read → plan → build → fix.
- **Native independent review:** one fresh native subagent (zero implementation context) checks the diff against
  `architecture.md` and `verdict-review.md`, outputting **`Verdict: debt reduced`** or **`Verdict: debt added`** +
  concrete bugs to fix now and remaining debt filed as debt items (board.madworks.ai for board projects, else GitHub
  `debt` issues). After posting its verdict, the reviewer fixes small mechanical items itself (`review-fix.md`).
- **Zero gating hooks, zero review scripts, zero confirm loops:** deterministic checks (`bun run check`, `bun test`,
  CI) are the hard gate.
- **Cross-app telemetry:** `log.ts` appends owner-only JSONL to `~/.agents/work-on-code-runs.jsonl` with auto-detected
  host app; `audit.py` summarizes bottlenecks and debt verdicts.

```bash
npx skills add eric-edouard/work-on-code -g
```

Tests: `bun test`.
