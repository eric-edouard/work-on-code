#!/usr/bin/env bun
// Cross-app telemetry logger for negative-technical-debt.
// Writes one owner-only (0600) JSONL line to ~/.agents/work-on-code-runs.jsonl with auto-detected host app.
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexCounter } from "./codex-usage";

const USAGE = 'usage: bun log.ts --pr <url> --verdict "debt reduced|debt added" [--event pr|workflow] [--size small|medium|big] [--risk normal|strict] [--model <m>] [--net "+a/-d"] [--issues "#1,#2"] [--seconds N]' +
  "\n       bun log.ts --event gate --repo OWNER/NAME --gate LABEL --code N --tree TREE" +
  "\n       bun log.ts --event stage --stage sourcing|plan|plan-review|build|review|fix|wait (--run UUID [--repo OWNER/NAME] | --pr URL) [--model MODEL] [options in measurement.md]" +
  "\n       bun log.ts --event stage --end UUID [--result passes|reshape --questions N]" +
  "\n       bun log.ts --event link --run UUID --pr URL --size small|medium|big --risk normal|strict";

export function detectApp(env: Record<string, string | undefined> = process.env): string {
  if (env.GOLDEN_RULE_APP) return env.GOLDEN_RULE_APP;
  if (env.WOC_APP) return env.WOC_APP;
  if (env.T3_WORKFLOW_RUN_ID || env.T3CODE_THREAD_ID) return "t3";
  if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID || env.AGY_SESSION_ID) return "antigravity";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_PROJECT_DIR) return "claude-code";
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_CI) return "codex";
  if (env.OPENCODE || env.OPENCODE_SESSION_ID) return "opencode";
  if (env.PI_CODING_AGENT_DIR || env.PI_SESSION) return "pi";
  return "shell";
}

const REPO = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/i;
const PR = /^https:\/\/github\.com\/([a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*)\/pull\/([1-9][0-9]*)\/?$/i;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const APP = /^(antigravity|claude-code|codex|t3|opencode|pi|shell)$/;

export function logRun(entry: Record<string, unknown>, home = homedir()) {
  const dir = join(home, ".agents");
  mkdirSync(dir, { recursive: true });
  const flags = constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_CREAT;
  const fd = openSync(join(dir, "work-on-code-runs.jsonl"), flags, 0o600);
  try {
    const file = fstatSync(fd);
    const uid = process.getuid?.();
    if (!file.isFile() || file.nlink !== 1 || (uid !== undefined && file.uid !== uid)) throw new Error("unsafe run log");
    if ((file.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    const detected = detectApp();
    const app = entry.event === "pr" || entry.event === "workflow" || APP.test(detected)
      ? detected : detectApp({ ...process.env, GOLDEN_RULE_APP: undefined, WOC_APP: undefined });
    appendFileSync(fd, `${JSON.stringify({ at: new Date().toISOString(), app, ...entry })}\n`);
  } finally {
    closeSync(fd);
  }
}

function fields(entry: Record<string, unknown>, ...allowed: string[]) {
  return Object.keys(entry).every(key => key === "event" || allowed.includes(key));
}

function valid(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

const stageOptions = {
  shared: /^yes$/,
  rubric: /^v2$/,
  builder: /^(reuse|compact|fresh)$/,
  reason: /^(initial|relevant|capacity|failure|scope|stale|unavailable|rediscovery)$/,
  compaction: /^(confirmed|failed|unsupported|unconfirmed)$/,
  context: /^(100|[1-9]?[0-9])$/,
  attempt: /^[1-9][0-9]{0,5}$/,
  escalated: /^(yes|no)$/,
};

function writeEvent(entry: Record<string, unknown>) {
  const { event, repo, gate, code, tree, pr, run, stage, end, model, size, risk } = entry;
  if (event === "gate") {
    if (!fields(entry, "repo", "gate", "code", "tree") || !valid(repo, REPO) ||
        !valid(gate, /^[a-z0-9][a-z0-9_.-]{0,79}$/i) || !valid(code, /^\d+$/) ||
        !Number.isSafeInteger(Number(code)) || !valid(tree, /^(dirty|[a-f0-9]{40}|[a-f0-9]{64})$/)) {
      throw new Error("invalid gate fields");
    }
    if (Number(code)) logRun({ event, repo: repo.toLowerCase(), gate, code: Number(code), tree });
  } else if (event === "link") {
    if (!fields(entry, "run", "pr", "size", "risk") || !valid(run, UUID) || !valid(pr, PR) ||
        !valid(size, /^(small|medium|big)$/) || !valid(risk, /^(normal|strict)$/)) throw new Error("invalid link fields");
    logRun(entry);
  } else if (event === "stage" && end !== undefined) {
    const planResult = entry.result !== undefined || entry.questions !== undefined;
    if (!fields(entry, "end", "result", "questions") || !valid(end, UUID) ||
        (planResult && (!valid(entry.result, /^(passes|reshape)$/) || !valid(entry.questions, /^(0|[1-9][0-9]{0,2})$/)))) {
      throw new Error("invalid stage end");
    }
    logRun({ ...entry, counter: planResult ? undefined : codexCounter() });
  } else if (event === "stage") {
    const target = run === undefined ? repo === undefined && valid(pr, PR) :
      pr === undefined && valid(run, UUID) && (repo === undefined || valid(repo, REPO));
    if (!fields(entry, "pr", "repo", "run", "stage", "model", ...Object.keys(stageOptions)) || !target ||
        !valid(stage, /^(sourcing|plan|plan-review|build|review|fix|wait)$/) ||
        Object.entries(stageOptions).some(([key, pattern]) => entry[key] !== undefined && !valid(entry[key], pattern)) ||
        (stage === "plan-review" && (!run || !entry.rubric)) ||
        (entry.rubric && !["plan-review", "review"].includes(stage)) ||
        (entry.shared && (!run || !["sourcing", "plan", "plan-review"].includes(stage))) ||
        ((entry.builder || entry.reason) && (!entry.builder || !entry.reason || !["build", "fix"].includes(stage))) ||
        (entry.builder === "compact" && entry.compaction !== "confirmed") ||
        (model !== undefined && !valid(model, /^[a-z0-9][a-z0-9_.:-]*(\/[a-z0-9][a-z0-9_.:-]*)?$/i))) {
      throw new Error("invalid stage start");
    }
    const span = randomUUID();
    logRun({ ...entry, repo: typeof repo === "string" ? repo.toLowerCase() : undefined,
      span, counter: stage === "wait" || stage === "plan-review" ? undefined : codexCounter() });
    console.log(span);
  } else {
    if (!pr || !entry.verdict) throw new Error("missing --pr or --verdict");
    logRun(entry);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    process.exit(args.length === 0 ? 1 : 0);
  }
  const entry: Record<string, unknown> = { event: "pr" };
  const flags = new Set<string>();
  let duplicate = false;
  let boundedEvent = false;
  for (let i = 0; i < args.length; i += 2) {
    const raw = args[i] ?? "";
    const val = args[i + 1];
    if (!raw.startsWith("--") || raw.length <= 2 || val === undefined || val.startsWith("--")) {
      console.error(`invalid flag\n${USAGE}`);
      process.exit(1);
    }
    const key = raw.slice(2);
    if (flags.has(key)) duplicate = true;
    if (key === "event" && ["gate", "stage", "link"].includes(val)) boundedEvent = true;
    flags.add(key);
    if (key === "seconds") {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) {
        console.error(`invalid --seconds\n${USAGE}`);
        process.exit(1);
      }
      entry[key] = n;
    } else if (key === "issues") {
      entry[key] = val.split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      entry[key] = val;
    }
  }
  try {
    if (boundedEvent && duplicate) throw new Error("duplicate flag");
    writeEvent(entry);
  } catch (error) {
    console.error(`${error instanceof Error && !("code" in error) ? error.message : "run log unavailable"}\n${USAGE}`);
    process.exitCode = 1;
  }
}
