#!/usr/bin/env bun
// Cross-app telemetry logger for golden-rule and orchestrate-code.
// Writes one owner-only (0600) JSONL line to ~/.agents/work-on-code-runs.jsonl with auto-detected host app.
// Usage: bun log.ts --event pr --pr <url> --verdict "debt reduced|debt added" [--track default|strict] [--model <m>] [--net "+a/-d"] [--issues "#1,#2"] [--seconds N]
import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function detectApp(env: Record<string, string | undefined> = process.env): string {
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
  const entry: Record<string, unknown> = { event: "pr" };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    const val = args[i + 1];
    if (!key || val === undefined) continue;
    if (key === "seconds") entry[key] = Number(val);
    else if (key === "issues") entry[key] = val.split(",").map((s) => s.trim()).filter(Boolean);
    else entry[key] = val;
  }
  logRun(entry);
}
