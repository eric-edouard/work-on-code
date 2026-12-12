import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectApp } from "./log";

test("detectApp identifies host apps without false positives", () => {
  expect(detectApp({ GOLDEN_RULE_APP: "custom" })).toBe("custom");
  expect(detectApp({ WOC_APP: "legacy" })).toBe("legacy");
  expect(detectApp({ T3_WORKFLOW_RUN_ID: "run-1" })).toBe("t3");
  expect(detectApp({ T3CODE_THREAD_ID: "thread", CODEX_THREAD_ID: "codex-thread" })).toBe("t3");
  expect(detectApp({ T3_THREAD_ID: "old-variable" })).toBe("shell");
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

test("gate records the first failure and allows only stable metadata", () => {
  using home = fixture();
  const gate = ["--event", "gate", "--repo", "Example/Project", "--gate", "preflight.types", "--tree", "dirty", "--code"];
  expect(home.run([...gate, "0"]).exitCode).toBe(0);
  expect(existsSync(home.file)).toBe(false);
  for (const args of [
    [...gate, "-1"],
    [...gate, "1.5"],
    [...gate, "1", "--output", "private output"],
    [...gate, "1", "--pr", "https://github.com/example/project/pull/1"],
    [...gate, "1", "--event", "pr"],
    ["--event", "gate", "--repo", "/private/path", "--gate", "lint", "--tree", "dirty", "--code", "1"],
  ]) {
    const result = home.run(args);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).not.toContain("private");
  }
  expect(existsSync(home.file)).toBe(false);
  expect(home.run([...gate, "7"]).exitCode).toBe(0);
  expect(statSync(home.file).mode & 0o777).toBe(0o600);
  const [row] = home.rows();
  expect(row).toEqual({
    app: "t3", at: expect.any(String), event: "gate",
    repo: "example/project", gate: "preflight.types", code: 7, tree: "dirty",
  });
});

test("gate refuses a symlink without touching its target", () => {
  using home = fixture();
  mkdirSync(join(home.root, ".agents"));
  const target = join(home.root, "target");
  writeFileSync(target, "unchanged", { mode: 0o644 });
  symlinkSync(target, home.file);
  expect(home.run(["--event", "gate", "--repo", "example/project", "--gate", "types", "--tree", "a".repeat(40), "--code", "1"]).exitCode).toBe(1);
  expect(readFileSync(target, "utf8")).toBe("unchanged");
  expect(statSync(target).mode & 0o777).toBe(0o644);
});

test("stage boundaries in Codex/T3 capture only the current session's counter", () => {
  using home = fixture();
  const run = "abcdef12-1234-1234-1234-1234567890ab";
  const thread = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const pr = "https://github.com/example/project/pull/1";
  const dir = join(home.root, ".codex", "sessions", "2026", "01", "02");
  mkdirSync(dir, { recursive: true });
  const transcript = join(dir, `rollout-2026-01-02T00-00-00-${thread}.jsonl`);
  const usage = (total: number) => JSON.stringify({ type: "event_msg", payload: {
    type: "token_count", info: { total_token_usage: { total_tokens: total } },
  } }) + "\n";
  writeFileSync(transcript, usage(0) + '{"private":"do not copy"}\n');
  writeFileSync(join(dir, "rollout-2026-01-02T00-00-00-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jsonl"), usage(99999));
  const start = home.run(["--event", "stage", "--stage", "build", "--run", run, "--repo", "Example/Project", "--model", "codex/model"], thread);
  expect(start.exitCode).toBe(0);
  appendFileSync(transcript, usage(47) + '{"partial":');
  expect(home.run(["--event", "stage", "--end", start.stdout.toString().trim()], thread).exitCode).toBe(0);
  expect(home.run(["--event", "link", "--run", run, "--pr", pr, "--size", "medium", "--risk", "normal"]).exitCode).toBe(0);
  const missing = home.run(["--event", "stage", "--stage", "review", "--pr", pr]);
  expect(missing.exitCode).toBe(0);
  expect(home.run(["--event", "stage", "--end", missing.stdout.toString().trim()]).exitCode).toBe(0);
  const plan = home.run(["--event", "stage", "--stage", "plan-review", "--run", run, "--shared", "yes", "--rubric", "v2"], thread);
  expect(plan.exitCode).toBe(0);
  const end = ["--event", "stage", "--end", plan.stdout.toString().trim(), "--result"];
  for (const args of [["private"], ["passes", "--questions", "-1"], ["reshape"], ["private", "--questions", "1"]]) {
    expect(home.run([...end, ...args], thread).exitCode).toBe(1);
  }
  expect(home.run([...end, "reshape", "--questions", "1"], thread).exitCode).toBe(0);
  const [startRow, endRow, link, missingStart, missingEnd, review, result] = home.rows();
  expect(review).toMatchObject({ stage: "plan-review", shared: "yes", rubric: "v2" });
  expect(result).toMatchObject({ end: review.span, result: "reshape", questions: "1" });
  expect(review.counter).toBeUndefined();
  expect(result.counter).toBeUndefined();
  expect(startRow).toMatchObject({ app: "t3", stage: "build", model: "codex/model", run, repo: "example/project", counter: { tokens: 0 } });
  expect(endRow).toMatchObject({ end: startRow.span, counter: { source: startRow.counter.source, tokens: 47 } });
  expect(link).toMatchObject({ event: "link", run, pr });
  expect(missingStart.counter).toBeUndefined();
  expect(missingEnd.counter).toBeUndefined();
  expect(readFileSync(home.file, "utf8")).not.toMatch(/private|do not copy|aaaaaaaa-aaaa|99999/);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ntd-fixture-"));
  const file = join(root, ".agents", "work-on-code-runs.jsonl");
  return {
    root,
    file,
    run: (args: string[], thread?: string) => Bun.spawnSync(["bun", join(import.meta.dir, "log.ts"), ...args], {
      env: { ...process.env, HOME: root, CODEX_HOME: "", CODEX_THREAD_ID: thread,
        GOLDEN_RULE_APP: "private override", WOC_APP: "", T3CODE_THREAD_ID: "fixture" },
    }),
    rows: () => readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line)),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("stage options are bounded and shared work cannot target a PR", () => {
  using home = fixture();
  const stage = ["--event", "stage", "--run", crypto.randomUUID(), "--stage"];
  for (const args of [
    ["build", "--builder", "reuse", "--reason", "raw text"],
    ["fix", "--builder", "compact", "--reason", "capacity"],
    ["plan", "--context", "101"], ["plan", "--attempt", "0"], ["review", "--escalated", "maybe"],
    ["sourcing", "--prompt", "raw text"], ["build", "--shared", "yes"],
  ]) expect(home.run([...stage, ...args]).exitCode).toBe(1);
  expect(home.run(["--event", "stage", "--pr", "https://github.com/example/project/pull/1",
    "--stage", "plan", "--shared", "yes"]).exitCode).toBe(1);
  expect(existsSync(home.file)).toBe(false);
  expect(home.run([...stage, "sourcing", "--shared", "yes"]).exitCode).toBe(0);
  expect(home.run([...stage, "fix", "--builder", "compact", "--reason", "capacity",
    "--compaction", "confirmed", "--context", "90", "--attempt", "2", "--escalated", "yes"]).exitCode).toBe(0);
  expect(home.rows()[1]).toMatchObject({ builder: "compact", reason: "capacity", compaction: "confirmed",
    context: "90", attempt: "2", escalated: "yes" });
});

test("only the newest provider sample contributes validated splits", () => {
  using home = fixture();
  const thread = crypto.randomUUID();
  const dir = join(home.root, ".codex", "sessions", "2026", "01", "02");
  mkdirSync(dir, { recursive: true });
  const sample = (total: number, cached: number) => {
    appendFileSync(join(dir, `rollout-test-${thread}.jsonl`), JSON.stringify({ type: "event_msg", payload: {
      type: "token_count", info: { total_token_usage: { total_tokens: total, input_tokens: 8,
        cached_input_tokens: cached, output_tokens: 2, reasoning_output_tokens: 1, extra: "private" } },
    } }) + "\n");
    expect(home.run(["--event", "stage", "--end", crypto.randomUUID()], thread).exitCode).toBe(0);
    return home.rows().at(-1).counter;
  };
  expect(sample(10, 5)).toMatchObject({ tokens: 10, sample: 0, split: { cached: 5, uncached: 3, output: 2 } });
  expect(sample(10, 9).split).toBeUndefined();
  expect(sample(11, 5).split).toBeUndefined();
  expect(sample(-1, 5)).toBeUndefined();
  expect(readFileSync(home.file, "utf8")).not.toContain("private");
});
