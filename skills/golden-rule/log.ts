#!/usr/bin/env bun
// Cross-app telemetry logger for golden-rule and orchestrate-code.
// Writes one owner-only (0600) JSONL line to ~/.agents/work-on-code-runs.jsonl with auto-detected host app.
import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const USAGE = 'usage: bun log.ts --pr <url> --verdict "debt reduced|debt added" [--event pr|workflow] [--track default|strict] [--model <m>] [--net "+a/-d"] [--issues "#1,#2"] [--seconds N]';

export function detectApp(env: Record<string, string | undefined> = process.env): string {
  if (env.GOLDEN_RULE_APP) return env.GOLDEN_RULE_APP;
  if (env.WOC_APP) return env.WOC_APP;
  if (env.T3_WORKFLOW_RUN_ID || env.T3_THREAD_ID || env.T3CODE_HOME) return "t3";
  if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID || env.AGY_SESSION_ID) return "antigravity";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_PROJECT_DIR) return "claude-code";
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_CI) return "codex";
  if (env.OPENCODE || env.OPENCODE_SESSION_ID) return "opencode";
  if (env.PI_CODING_AGENT_DIR || env.PI_SESSION) return "pi";
  return "shell";
}

export function logRun(entry: Record<string, unknown>, home = homedir()) {
  const dir = join(home, ".agents");
  const file = join(dir, "work-on-code-runs.jsonl");
  mkdirSync(dir, { recursive: true });
  appendFileSync(file, "", { mode: 0o600 });
  chmodSync(file, 0o600);
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), app: detectApp(), ...entry })}\n`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    process.exit(args.length === 0 ? 1 : 0);
  }
  const entry: Record<string, unknown> = { event: "pr" };
  for (let i = 0; i < args.length; i += 2) {
    const raw = args[i] ?? "";
    const val = args[i + 1];
    if (!raw.startsWith("--") || raw.length <= 2 || val === undefined || val.startsWith("--")) {
      console.error(`invalid flag: ${raw}\n${USAGE}`);
      process.exit(1);
    }
    const key = raw.slice(2);
    if (key === "seconds") {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) {
        console.error(`invalid --seconds: ${val}\n${USAGE}`);
        process.exit(1);
      }
      entry[key] = n;
    } else if (key === "issues") {
      entry[key] = val.split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      entry[key] = val;
    }
  }
  if (!entry.pr && !entry.verdict) {
    console.error(`missing --pr or --verdict\n${USAGE}`);
    process.exit(1);
  }
  logRun(entry);
}
