// Durable 2-track T3 Code workflows for work-on-code (Default advisory vs Strict blast-radius).
// Install at ~/.t3/workflows/work-on-code.ts (Settings -> Labs -> Workflows).
// Zero hardcoded models: discovers live enabled providers, current models, rates and 24h/7d usage from ~/.t3/userdata.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { workflow, step, agent, ask, title, tags, subject, stop, store } = T3;

const T3_USERDATA = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata");
const SKILL_DIR = join(homedir(), ".agents", "skills", "work-on-code");
const PICKS_FILE = join(homedir(), ".agents", "work-on-code.json");
const RUNS_LOG = join(homedir(), ".agents", "work-on-code-runs.jsonl");
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

type Rank = "frontier" | "senior" | "junior" | "intern";

const ModelChoiceSchema = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  rank: Schema.Literals(["frontier", "senior", "junior", "intern"]),
});

const ProviderSchema = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.String,
  ranks: Schema.Struct({
    frontier: Schema.String,
    senior: Schema.String,
    junior: Schema.String,
    intern: Schema.String,
  }),
  tokens24h: Schema.Number,
  tokens7d: Schema.Number,
});

const PickOptionSchema = Schema.Struct({
  label: Schema.String,
  skipPlan: Schema.Boolean,
  planner: ModelChoiceSchema,
  builder: ModelChoiceSchema,
  reviewerInstanceId: Schema.String,
  why: Schema.String,
});

const DiscoverySchema = Schema.Struct({
  providers: Schema.Array(ProviderSchema),
  options: Schema.Array(PickOptionSchema),
  usageSummary: Schema.Record(Schema.String, Schema.String),
  headline: Schema.String,
});

const ReviewResultSchema = Schema.Struct({
  passed: Schema.Boolean,
  advisory: Schema.Boolean,
  reshaped: Schema.Boolean,
  verdict: Schema.String,
  compound: Schema.String,
  reviewer: Schema.String,
  headSha: Schema.String,
  report: Schema.String,
});

const LastPicksSchema = Schema.Struct({
  skipPlan: Schema.Boolean,
  plannerInstanceId: Schema.String,
  builderInstanceId: Schema.String,
  reviewerInstanceId: Schema.String,
});

const lastPicksEntry = store.entry("work-on-code/last-picks-v2", LastPicksSchema);

type ProviderInfo = typeof ProviderSchema.Type;
type ModelChoice = typeof ModelChoiceSchema.Type;
type PickOption = typeof PickOptionSchema.Type;

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function maxEffort(a: string, b: string): string {
  return EFFORT_ORDER.indexOf(b) > EFFORT_ORDER.indexOf(a) ? b : a;
}

function readUsageByBucket(): Map<string, { t24: number; t7d: number }> {
  const buckets = new Map<string, { t24: number; t7d: number }>();
  const cache = readJsonSafe(join(T3_USERDATA, "usage-scan-cache-v17.json"));
  const files = cache?.files as Record<string, { m?: number; p?: string; r?: unknown[][] }> | undefined;
  if (!files) return buckets;

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const weekMs = 7 * dayMs;
  const add = (key: string, tok: number, within24h: boolean) => {
    const cur = buckets.get(key) ?? { t24: 0, t7d: 0 };
    cur.t7d += tok;
    if (within24h) cur.t24 += tok;
    buckets.set(key, cur);
  };

  for (const [filePath, entry] of Object.entries(files)) {
    if (!entry || typeof entry.m !== "number" || now - entry.m > weekMs || !Array.isArray(entry.r)) continue;
    const bucket = filePath.includes(".claude_overflow")
      ? "claude-overflow"
      : entry.p === "claude"
        ? "claudeAgent"
        : (entry.p ?? "other");
    for (const row of entry.r) {
      if (!Array.isArray(row)) continue;
      const ts = typeof row[0] === "number" ? row[0] : 0;
      if (now - ts > weekMs) continue;
      let tok = 0;
      for (const col of [4, 5, 6, 7]) {
        const v = row[col];
        if (typeof v === "number" && v > 0) tok += v;
      }
      if (tok > 0) add(bucket, tok, now - ts <= dayMs);
    }
  }
  return buckets;
}

function readCodexLiveSlugs(): string[] {
  try {
    const out = execFileSync("codex", ["debug", "models"], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = JSON.parse(out) as { models?: Array<{ slug?: string; visibility?: string; description?: string }> };
    const visible = (parsed.models ?? []).filter((m) => {
      if (!m.slug || m.visibility !== "list") return false;
      const d = (m.description ?? "").toLowerCase();
      return !/legacy|previous generation|visual understanding|computer use/.test(d);
    });
    const score = (desc: string): number => {
      const d = desc.toLowerCase();
      if (/most capable|complex coding/.test(d)) return 3;
      if (/go-to|everyday work/.test(d)) return 2;
      if (/affordable|easier|simpler/.test(d)) return 1;
      return 1.5;
    };
    return [...visible].sort((a, b) => score(b.description ?? "") - score(a.description ?? "")).map((m) => m.slug!);
  } catch {
    return [];
  }
}

function rankModels(slugs: string[], ratesDoc: Record<string, Record<string, unknown>>, trustOrder = false): Record<Rank, string> {
  const nonOrchestrator = slugs.filter((s) => !/haiku|orchestrator/i.test(s));
  const filtered = nonOrchestrator.filter((s) => !/-(xhigh|max|high|medium|low|minimal|none|ultra)$/i.test(s));
  const pool = filtered.length > 0 ? filtered : nonOrchestrator.length > 0 ? nonOrchestrator : slugs;
  if (pool.length === 0) return { frontier: "", senior: "", junior: "", intern: "" };

  const costOf = (slug: string): number | null => {
    const e = ratesDoc[slug] ?? ratesDoc[`openai/${slug}`] ?? ratesDoc[`anthropic/${slug}`] ?? ratesDoc[`gemini/${slug}`];
    return typeof e?.output_cost_per_token === "number"
      ? e.output_cost_per_token
      : typeof e?.input_cost_per_token === "number"
        ? e.input_cost_per_token
        : null;
  };
  const indexed = pool.map((slug, idx) => ({ slug, idx, cost: costOf(slug) }));
  const ordered = !trustOrder && indexed.every((x) => x.cost !== null)
    ? [...indexed].sort((a, b) => (b.cost! !== a.cost! ? b.cost! - a.cost! : a.idx - b.idx)).map((x) => x.slug)
    : pool;

  if (ordered.length === 1) return { frontier: ordered[0]!, senior: ordered[0]!, junior: ordered[0]!, intern: ordered[0]! };
  if (ordered.length === 2) return { frontier: ordered[0]!, senior: ordered[0]!, junior: ordered[1]!, intern: ordered[1]! };
  if (ordered.length === 3) return { frontier: ordered[0]!, senior: ordered[1]!, junior: ordered[2]!, intern: ordered[2]! };
  return { frontier: ordered[0]!, senior: ordered[1]!, junior: ordered[2]!, intern: ordered[3]! };
}

function modelOptionsFor(driver: string, effort: string): Array<{ id: string; value: string }> | undefined {
  if (!effort || effort === "none") return undefined;
  if (driver === "codex") return [{ id: "reasoningEffort", value: effort }];
  if (driver === "claudeAgent") return [{ id: "effort", value: effort }];
  return undefined;
}

function toAgentModel(choice: ModelChoice) {
  const options = modelOptionsFor(choice.driver, choice.effort);
  return { instanceId: choice.instanceId, ...(choice.model ? { model: choice.model } : {}), ...(options ? { options } : {}) };
}

function runtimeModeFor(choice: ModelChoice): "full-access" | "auto" {
  if (choice.driver !== "codex") return "full-access";
  return readJsonSafe(PICKS_FILE)?.codexBuildSandbox === "danger-full-access" ? "full-access" : "auto";
}

function signLine(choice: ModelChoice): string {
  return modelOptionsFor(choice.driver, choice.effort)
    ? `${choice.instanceId}/${choice.model || "default"} (effort: ${choice.effort})`
    : `${choice.instanceId}/${choice.model || "default"}`;
}

function trailerInstruction(choice: ModelChoice, stepName: string): string {
  return [
    "Every git commit you create MUST end with these two standard git trailers (blank line before them):",
    `Agent-Model: ${signLine(choice)}`,
    `Agent-Step: ${stepName}`,
  ].join("\n");
}

function readBaseReviewerAt(worktreePath: string, baseRefOid: string): { models: string[]; effort: string } | undefined {
  try {
    const raw = execFileSync("git", ["show", `${baseRefOid}:.work-on-code.json`], {
      cwd: worktreePath,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = JSON.parse(raw) as { reviewer?: { models?: string[]; effort?: string } };
    return parsed.reviewer?.models?.length && parsed.reviewer.effort
      ? { models: parsed.reviewer.models, effort: parsed.reviewer.effort }
      : undefined;
  } catch {
    return undefined;
  }
}

function pickCrossProviderReviewer(
  providers: ProviderInfo[],
  builderDriver: string,
  strict: boolean,
  isConfirm: boolean,
  preferredInstanceId?: string,
  baseReviewerPolicy?: { models: string[]; effort: string },
): { instanceId: string; cli: "codex" | "claude" | "agy"; model: string; effort: string } {
  const reviewable = providers.filter(
    (p) => (p.driver === "claudeAgent" || p.driver === "codex" || p.driver === "antigravity") && Boolean(p.ranks.frontier),
  );
  const defaultEffort = isConfirm ? "medium" : strict ? "high" : "medium";
  const rank: Rank = isConfirm ? "junior" : strict ? "senior" : "junior";

  if (baseReviewerPolicy) {
    const model = baseReviewerPolicy.models[0]!;
    const cli: "claude" | "codex" | "agy" = model.startsWith("claude") ? "claude" : model.startsWith("gemini") ? "agy" : "codex";
    const driver = cli === "claude" ? "claudeAgent" : cli === "agy" ? "antigravity" : "codex";
    const match = reviewable.find((p) => p.driver === driver);
    return { instanceId: match?.instanceId ?? cli, cli, model, effort: maxEffort(defaultEffort, baseReviewerPolicy.effort) };
  }

  const preferred = preferredInstanceId ? reviewable.find((p) => p.instanceId === preferredInstanceId) : undefined;
  const cross = reviewable.filter((p) => p.driver !== builderDriver);
  const chosen = preferred ?? cross[0] ?? reviewable[0];
  if (!chosen) {
    const fallbackSlug = readCodexLiveSlugs()[1] ?? readCodexLiveSlugs()[0] ?? "";
    if (!fallbackSlug) throw new Error("no review-capable CLI (claude, codex, or agy) available");
    return { instanceId: "codex", cli: "codex", model: fallbackSlug, effort: defaultEffort };
  }
  const cli: "codex" | "claude" | "agy" = chosen.driver === "claudeAgent" ? "claude" : chosen.driver === "antigravity" ? "agy" : "codex";
  const picks = readJsonSafe(PICKS_FILE) as Record<string, { cli?: string; as?: Rank; effort?: string }> | null;
  const userPick = picks?.[rank];
  const targetRank: Rank = userPick?.cli === cli && userPick.as && (strict || userPick.as !== "frontier") ? userPick.as : rank;
  const rawModel = chosen.ranks[targetRank] || chosen.ranks.senior || chosen.ranks.frontier;
  const model = cli === "agy" ? rawModel.replace(/-(xhigh|max|high|medium|low|minimal|none|ultra)$/i, "") : rawModel;
  const effort = strict ? maxEffort(defaultEffort, userPick?.cli === cli && userPick.effort ? userPick.effort : defaultEffort) : defaultEffort;
  return { instanceId: chosen.instanceId, cli, model, effort };
}

function reviewerEnvFor(instanceId: string): Record<string, string | undefined> | undefined {
  if (instanceId === "claude-overflow") {
    const dir = join(homedir(), ".claude_overflow");
    if (existsSync(dir)) return { CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: undefined };
  }
  if (instanceId === "claudeAgent") return { ANTHROPIC_API_KEY: undefined };
  return undefined;
}

function discoverProviders(
  strict: boolean,
  lastPicks?: { skipPlan: boolean; plannerInstanceId: string; builderInstanceId: string; reviewerInstanceId: string },
) {
  const settings = readJsonSafe(join(T3_USERDATA, "settings.json"));
  const manifestWrap = readJsonSafe(join(T3_USERDATA, "model-manifest.json"));
  const manifest = (manifestWrap?.manifest ?? {}) as {
    currentModels?: Record<string, string[]>;
    providers?: Record<string, { models?: Array<{ slug?: string; status?: string }> }>;
  };
  const ratesDoc = ((readJsonSafe(join(T3_USERDATA, "usage-model-rates.json"))?.document ?? {}) as Record<string, Record<string, unknown>>);
  const usage = readUsageByBucket();
  const codexLive = readCodexLiveSlugs();
  const rawInstances = (settings?.providerInstances ?? {}) as Record<string, { driver?: string; displayName?: string; enabled?: boolean }>;

  const providers: ProviderInfo[] = [];
  for (const [instanceId, cfg] of Object.entries(rawInstances)) {
    if (!cfg || cfg.enabled === false) continue;
    const driver = cfg.driver ?? instanceId;
    const manifestModels = (manifest.providers?.[driver]?.models ?? [])
      .filter((m) => m.status === "current" && typeof m.slug === "string")
      .map((m) => m.slug!);
    const manifestCurrent = (manifest.currentModels?.[driver] ?? []).filter((s) => manifestModels.length === 0 || manifestModels.includes(s));
    const useCodexLive = driver === "codex" && codexLive.length > 0;
    const slugs = useCodexLive ? codexLive : manifestCurrent.length > 0 ? manifestCurrent : manifestModels;
    const ranks = rankModels(slugs, ratesDoc, useCodexLive);
    const u = usage.get(instanceId) ?? (instanceId === driver ? usage.get(driver) : undefined) ?? { t24: 0, t7d: 0 };
    providers.push({ instanceId, driver, displayName: cfg.displayName ?? instanceId, ranks, tokens24h: u.t24, tokens7d: u.t7d });
  }

  const byLoad = [...providers].sort(
    (a, b) => Number(!a.ranks.frontier) - Number(!b.ranks.frontier) || a.tokens24h - b.tokens24h || a.tokens7d - b.tokens7d,
  );
  const knownByLoad = byLoad.filter((p) => Boolean(p.ranks.frontier));
  const makeChoice = (p: ProviderInfo, rank: Rank, effort: string): ModelChoice => ({
    instanceId: p.instanceId,
    driver: p.driver,
    model: p.ranks[rank] || p.ranks.frontier,
    effort,
    rank,
  });

  const fresh = knownByLoad.filter((p) => p.tokens24h < 50_000_000).map((p) => `${p.displayName} (${fmtTokens(p.tokens24h)})`);
  const heavy = knownByLoad.filter((p) => p.tokens24h >= 50_000_000).map((p) => `${p.displayName} (${fmtTokens(p.tokens24h)})`);
  const headline = [fresh.length ? `Fresh 24h: ${fresh.join(", ")}` : "", heavy.length ? `Heavy 24h: ${heavy.join(", ")}` : ""]
    .filter(Boolean)
    .join(" · ") || "Usage ready";

  const options: PickOption[] = [];
  const lightest = knownByLoad[0] ?? byLoad[0];
  const second = knownByLoad[1] ?? lightest;
  if (lightest && second) {
    // Proposition 1: Balanced (Recommended) — senior rank on lightest fresh provider + cross-provider review
    const p1Plan = makeChoice(lightest, strict ? "frontier" : "senior", strict ? "high" : "medium");
    const p1Build = makeChoice(lightest, strict ? "frontier" : "senior", strict ? "high" : "medium");
    const p1Rev = pickCrossProviderReviewer(byLoad, p1Build.driver, strict, false);
    options.push({
      label: `1. Balanced (Recommended) — ${strict ? `Plan & Build ${lightest.displayName}` : `Build ${lightest.displayName} (${p1Build.model})`}, Cross-review ${p1Rev.instanceId}/${p1Rev.model}`,
      skipPlan: !strict,
      planner: p1Plan,
      builder: p1Build,
      reviewerInstanceId: p1Rev.instanceId,
      why: strict
        ? "Strict track: full frontier plan + plan review + blocking cross-provider verdict on your lightest subscriptions."
        : "Default track: strong senior builder on your lightest subscription + 1 advisory cross-provider review, zero confirm loop.",
    });

    // Proposition 2: Fast & Light (keeps full plan when strict)
    const fastProv = second.driver === "antigravity" || second.tokens24h <= lightest.tokens24h ? second : lightest;
    const p2Plan = makeChoice(fastProv, strict ? "frontier" : "junior", strict ? "high" : "medium");
    const p2Build = makeChoice(fastProv, strict ? "frontier" : "junior", strict ? "high" : "medium");
    const p2Rev = pickCrossProviderReviewer(byLoad, p2Build.driver, strict, false);
    options.push({
      label: strict
        ? `2. Alternate Fresh Provider — Plan & Build ${fastProv.displayName} (${p2Build.model}), Cross-review ${p2Rev.instanceId}/${p2Rev.model}`
        : `2. Fast & Light — Build ${fastProv.displayName} (${p2Build.model}), Advisory review ${p2Rev.instanceId}/${p2Rev.model}`,
      skipPlan: !strict,
      planner: p2Plan,
      builder: p2Build,
      reviewerInstanceId: p2Rev.instanceId,
      why: strict
        ? "Uses your alternate fresh subscription with full strict-track rigor."
        : "Fastest & cheapest: skips separate planning thread, fast junior model, 1 advisory cross-provider check.",
    });

    // Proposition 3: Careful / Max Quality
    const p3Plan = makeChoice(lightest, "frontier", "high");
    const p3Build = makeChoice(lightest, "frontier", "high");
    const p3Rev = pickCrossProviderReviewer(byLoad, p3Build.driver, strict, false);
    options.push({
      label: `3. Careful / Max Quality — Plan & Build ${lightest.displayName} (${p3Build.model}), Cross-review ${p3Rev.instanceId}/${p3Rev.model}`,
      skipPlan: false,
      planner: p3Plan,
      builder: p3Build,
      reviewerInstanceId: p3Rev.instanceId,
      why: "Dedicated frontier plan thread + frontier build on your lightest provider + cross-provider review.",
    });
  }

  if (lastPicks) {
    const lp = providers.find((p) => p.instanceId === lastPicks.plannerInstanceId);
    const lb = providers.find((p) => p.instanceId === lastPicks.builderInstanceId);
    if (lp && lb) {
      const lRev = pickCrossProviderReviewer(byLoad, lb.driver, strict, false, lastPicks.reviewerInstanceId);
      options.push({
        label: `Last used — Plan ${lp.displayName}, Build ${lb.displayName}, Review ${lRev.instanceId}/${lRev.model}`,
        skipPlan: strict ? false : lastPicks.skipPlan,
        planner: makeChoice(lp, strict ? "frontier" : "senior", strict ? "high" : "medium"),
        builder: makeChoice(lb, strict ? "frontier" : "junior", strict ? "high" : "medium"),
        reviewerInstanceId: lRev.instanceId,
        why: "Repeats your last chosen setup.",
      });
    }
  }

  const usageSummary: Record<string, string> = {};
  for (const p of byLoad) {
    usageSummary[p.displayName] = `24h: ${fmtTokens(p.tokens24h)}, 7d: ${fmtTokens(p.tokens7d)} | frontier=${p.ranks.frontier || "default"}, senior=${p.ranks.senior || "default"}, junior=${p.ranks.junior || "default"}`;
  }
  return { providers: byLoad, options, usageSummary, headline };
}

function readLatestPostedRun(prUrl: string, fallbackReviewer: string): { reviewer: string; kind?: string } {
  try {
    if (!existsSync(RUNS_LOG)) return { reviewer: fallbackReviewer };
    const lines = readFileSync(RUNS_LOG, "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const row = JSON.parse(lines[i]!) as { pr?: string; kind?: string; provider?: string; model?: string; effort?: string };
      if (row.pr === prUrl && row.model) {
        return { reviewer: `${row.provider ?? "reviewer"}/${row.model} (effort: ${row.effort ?? "default"})`, kind: row.kind };
      }
    }
  } catch {}
  return { reviewer: fallbackReviewer };
}

function readPrMeta(worktreePath: string, prNumber: number) {
  const raw = execFileSync("gh", ["pr", "view", String(prNumber), "--json", "url,headRefOid,baseRefOid,baseRefName,body"], {
    cwd: worktreePath,
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(raw) as { url: string; headRefOid: string; baseRefOid: string; baseRefName: string; body?: string };
  const body = parsed.body ?? "";
  return {
    url: parsed.url,
    headSha: parsed.headRefOid,
    baseRefOid: parsed.baseRefOid,
    baseRefName: parsed.baseRefName,
    body,
    strictFromBody: /^Track:\s*strict\b/im.test(body) || /^Tier:\s*hard\b/im.test(body),
  };
}

function runReviewScript(
  args: string[],
  prUrl: string,
  fallbackReviewer: string,
  headSha: string,
  extraEnv?: Record<string, string | undefined>,
) {
  let stdout = "";
  let stderr = "";
  let exited = 0;
  const env: Record<string, string | undefined> = { ...process.env, ...extraEnv };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  try {
    stdout = execFileSync("bun", [join(SKILL_DIR, "review.ts"), ...args], {
      cwd: homedir(),
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    exited = err.status ?? 1;
    stdout = (err.stdout ?? "").toString();
    stderr = (err.stderr ?? err.message ?? "").toString();
  }
  // Resume cleanly if a full review already ran on this PR, reading the actual posted track from review.ts's run log.
  if (exited !== 0 && stderr.includes("a full review already ran on ")) {
    const prevSha = /a full review already ran on ([0-9a-f]{40})/.exec(stderr)?.[1];
    if (prevSha && args[0]) {
      const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: args[0], encoding: "utf8" }).trim();
      const reportPath = join(resolve(args[0], commonDir), "work-on-code", `${prevSha}.md`);
      if (existsSync(reportPath)) {
        const saved = readFileSync(reportPath, "utf8").trim();
        const vm = /^Verdict:\s*(debt reduced|no debt added|debt added|rework needed)\s*$/m.exec(saved);
        if (vm) {
          const verdict = vm[1]!;
          const compound = /^Compound:\s*(.+)$/m.exec(saved)?.[1]?.trim() ?? "none";
          const posted = readLatestPostedRun(prUrl, fallbackReviewer);
          const advisory = posted.kind === "advisory";
          return {
            passed: advisory || verdict !== "rework needed",
            advisory,
            reshaped: false,
            verdict,
            compound,
            reviewer: posted.reviewer,
            headSha: prevSha,
            report: saved,
          };
        }
      }
    }
  }
  if (stderr.includes("review: ")) {
    throw new Error(`review.ts failed before/while posting (exit ${exited}): ${stderr.trim().slice(-600)}`);
  }
  const verdictMatch = /^Verdict:\s*(debt reduced|no debt added|debt added|rework needed)\s*$/m.exec(stdout);
  if (!verdictMatch || (exited !== 0 && !(exited === 1 && verdictMatch[1] === "rework needed"))) {
    throw new Error(`review.ts did not post a valid verdict (exit ${exited}): ${(stderr || stdout).slice(-600)}`);
  }
  const verdict = verdictMatch[1]!;
  const compound = /^Compound:\s*(.+)$/m.exec(stdout)?.[1]?.trim() ?? "none";
  const reshaped = /^Reshaped:\s*yes\s*$/mi.test(stdout);
  // Consume the exact track review.ts actually posted (single source of truth in gate.ts prPolicyOf).
  const posted = readLatestPostedRun(prUrl, fallbackReviewer);
  const advisory = posted.kind === "advisory" && exited === 0;
  return {
    passed: advisory || verdict !== "rework needed",
    advisory,
    reshaped,
    verdict,
    compound,
    reviewer: posted.reviewer,
    headSha,
    report: stdout.trim(),
  };
}

function fieldOf(report: string, name: string): string {
  return new RegExp(`^${name}:\\s*(.+)$`, "m").exec(report)?.[1]?.trim() ?? "none";
}

function writePrVerdictBody(worktreePath: string, prNumber: number, info: {
  reviewedSha: string;
  track: "default" | "strict";
  signed: string;
  verdict: string;
  fullReport: string;
  compound: string;
  fixesSummary: string;
}) {
  const meta = readPrMeta(worktreePath, prNumber);
  const block = [
    "## Debt verdict",
    `Reviewed: ${info.reviewedSha}`,
    `Track: ${info.track}`,
    `Signed: ${info.signed}`,
    `Verdict: ${info.verdict}`,
    `Plan: ${fieldOf(info.fullReport, "Plan")}`,
    `Net lines: ${fieldOf(info.fullReport, "Net lines")}`,
    `Smaller shape: ${fieldOf(info.fullReport, "Smaller shape")}`,
    `Debt reduced: ${fieldOf(info.fullReport, "Debt reduced")}`,
    `Debt added: ${fieldOf(info.fullReport, "Debt added")}`,
    `Fixes after review: ${info.fixesSummary || "none"}`,
    `Compound: ${info.compound || "none"}`,
  ].join("\n");
  const sectionRe = /^## Debt verdict\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m;
  const nextBody = sectionRe.test(meta.body)
    ? meta.body.replace(sectionRe, () => `${block}\n\n`)
    : `${meta.body.trimEnd()}\n\n${block}\n`;
  const tmp = mkdtempSync(join(tmpdir(), "woc-pr-body-"));
  try {
    const file = join(tmp, "body.md");
    writeFileSync(file, nextBody);
    execFileSync("gh", ["pr", "edit", String(prNumber), "--body-file", file], {
      cwd: worktreePath,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function runLandScript(worktreePath: string, prNumber: number, baseCheckedSha?: string): {
  merged: boolean;
  exitCode: number;
  baseCheckedHint: string;
  baseDiffRange: string;
  output: string;
} {
  try {
    const out = execFileSync("bun", [join(SKILL_DIR, "land.ts"), String(prNumber)], {
      cwd: homedir(),
      env: { ...process.env, LAND_DIR: worktreePath, ...(baseCheckedSha ? { LAND_BASE_CHECKED: baseCheckedSha } : {}) },
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { merged: true, exitCode: 0, baseCheckedHint: "", baseDiffRange: "", output: out.slice(-2000) };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    const full = `${err.stdout ?? ""}\n${err.stderr ?? err.message ?? "land failed"}`.trim();
    return {
      merged: false,
      exitCode: err.status ?? 1,
      baseCheckedHint: /LAND_BASE_CHECKED=([0-9a-f]{40})/.exec(full)?.[1] ?? "",
      baseDiffRange: /git diff (\S+) --/.exec(full)?.[1] ?? "",
      output: full.slice(-2000),
    };
  }
}

/** Shared durable lifecycle: Default = 1 advisory review + optional 1 fix pass + land; Strict = blocking + max 2 confirms + ask(). */
function* runReviewAndLand(ctx: {
  project: string;
  prNumber: number;
  prUrl: string;
  worktreePath: string;
  strict: boolean;
  autoLand: boolean;
  providers: ProviderInfo[];
  options: PickOption[];
  usageSummary: Record<string, string>;
  headline: string;
  builderDriver: string;
  reviewerInstanceId?: string;
  fixerChoice?: ModelChoice;
  existingThreadId?: string;
}) {
  const fullVerdict = yield* step(
    "review-full",
    { returns: ReviewResultSchema },
    Effect.sync(() => {
      const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
      const baseReviewer = readBaseReviewerAt(ctx.worktreePath, meta.baseRefOid);
      const rev = pickCrossProviderReviewer(ctx.providers, ctx.builderDriver, ctx.strict, false, ctx.reviewerInstanceId, baseReviewer);
      const args = [ctx.worktreePath, String(ctx.prNumber), ...(ctx.strict ? ["--strict"] : []), rev.cli, rev.model, rev.effort];
      return runReviewScript(args, meta.url, `${rev.instanceId}/${rev.model} (effort: ${rev.effort})`, meta.headSha, reviewerEnvFor(rev.instanceId));
    }),
  );

  let latest = fullVerdict;
  let compound = fullVerdict.compound;
  let fixerChoice = ctx.fixerChoice;
  let fixThreadId = ctx.existingThreadId;
  const fixNotes: string[] = [];

  const needsFix = fullVerdict.advisory
    ? fullVerdict.verdict === "rework needed" || /^## Do it\b/m.test(fullVerdict.report)
    : !fullVerdict.passed;

  if (needsFix && !fixerChoice) {
    const pick = yield* ask("pick-fixer", {
      title: `PR #${ctx.prNumber} has review findings — pick fixer (${ctx.headline})`,
      choices: ctx.options.map((o) => o.label),
      data: { prUrl: ctx.prUrl, usageByProvider: ctx.usageSummary, report: fullVerdict.report },
      timeout: "2 days",
    });
    if (Option.isNone(pick)) return yield* stop("fixer selection timed out");
    fixerChoice = (ctx.options.find((o) => o.label === pick.value.choice) ?? ctx.options[0]!).builder;
  }

  if (fullVerdict.advisory) {
    // Default track: 1 single visible fix pass for real bugs, run tests, push — ZERO confirm loop!
    if (needsFix && fixerChoice) {
      const fixBrief = [
        `Advisory review (${fullVerdict.reviewer}) found issues on PR #${ctx.prNumber} in ${ctx.worktreePath}.`,
        "Fix the real bugs and clear wins you agree with, run tests, commit, and push. Skip non-issues and note why in your summary. Do NOT run review.ts or merge.",
        trailerInstruction(fixerChoice, "fix-advisory"),
        `Complete review report:\n${fullVerdict.report}`,
      ].join("\n\n");
      const fixRun = fixThreadId
        ? yield* agent("fix-advisory", { thread: fixThreadId, brief: fixBrief, returns: Schema.Struct({ summary: Schema.String }), timeout: "1 hour" })
        : yield* agent("fix-advisory", {
            project: ctx.project,
            model: toAgentModel(fixerChoice),
            runtimeMode: runtimeModeFor(fixerChoice),
            title: `Fix PR #${ctx.prNumber} (advisory)`,
            brief: fixBrief,
            returns: Schema.Struct({ summary: Schema.String }),
            timeout: "1 hour",
          });
      fixNotes.push(fixRun.value.summary);
    }
  } else {
    // Strict track: bounded fix + confirm loop (max 2), escalating to user via ask().
    for (let round = 1; !latest.passed && round <= 2; round++) {
      const fixBrief = [
        `Strict review round ${round} returned rework needed (${latest.reviewer}) for PR #${ctx.prNumber} in ${ctx.worktreePath}.`,
        "Fix ONLY the Blocking items listed below. Run tests, commit, and push. Do NOT run review.ts, merge, or close/reopen the PR.",
        trailerInstruction(fixerChoice!, `fix-${round}`),
        `Complete review report:\n${latest.report}`,
      ].join("\n\n");
      const fixRun = fixThreadId
        ? yield* agent(`fix-${round}`, { thread: fixThreadId, brief: fixBrief, returns: Schema.Struct({ summary: Schema.String }), timeout: "1 hour" })
        : yield* agent(`fix-${round}`, {
            project: ctx.project,
            model: toAgentModel(fixerChoice!),
            runtimeMode: runtimeModeFor(fixerChoice!),
            title: `Fix PR #${ctx.prNumber} (round ${round})`,
            brief: fixBrief,
            returns: Schema.Struct({ summary: Schema.String }),
            timeout: "1 hour",
          });
      fixThreadId = fixRun.thread;
      fixNotes.push(`round ${round}: ${fixRun.value.summary}`);

      latest = yield* step(
        `confirm-${round}`,
        { returns: ReviewResultSchema },
        Effect.sync(() => {
          const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
          const baseReviewer = readBaseReviewerAt(ctx.worktreePath, meta.baseRefOid);
          const rev = pickCrossProviderReviewer(ctx.providers, fixerChoice!.driver, true, true, ctx.reviewerInstanceId, baseReviewer);
          return runReviewScript(
            [ctx.worktreePath, String(ctx.prNumber), "confirm", rev.cli, rev.model, rev.effort],
            meta.url,
            `${rev.instanceId}/${rev.model} (effort: ${rev.effort})`,
            meta.headSha,
            reviewerEnvFor(rev.instanceId),
          );
        }),
      );
      if (latest.compound !== "none") compound = latest.compound;

      if (!latest.passed && latest.reshaped) {
        latest = yield* step(
          `review-reshaped-${round}`,
          { returns: ReviewResultSchema },
          Effect.sync(() => {
            const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
            const baseReviewer = readBaseReviewerAt(ctx.worktreePath, meta.baseRefOid);
            const rev = pickCrossProviderReviewer(ctx.providers, fixerChoice!.driver, true, false, ctx.reviewerInstanceId, baseReviewer);
            return runReviewScript(
              [ctx.worktreePath, String(ctx.prNumber), "--strict", rev.cli, rev.model, rev.effort],
              meta.url,
              `${rev.instanceId}/${rev.model} (effort: ${rev.effort})`,
              meta.headSha,
              { ...reviewerEnvFor(rev.instanceId), REVIEW_FULL_AGAIN: "confirm said Reshaped: yes" },
            );
          }),
        );
        if (latest.compound !== "none") compound = latest.compound;
      }

      if (!latest.passed) {
        const decision = yield* ask(`escalate-${round}`, {
          title: `Strict PR #${ctx.prNumber} still needs rework after confirm #${round}`,
          choices: round < 2 ? ["One more targeted fix", "Stop here (I will inspect)"] : ["Stop here (I will inspect)"],
          data: { prUrl: ctx.prUrl, round, reviewer: latest.reviewer, fixSummary: fixRun.value.summary, report: latest.report },
          timeout: "2 days",
        });
        if (Option.isNone(decision) || decision.value.choice !== "One more targeted fix") {
          return yield* stop(`stopped at user request after confirm #${round}`);
        }
      }
    }
    if (!latest.passed) return yield* stop(`Strict PR #${ctx.prNumber} did not pass after 2 confirms`);
  }

  yield* step(
    "write-verdict-body",
    { returns: Schema.Void },
    Effect.sync(() =>
      writePrVerdictBody(ctx.worktreePath, ctx.prNumber, {
        reviewedSha: latest.headSha,
        track: fullVerdict.advisory ? "default" : "strict",
        signed: latest.reviewer,
        verdict: latest.verdict,
        fullReport: fullVerdict.report,
        compound,
        fixesSummary: fixNotes.join("; ") || "none",
      }),
    ),
  );

  let merged = false;
  let landOutput = "autoLand disabled";
  let baseCheckedSha: string | undefined;
  if (ctx.autoLand) {
    for (let attempt = 1; !merged && attempt <= 4; attempt++) {
      const landRes = yield* step(
        `land-${attempt}`,
        { returns: Schema.Struct({ merged: Schema.Boolean, exitCode: Schema.Number, baseCheckedHint: Schema.String, baseDiffRange: Schema.String, output: Schema.String }) },
        Effect.sync(() => runLandScript(ctx.worktreePath, ctx.prNumber, baseCheckedSha)),
      );
      merged = landRes.merged;
      landOutput = landRes.output;
      if (!merged && landRes.exitCode === 3 && attempt < 4 && landRes.baseCheckedHint && landRes.baseDiffRange) {
        const baseProv = ctx.providers.find((p) => Boolean(p.ranks.junior)) ?? ctx.providers[0]!;
        const baseCheck = yield* agent(`base-review-${attempt}`, {
          project: ctx.project,
          interactionMode: "plan",
          model: toAgentModel({ instanceId: baseProv.instanceId, driver: baseProv.driver, model: baseProv.ranks.junior || baseProv.ranks.frontier, effort: "medium", rank: "junior" }),
          title: `Base review PR #${ctx.prNumber} (attempt ${attempt})`,
          brief: `Read ${join(SKILL_DIR, "base-review.md")} and check git diff ${landRes.baseDiffRange} in ${ctx.worktreePath}. Do not edit files.\n\n${landRes.output}`,
          returns: Schema.Struct({ clean: Schema.Boolean, summary: Schema.String }),
          timeout: "30 minutes",
        });
        if (baseCheck.value.clean) {
          baseCheckedSha = landRes.baseCheckedHint;
          continue;
        }
      }
      if (!merged) {
        const why = landRes.exitCode === 3 ? "base changes touch PR files" : `land exited ${landRes.exitCode}`;
        const decision = yield* ask(`land-failed-${attempt}`, {
          title: `PR #${ctx.prNumber} could not land: ${why}`,
          choices: ["Retry land", "Stop here (I will land manually)"],
          data: { prUrl: ctx.prUrl, exitCode: landRes.exitCode, output: landRes.output },
          timeout: "2 days",
        });
        if (Option.isNone(decision) || decision.value.choice !== "Retry land") {
          return yield* stop(`landing stopped (${why}): ${ctx.prUrl}`);
        }
      }
    }
    if (!merged) return yield* stop(`PR #${ctx.prNumber} did not merge`);
  }

  return { merged, track: fullVerdict.advisory ? "default" : "strict", verdict: latest.verdict, reviewer: latest.reviewer, compound, landOutput };
}

// ---------------------------------------------------------------------------
// Workflow 1: Full 2-track lifecycle
// ---------------------------------------------------------------------------
workflow(
  "work-on-code",
  {
    version: 2,
    payload: Schema.Struct({
      project: Schema.String,
      goal: Schema.String,
      baseRef: Schema.optional(Schema.String),
      strict: Schema.optional(Schema.Boolean),
      planner: Schema.optional(Schema.String),
      builder: Schema.optional(Schema.String),
      autoLand: Schema.optional(Schema.Boolean),
    }),
  },
  Effect.fn(function* (payload) {
    const strict = payload.strict ?? false;
    const baseRef = payload.baseRef ?? "origin/main";
    const autoLand = payload.autoLand ?? true;
    const track = strict ? "strict" : "default";

    yield* title(`work-on-code (${track}): ${payload.goal.slice(0, 90)}`);
    yield* tags(["work-on-code", track]);

    const discovery = yield* step(
      "discover-providers",
      { returns: DiscoverySchema },
      Effect.gen(function* () {
        const last = yield* lastPicksEntry.get;
        return discoverProviders(strict, Option.isSome(last) ? last.value : undefined);
      }),
    );
    if (discovery.providers.length === 0) return yield* stop("no enabled T3 providers found");

    const explicitPlanner = payload.planner ? discovery.providers.find((p) => p.instanceId === payload.planner) : undefined;
    const explicitBuilder = payload.builder ? discovery.providers.find((p) => p.instanceId === payload.builder) : undefined;
    let skipPlan = !strict;
    let plannerChoice: ModelChoice;
    let builderChoice: ModelChoice;
    let reviewerInstanceId: string | undefined;

    if (explicitPlanner && explicitBuilder) {
      plannerChoice = { instanceId: explicitPlanner.instanceId, driver: explicitPlanner.driver, model: explicitPlanner.ranks[strict ? "frontier" : "senior"] || explicitPlanner.ranks.frontier, effort: strict ? "high" : "medium", rank: strict ? "frontier" : "senior" };
      builderChoice = { instanceId: explicitBuilder.instanceId, driver: explicitBuilder.driver, model: explicitBuilder.ranks[strict ? "frontier" : "junior"] || explicitBuilder.ranks.frontier, effort: strict ? "high" : "medium", rank: strict ? "frontier" : "junior" };
      reviewerInstanceId = pickCrossProviderReviewer(discovery.providers, builderChoice.driver, strict, false).instanceId;
    } else {
      const pick = yield* ask("pick-setup", {
        title: `How should we run "${payload.goal.slice(0, 60)}"? (${discovery.headline})`,
        choices: discovery.options.map((o) => o.label),
        data: {
          goal: payload.goal,
          track,
          usageByProvider: discovery.usageSummary,
          propositions: discovery.options.map((o) => ({ option: o.label, why: o.why })),
        },
        timeout: "2 days",
      });
      if (Option.isNone(pick)) return yield* stop("setup selection timed out");
      const chosen = discovery.options.find((o) => o.label === pick.value.choice) ?? discovery.options[0]!;
      skipPlan = strict ? false : chosen.skipPlan;
      plannerChoice = chosen.planner;
      builderChoice = chosen.builder;
      reviewerInstanceId = chosen.reviewerInstanceId;
    }

    yield* step(
      "save-last-picks",
      { returns: Schema.Void },
      lastPicksEntry.set({
        skipPlan,
        plannerInstanceId: plannerChoice.instanceId,
        builderInstanceId: builderChoice.instanceId,
        reviewerInstanceId: reviewerInstanceId ?? "",
      }),
    );
    yield* tags(["work-on-code", track, `build:${builderChoice.instanceId}`]);

    let planSignature = "skipped";
    let debtPlan = `Track: ${track}\nSigned: skipped (1-line plan in builder)`;
    if (!skipPlan) {
      planSignature = signLine(plannerChoice);
      const planRun = yield* agent("plan", {
        project: payload.project,
        interactionMode: "plan",
        model: toAgentModel(plannerChoice),
        title: `Plan: ${payload.goal.slice(0, 70)}`,
        brief: [
          `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
          `Goal: ${payload.goal}. Track: ${track}.`,
          `Do not edit files. Produce a concise ## Debt plan ending with:\nSigned: ${planSignature}`,
        ].join("\n\n"),
        returns: Schema.Struct({ debtPlan: Schema.String, summary: Schema.String }),
        timeout: "45 minutes",
      });
      debtPlan = planRun.value.debtPlan;

      if (strict) {
        const revProv = discovery.providers.find((p) => p.instanceId !== plannerChoice.instanceId && p.ranks.senior) ?? discovery.providers[0]!;
        const planRevChoice: ModelChoice = { instanceId: revProv.instanceId, driver: revProv.driver, model: revProv.ranks.senior || revProv.ranks.frontier, effort: "medium", rank: "senior" };
        const planCheck = yield* agent("plan-review", {
          project: payload.project,
          interactionMode: "plan",
          model: toAgentModel(planRevChoice),
          title: `Plan review: ${payload.goal.slice(0, 65)}`,
          brief: `Read ${join(SKILL_DIR, "plan-review.md")} and check this strict plan:\n\n${debtPlan}`,
          returns: Schema.Struct({ findings: Schema.String }),
          timeout: "30 minutes",
        });
        debtPlan = `${debtPlan}\nPlan review (${signLine(planRevChoice)}): ${planCheck.value.findings}`;
      }
    }

    const buildRun = yield* agent("build", {
      project: payload.project,
      workspace: { type: "worktree", baseRef, startFromOrigin: true },
      runtimeMode: runtimeModeFor(builderChoice),
      model: toAgentModel(builderChoice),
      title: `Build: ${payload.goal.slice(0, 70)}`,
      brief: [
        `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
        `Goal: ${payload.goal}. Track: ${track}.`,
        `Debt plan:\n${debtPlan}`,
        trailerInstruction(builderChoice, "build"),
        "Implement cleanly, run relevant tests, push your branch, and open a PR whose description includes ## Debt plan (with Signed: line). Do NOT run review.ts or merge.",
        "Return prNumber, prUrl, branch, absolute worktreePath (pwd), and summary.",
      ].join("\n\n"),
      returns: Schema.Struct({ prNumber: Schema.Number, prUrl: Schema.String, branch: Schema.String, worktreePath: Schema.String, summary: Schema.String }),
      timeout: "2 hours",
    });

    yield* subject(buildRun.value.prUrl);
    const outcome = yield* runReviewAndLand({
      project: payload.project,
      prNumber: buildRun.value.prNumber,
      prUrl: buildRun.value.prUrl,
      worktreePath: buildRun.value.worktreePath,
      strict,
      autoLand,
      providers: discovery.providers,
      options: discovery.options,
      usageSummary: discovery.usageSummary,
      headline: discovery.headline,
      builderDriver: builderChoice.driver,
      reviewerInstanceId,
      fixerChoice: builderChoice,
      existingThreadId: buildRun.thread,
    });

    return {
      prNumber: buildRun.value.prNumber,
      prUrl: buildRun.value.prUrl,
      ...outcome,
      signatures: { plan: planSignature, build: signLine(builderChoice), reviewer: outcome.reviewer },
    };
  }),
);

// ---------------------------------------------------------------------------
// Workflow 2: Review, fix, and land an existing PR durably
// ---------------------------------------------------------------------------
workflow(
  "work-on-code-review",
  {
    version: 2,
    payload: Schema.Struct({
      project: Schema.String,
      pr: Schema.Number,
      worktreePath: Schema.String,
      strict: Schema.optional(Schema.Boolean),
      fixer: Schema.optional(Schema.String),
      autoLand: Schema.optional(Schema.Boolean),
    }),
  },
  Effect.fn(function* (payload) {
    const autoLand = payload.autoLand ?? true;
    const prInfo = yield* step(
      "inspect-pr",
      { returns: Schema.Struct({ url: Schema.String, strict: Schema.Boolean }) },
      Effect.sync(() => {
        const meta = readPrMeta(payload.worktreePath, payload.pr);
        const baseReviewer = readBaseReviewerAt(payload.worktreePath, meta.baseRefOid);
        return { url: meta.url, strict: payload.strict ?? (meta.strictFromBody || Boolean(baseReviewer)) };
      }),
    );
    const strict = prInfo.strict;

    yield* title(`Review PR #${payload.pr} (${strict ? "strict" : "default"})`);
    yield* tags(["work-on-code", "review", strict ? "strict" : "default"]);
    yield* subject(prInfo.url);

    const discovery = yield* step(
      "discover-providers",
      { returns: DiscoverySchema },
      Effect.gen(function* () {
        const last = yield* lastPicksEntry.get;
        return discoverProviders(strict, Option.isSome(last) ? last.value : undefined);
      }),
    );

    const explicit = payload.fixer ? discovery.providers.find((p) => p.instanceId === payload.fixer) : undefined;
    const fixerChoice: ModelChoice | undefined = explicit
      ? { instanceId: explicit.instanceId, driver: explicit.driver, model: explicit.ranks[strict ? "frontier" : "junior"] || explicit.ranks.frontier, effort: strict ? "high" : "medium", rank: strict ? "frontier" : "junior" }
      : undefined;

    const outcome = yield* runReviewAndLand({
      project: payload.project,
      prNumber: payload.pr,
      prUrl: prInfo.url,
      worktreePath: payload.worktreePath,
      strict,
      autoLand,
      providers: discovery.providers,
      options: discovery.options,
      usageSummary: discovery.usageSummary,
      headline: discovery.headline,
      builderDriver: fixerChoice?.driver ?? "",
      fixerChoice,
    });

    return { pr: payload.pr, prUrl: prInfo.url, ...outcome };
  }),
);
