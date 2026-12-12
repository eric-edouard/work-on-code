import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectApp } from "./log";

test("detectApp identifies host apps without false positives", () => {
  expect(detectApp({ GOLDEN_RULE_APP: "custom" })).toBe("custom");
  expect(detectApp({ WOC_APP: "legacy" })).toBe("legacy");
  expect(detectApp({ T3_WORKFLOW_RUN_ID: "run-1" })).toBe("t3");
  expect(detectApp({ ANTIGRAVITY_AGENT: "1", T3CODE_HOME: "/tmp/t3", CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1" })).toBe("antigravity");
  expect(detectApp({ CLAUDECODE: "1" })).toBe("claude-code");
  expect(detectApp({ CODEX_THREAD_ID: "th-1" })).toBe("codex");
  expect(detectApp({ OPENCODE: "1" })).toBe("opencode");
  expect(detectApp({ PI_SESSION: "1" })).toBe("pi");
  expect(detectApp({})).toBe("shell");
});

test("log.ts appends owner-only 0600 JSONL record with detected app and parsed fields", () => {
  const home = mkdtempSync(join(tmpdir(), "ntd-log-"));
  const proc = Bun.spawnSync(
    ["bun", join(import.meta.dir, "log.ts"), "--event", "pr", "--pr", "https://github.com/o/r/pull/1",
     "--size", "medium", "--risk", "normal", "--verdict", "debt reduced", "--model", "antigravity/gemini-4-neon",
     "--net", "+10/-40", "--issues", "#12, #13", "--seconds", "45"],
    { env: { ...process.env, HOME: home, GOLDEN_RULE_APP: "antigravity" } },
  );
  expect(proc.exitCode).toBe(0);
  const logFile = join(home, ".agents", "work-on-code-runs.jsonl");
  expect(statSync(logFile).mode & 0o777).toBe(0o600);
  const row = JSON.parse(readFileSync(logFile, "utf8").trim());
  expect(row).toMatchObject({
    app: "antigravity",
    event: "pr",
    pr: "https://github.com/o/r/pull/1",
    size: "medium",
    risk: "normal",
    verdict: "debt reduced",
    model: "antigravity/gemini-4-neon",
    net: "+10/-40",
    issues: ["#12", "#13"],
    seconds: 45,
  });
});

test("log.ts refuses --help, empty args, shifted flags, and invalid --seconds without writing", () => {
  const home = mkdtempSync(join(tmpdir(), "ntd-log-err-"));
  const run = (args: string[]) => Bun.spawnSync(["bun", join(import.meta.dir, "log.ts"), ...args], { env: { ...process.env, HOME: home } });
  expect(run(["--help"]).exitCode).toBe(0);
  expect(run([]).exitCode).not.toBe(0);
  expect(run(["--flag-without-val", "--pr", "https://github.com/o/r/pull/1"]).exitCode).not.toBe(0);
  expect(run(["--pr", "https://github.com/o/r/pull/1", "--seconds", "notanumber"]).exitCode).not.toBe(0);
  expect(run(["--pr", "https://github.com/o/r/pull/1"]).exitCode).not.toBe(0);
  expect(existsSync(join(home, ".agents", "work-on-code-runs.jsonl"))).toBe(false);
});
