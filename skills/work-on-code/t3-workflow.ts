// Durable T3 Code workflows for work-on-code.
// Install at ~/.t3/workflows/work-on-code.ts (Settings -> Labs -> Workflows).
// Zero hardcoded models: reads live enabled providers, current models, rates and 24h/7d usage from ~/.t3/userdata.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const { workflow, step, agent, ask, title, tags, subject, stop, store } = T3;

const T3_USERDATA = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata");
const SKILL_DIR = join(homedir(), ".agents", "skills", "work-on-code");
const PICKS_FILE = join(homedir(), ".agents", "work-on-code.json");
const RUNS_LOG = join(homedir(), ".agents", "work-on-code-runs.jsonl");

type Rank = "frontier" | "senior" | "junior" | "intern";
type Tier = "small" | "standard" | "hard";
type Mode = "normal" | "fast" | "ultrafast";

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
  mode: Schema.Literals(["normal", "fast", "ultrafast"]),
  planner: ModelChoiceSchema,
  builder: ModelChoiceSchema,
  reviewerInstanceId: Schema.String,
  reviewerCli: Schema.Literals(["claude", "codex"]),
  reviewerModel: Schema.String,
  reviewerEffort: Schema.String,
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
  reshaped: Schema.Boolean,
  verdict: Schema.String,
  compound: Schema.String,
  reviewer: Schema.String,
  headSha: Schema.String,
  report: Schema.String,
});

const LastPicksSchema = Schema.Struct({
  mode: Schema.Literals(["normal", "fast", "ultrafast"]),
  plannerInstanceId: Schema.String,
  builderInstanceId: Schema.String,
  reviewerInstanceId: Schema.String,
});

const lastPicksEntry = store.entry("work-on-code/last-picks", LastPicksSchema);

type ProviderInfo = typeof ProviderSchema.Type;
type ModelChoice = typeof ModelChoiceSchema.Type;
type PickOption = typeof PickOptionSchema.Type;

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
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
    const parsed = JSON.parse(out) as {
      models?: Array<{ slug?: string; visibility?: string; description?: string }>;
    };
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
    return [...visible]
      .sort((a, b) => score(b.description ?? "") - score(a.description ?? ""))
      .map((m) => m.slug!);
  } catch {
    return [];
  }
}

function rankModels(slugs: string[], ratesDoc: Record<string, Record<string, unknown>>, trustOrder = false): Record<Rank, string> {
  const filtered = slugs.filter((s) => !/-(high|medium|low|minimal|none)$/i.test(s) && !/haiku/i.test(s));
  const pool = filtered.length > 0 ? filtered : slugs;
  if (pool.length === 0) return { frontier: "", senior: "", junior: "", intern: "" };

  const costOf = (slug: string): number | null => {
    const entry = ratesDoc[slug] ?? ratesDoc[`openai/${slug}`] ?? ratesDoc[`anthropic/${slug}`] ?? ratesDoc[`gemini/${slug}`];
    const out = entry?.output_cost_per_token;
    const inp = entry?.input_cost_per_token;
    if (typeof out === "number") return out;
    if (typeof inp === "number") return inp;
    return null;
  };

  const indexed = pool.map((slug, idx) => ({ slug, idx, cost: costOf(slug) }));
  const allHaveCost = !trustOrder && indexed.every((x) => x.cost !== null);
  const ordered = allHaveCost
    ? [...indexed].sort((a, b) => (b.cost! !== a.cost! ? b.cost! - a.cost! : a.idx - b.idx)).map((x) => x.slug)
    : pool;

  if (ordered.length === 1) return { frontier: ordered[0]!, senior: ordered[0]!, junior: ordered[0]!, intern: ordered[0]! };
  if (ordered.length === 2) return { frontier: ordered[0]!, senior: ordered[0]!, junior: ordered[1]!, intern: ordered[1]! };
  if (ordered.length === 3) return { frontier: ordered[0]!, senior: ordered[1]!, junior: ordered[2]!, intern: ordered[2]! };
  return { frontier: ordered[0]!, senior: ordered[1]!, junior: ordered[2]!, intern: ordered[3]! };
}

/** Single policy table aligned with SKILL.md tier, mode, and strict-path rules. */
function stepPolicy(tier: Tier, mode: Mode, strictPath: boolean) {
  const keepHard = tier === "hard" && strictPath;
  return {
    planRank: (tier === "hard" ? "frontier" : tier === "standard" ? "senior" : "junior") as Rank,
    planReviewRank: "senior" as Rank,
    buildRank: (tier === "hard" ? "frontier" : "junior") as Rank,
    verdictRank: (keepHard || (tier === "hard" && mode === "normal") ? "senior" : "junior") as Rank,
    planEffort: tier === "hard" ? "high" : "medium",
    buildEffort: tier === "hard" ? "high" : "medium",
    verdictEffort: keepHard ? "high" : mode === "ultrafast" ? "low" : "medium",
    confirmEffort: "medium",
  };
}

function modelOptionsFor(driver: string, effort: string): Array<{ id: string; value: string }> | undefined {
  if (!effort || effort === "none") return undefined;
  if (driver === "codex") return [{ id: "reasoningEffort", value: effort }];
  if (driver === "claudeAgent") return [{ id: "effort", value: effort }];
  return undefined;
}

function toAgentModel(choice: ModelChoice) {
  const options = modelOptionsFor(choice.driver, choice.effort);
  return {
    instanceId: choice.instanceId,
    ...(choice.model ? { model: choice.model } : {}),
    ...(options ? { options } : {}),
  };
}

function runtimeModeFor(choice: ModelChoice): "full-access" | "auto" {
  if (choice.driver !== "codex") return "full-access";
  const picks = readJsonSafe(PICKS_FILE);
  return picks?.codexBuildSandbox === "danger-full-access" ? "full-access" : "auto";
}

function signLine(choice: ModelChoice): string {
  const hasEffort = Boolean(modelOptionsFor(choice.driver, choice.effort));
  return hasEffort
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

function readBaseReviewerPolicy(worktreePath?: string): { models: string[]; effort: string } | null {
  if (!worktreePath) return null;
  try {
    const raw = execFileSync("git", ["show", "origin/HEAD:.work-on-code.json"], {
      cwd: worktreePath,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = JSON.parse(raw) as { reviewer?: { models?: string[]; effort?: string } };
    if (parsed.reviewer?.models?.length && parsed.reviewer.effort) {
      return { models: parsed.reviewer.models, effort: parsed.reviewer.effort };
    }
  } catch {}
  return null;
}

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

function maxEffort(a: string, b: string): string {
  return EFFORT_ORDER.indexOf(b) > EFFORT_ORDER.indexOf(a) ? b : a;
}

function pickCrossProviderReviewer(
  providers: ProviderInfo[],
  builderDriver: string,
  tier: Tier,
  mode: Mode,
  strictPath: boolean,
  isConfirm: boolean,
  preferredInstanceId?: string,
  worktreePath?: string,
): { instanceId: string; cli: "codex" | "claude"; model: string; effort: string } {
  const pol = stepPolicy(tier, mode, strictPath);
  const rank: Rank = isConfirm ? "junior" : pol.verdictRank;
  const picks = readJsonSafe(PICKS_FILE) as Record<string, { cli?: string; as?: Rank; effort?: string }> | null;
  const userPick = picks?.[rank];
  const basePolicy = readBaseReviewerPolicy(worktreePath);
  const reviewable = providers.filter((p) => (p.driver === "claudeAgent" || p.driver === "codex") && Boolean(p.ranks.frontier));

  // If the base repo mandates specific reviewer models, pick a matching enabled provider first.
  if (basePolicy) {
    const requiredModel = basePolicy.models[0]!;
    const reqCli: "claude" | "codex" = requiredModel.startsWith("claude") ? "claude" : "codex";
    const reqDriver = reqCli === "claude" ? "claudeAgent" : "codex";
    const match = reviewable.find((p) => p.driver === reqDriver);
    const effort = maxEffort(isConfirm ? pol.confirmEffort : pol.verdictEffort, basePolicy.effort);
    return { instanceId: match?.instanceId ?? reqCli, cli: reqCli, model: requiredModel, effort };
  }

  const preferred = preferredInstanceId ? reviewable.find((p) => p.instanceId === preferredInstanceId) : undefined;
  const cross = reviewable.filter((p) => p.driver !== builderDriver);
  const chosen = preferred ?? cross[0] ?? reviewable[0];
  if (!chosen) {
    const fallbackSlug = readCodexLiveSlugs()[1] ?? readCodexLiveSlugs()[0] ?? "";
    if (!fallbackSlug) throw new Error("no review-capable CLI (claude or codex) available");
    return { instanceId: "codex", cli: "codex", model: fallbackSlug, effort: isConfirm ? pol.confirmEffort : pol.verdictEffort };
  }
  const cli: "codex" | "claude" = chosen.driver === "claudeAgent" ? "claude" : "codex";
  // Honor user's configured rank/effort pick when it targets this CLI; never exceed policy on non-hard paths.
  const targetRank: Rank = userPick?.cli === cli && userPick.as ? userPick.as : rank;
  const model = chosen.ranks[targetRank] || chosen.ranks.senior || chosen.ranks.frontier;
  const policyEffort = isConfirm ? pol.confirmEffort : pol.verdictEffort;
  const effort = userPick?.cli === cli && userPick.effort ? maxEffort(policyEffort, userPick.effort) : policyEffort;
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
  tier: Tier,
  mode: Mode,
  strictPath: boolean,
  lastPicks?: { mode: Mode; plannerInstanceId: string; builderInstanceId: string; reviewerInstanceId: string },
) {
  const settings = readJsonSafe(join(T3_USERDATA, "settings.json"));
  const manifestWrap = readJsonSafe(join(T3_USERDATA, "model-manifest.json"));
  const manifest = (manifestWrap?.manifest ?? {}) as {
    currentModels?: Record<string, string[]>;
    providers?: Record<string, { models?: Array<{ slug?: string; status?: string }> }>;
  };
  const ratesWrap = readJsonSafe(join(T3_USERDATA, "usage-model-rates.json"));
  const ratesDoc = (ratesWrap?.document ?? {}) as Record<string, Record<string, unknown>>;
  const usage = readUsageByBucket();
  const codexLive = readCodexLiveSlugs();

  const rawInstances = (settings?.providerInstances ?? {}) as Record<
    string,
    { driver?: string; displayName?: string; enabled?: boolean }
  >;

  const providers: ProviderInfo[] = [];
  for (const [instanceId, cfg] of Object.entries(rawInstances)) {
    if (!cfg || cfg.enabled === false) continue;
    const driver = cfg.driver ?? instanceId;
    const manifestModels = (manifest.providers?.[driver]?.models ?? [])
      .filter((m) => m.status === "current" && typeof m.slug === "string")
      .map((m) => m.slug!);
    const manifestCurrent = (manifest.currentModels?.[driver] ?? []).filter(
      (s) => manifestModels.length === 0 || manifestModels.includes(s),
    );
    const useCodexLive = driver === "codex" && codexLive.length > 0;
    const slugs = useCodexLive ? codexLive : manifestCurrent.length > 0 ? manifestCurrent : manifestModels;
    const ranks = rankModels(slugs, ratesDoc, useCodexLive);
    const u = usage.get(instanceId) ?? (instanceId === driver ? usage.get(driver) : undefined) ?? { t24: 0, t7d: 0 };
    providers.push({
      instanceId,
      driver,
      displayName: cfg.displayName ?? instanceId,
      ranks,
      tokens24h: u.t24,
      tokens7d: u.t7d,
    });
  }

  const byLoad = [...providers].sort(
    (a, b) => Number(!a.ranks.frontier) - Number(!b.ranks.frontier) || a.tokens24h - b.tokens24h || a.tokens7d - b.tokens7d,
  );
  const knownByLoad = byLoad.filter((p) => Boolean(p.ranks.frontier));
  const pol = stepPolicy(tier, mode, strictPath);
  const makeChoice = (p: ProviderInfo, rank: Rank, effort: string): ModelChoice => ({
    instanceId: p.instanceId,
    driver: p.driver,
    model: p.ranks[rank] || p.ranks.frontier,
    effort,
    rank,
  });

  const fresh = knownByLoad.filter((p) => p.tokens24h < 50_000_000).map((p) => `${p.displayName} (${fmtTokens(p.tokens24h)})`);
  const heavy = knownByLoad.filter((p) => p.tokens24h >= 50_000_000).map((p) => `${p.displayName} (${fmtTokens(p.tokens24h)})`);
  const headline = [
    fresh.length ? `Fresh 24h: ${fresh.join(", ")}` : "",
    heavy.length ? `Heavy 24h: ${heavy.join(", ")}` : "",
  ].filter(Boolean).join(" · ") || "Usage summary ready";

  const options: PickOption[] = [];
  const lightest = knownByLoad[0] ?? byLoad[0];
  const second = knownByLoad[1] ?? lightest;
  if (lightest && second) {
    // Proposition 1: Balanced (Recommended) — lightest fresh subscriptions + cross-provider review
    const balPlan = makeChoice(lightest, pol.planRank, pol.planEffort);
    const balBuild = makeChoice(tier === "standard" ? second : lightest, pol.buildRank, pol.buildEffort);
    const balRev = pickCrossProviderReviewer(byLoad, balBuild.driver, tier, mode, strictPath, false);
    options.push({
      label: `1. Balanced (Recommended) — Plan ${lightest.displayName}, Build ${balBuild.instanceId === second.instanceId ? second.displayName : lightest.displayName}, Cross-review ${balRev.instanceId}/${balRev.model}`,
      mode,
      planner: balPlan,
      builder: balBuild,
      reviewerInstanceId: balRev.instanceId,
      reviewerCli: balRev.cli,
      reviewerModel: balRev.model,
      reviewerEffort: balRev.effort,
      why: `Uses your lightest subscriptions right now and reviews on a different provider (${balRev.cli}) without burning heavy quotas.`,
    });

    // Proposition 2: Fast & Light — never offered as fast on hard + strictPath (keeps full workflow per SKILL.md)
    const fastAllowed = !(tier === "hard" && strictPath);
    const fastMode: Mode = fastAllowed ? "fast" : "normal";
    const fastBuildProv = second.driver === "antigravity" || second.tokens24h <= lightest.tokens24h ? second : lightest;
    const fastPlan = makeChoice(fastBuildProv, fastAllowed ? "junior" : pol.planRank, fastAllowed ? "medium" : pol.planEffort);
    const fastBuild = makeChoice(fastBuildProv, fastAllowed ? "junior" : pol.buildRank, fastAllowed ? "medium" : pol.buildEffort);
    const fastRev = pickCrossProviderReviewer(byLoad, fastBuild.driver, tier, fastMode, strictPath, false);
    options.push({
      label: fastAllowed
        ? `2. Fast & Light — Skip plan step, Build ${fastBuildProv.displayName} (${fastBuild.model}), Cross-review ${fastRev.instanceId}/${fastRev.model}`
        : `2. Alternate Fresh Provider (full workflow) — Plan & Build ${fastBuildProv.displayName} (${fastBuild.model}), Cross-review ${fastRev.instanceId}/${fastRev.model}`,
      mode: fastMode,
      planner: fastPlan,
      builder: fastBuild,
      reviewerInstanceId: fastRev.instanceId,
      reviewerCli: fastRev.cli,
      reviewerModel: fastRev.model,
      reviewerEffort: fastRev.effort,
      why: fastAllowed
        ? "Fastest path for straightforward work: fast mode, fast/junior model, small-fix confirm skip, cross-provider check."
        : "Hard strict-path work cannot skip plan or downgrade builder; uses your second-lightest provider with full rigor.",
    });

    // Proposition 3: Careful / Max Quality — strongest frontier model on lightest provider + cross-provider senior review
    const maxPlan = makeChoice(lightest, "frontier", "high");
    const maxBuild = makeChoice(lightest, "frontier", "high");
    const maxRev = pickCrossProviderReviewer(byLoad, maxBuild.driver, "hard", "normal", strictPath, false);
    options.push({
      label: `3. Careful / Max Quality — Plan & Build ${lightest.displayName} (${maxBuild.model}), Cross-review ${maxRev.instanceId}/${maxRev.model}`,
      mode: "normal",
      planner: maxPlan,
      builder: maxBuild,
      reviewerInstanceId: maxRev.instanceId,
      reviewerCli: maxRev.cli,
      reviewerModel: maxRev.model,
      reviewerEffort: maxRev.effort,
      why: "Highest rigor for risky or architectural changes: frontier planning & coding, independent cross-provider review.",
    });
  }

  if (lastPicks) {
    const lp = providers.find((p) => p.instanceId === lastPicks.plannerInstanceId);
    const lb = providers.find((p) => p.instanceId === lastPicks.builderInstanceId);
    if (lp && lb) {
      const lRev = pickCrossProviderReviewer(byLoad, lb.driver, tier, lastPicks.mode, strictPath, false, lastPicks.reviewerInstanceId);
      options.push({
        label: `Last used (${lastPicks.mode}) — Plan ${lp.displayName}, Build ${lb.displayName}, Review ${lRev.instanceId}/${lRev.model}`,
        mode: lastPicks.mode,
        planner: makeChoice(lp, pol.planRank, pol.planEffort),
        builder: makeChoice(lb, pol.buildRank, pol.buildEffort),
        reviewerInstanceId: lRev.instanceId,
        reviewerCli: lRev.cli,
        reviewerModel: lRev.model,
        reviewerEffort: lRev.effort,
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

function readLatestPostedReviewer(prUrl: string, fallback: string): string {
  try {
    if (!existsSync(RUNS_LOG)) return fallback;
    const lines = readFileSync(RUNS_LOG, "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const row = JSON.parse(lines[i]!) as { pr?: string; provider?: string; model?: string; effort?: string };
      if (row.pr === prUrl && row.model) {
        return `${row.provider ?? "reviewer"}/${row.model} (effort: ${row.effort ?? "default"})`;
      }
    }
  } catch {}
  return fallback;
}

function readPrMeta(worktreePath: string, prNumber: number): { url: string; headSha: string; body: string; tierFromBody?: Tier } {
  const raw = execFileSync("gh", ["pr", "view", String(prNumber), "--json", "url,headRefOid,body"], {
    cwd: worktreePath,
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(raw) as { url: string; headRefOid: string; body?: string };
  const body = parsed.body ?? "";
  const tierMatch = /^Tier:\s*(small|standard|hard)\b/m.exec(body);
  return {
    url: parsed.url,
    headSha: parsed.headRefOid,
    body,
    tierFromBody: tierMatch?.[1] as Tier | undefined,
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
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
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
  // Resume cleanly if a full review already ran on this PR head.
  if (exited !== 0 && stderr.includes("a full review already ran on ")) {
    const shaMatch = /a full review already ran on ([0-9a-f]{40})/.exec(stderr);
    const prevSha = shaMatch?.[1];
    if (prevSha && args[0]) {
      const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: args[0], encoding: "utf8" }).trim();
      const reportPath = join(args[0], commonDir, "work-on-code", `${prevSha}.md`);
      if (existsSync(reportPath)) {
        const saved = readFileSync(reportPath, "utf8").trim();
        const vm = /^Verdict:\s*(debt reduced|no debt added|debt added|rework needed)\s*$/m.exec(saved);
        if (vm) {
          const verdict = vm[1]!;
          const compound = /^Compound:\s*(.+)$/m.exec(saved)?.[1]?.trim() ?? "none";
          return {
            passed: verdict !== "rework needed",
            reshaped: false,
            verdict,
            compound,
            reviewer: readLatestPostedReviewer(prUrl, fallbackReviewer),
            headSha: prevSha,
            report: saved,
          };
        }
      }
    }
  }
  // Never treat a review.ts failure (posting failure, rate limit, dirty tree) as a posted verdict.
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
  const reviewer = readLatestPostedReviewer(prUrl, fallbackReviewer);
  return { passed: verdict !== "rework needed", reshaped, verdict, compound, reviewer, headSha, report: stdout.trim() };
}

function trySmallFixScript(worktreePath: string, prNumber: number, prUrl: string, headSha: string) {
  try {
    return runReviewScript([worktreePath, String(prNumber), "small-fix"], prUrl, "deterministic/small-fix (effort: none)", headSha);
  } catch {
    return null;
  }
}

function fieldOf(report: string, name: string): string {
  return new RegExp(`^${name}:\\s*(.+)$`, "m").exec(report)?.[1]?.trim() ?? "none";
}

function writePrVerdictBody(worktreePath: string, prNumber: number, info: {
  reviewedSha: string;
  signed: string;
  verdict: string;
  report: string;
  compound: string;
  fixesSummary: string;
}) {
  const meta = readPrMeta(worktreePath, prNumber);
  const block = [
    "## Debt verdict",
    `Reviewed: ${info.reviewedSha}`,
    `Signed: ${info.signed}`,
    `Verdict: ${info.verdict}`,
    `Plan: ${fieldOf(info.report, "Plan")}`,
    `Net lines: ${fieldOf(info.report, "Net lines")}`,
    `Smaller shape: ${fieldOf(info.report, "Smaller shape")}`,
    `Debt reduced: ${fieldOf(info.report, "Debt reduced")}`,
    `Debt added: ${fieldOf(info.report, "Debt added")}`,
    `Reworks: ${fieldOf(info.report, "Reworks")}`,
    `Kept on purpose: ${fieldOf(info.report, "Kept on purpose")}`,
    `Fixes after review: ${info.fixesSummary || "none"}`,
    `Compound: ${info.compound || "none"}`,
  ].join("\n");
  // Anchored replacement: replace only the ## Debt verdict section up to the next ## heading or EOF.
  const sectionRe = /^## Debt verdict\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m;
  const nextBody = sectionRe.test(meta.body)
    ? meta.body.replace(sectionRe, `${block}\n\n`)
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

function runLandScript(worktreePath: string, prNumber: number, baseCheckedSha?: string): { merged: boolean; exitCode: number; output: string } {
  try {
    const out = execFileSync("bun", [join(SKILL_DIR, "land.ts"), String(prNumber)], {
      cwd: homedir(),
      env: { ...process.env, LAND_DIR: worktreePath, ...(baseCheckedSha ? { LAND_BASE_CHECKED: baseCheckedSha } : {}) },
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { merged: true, exitCode: 0, output: out.slice(-2000) };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      merged: false,
      exitCode: err.status ?? 1,
      output: `${err.stdout ?? ""}\n${err.stderr ?? err.message ?? "land failed"}`.trim().slice(-2000),
    };
  }
}

/** Shared durable lifecycle: full verdict -> bounded visible fix + small-fix/confirm -> ask() escalation -> PR body -> land. */
function* runVerdictAndLand(ctx: {
  project: string;
  prNumber: number;
  prUrl: string;
  worktreePath: string;
  tier: Tier;
  mode: Mode;
  strictPath: boolean;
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
    "verdict-full",
    { returns: ReviewResultSchema },
    Effect.sync(() => {
      const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
      const rev = pickCrossProviderReviewer(ctx.providers, ctx.builderDriver, ctx.tier, ctx.mode, ctx.strictPath, false, ctx.reviewerInstanceId, ctx.worktreePath);
      return runReviewScript(
        [ctx.worktreePath, String(ctx.prNumber), rev.cli, rev.model, rev.effort],
        meta.url,
        `${rev.instanceId}/${rev.model} (effort: ${rev.effort})`,
        meta.headSha,
        reviewerEnvFor(rev.instanceId),
      );
    }),
  );

  let latest = fullVerdict;
  let compound = fullVerdict.compound;
  let fixerChoice = ctx.fixerChoice;
  let fixThreadId = ctx.existingThreadId;
  const fixNotes: string[] = [];

  if (!latest.passed && !fixerChoice) {
    const pick = yield* ask("pick-fixer", {
      title: `PR #${ctx.prNumber} needs fixes — choose setup (${ctx.headline})`,
      choices: ctx.options.map((o) => o.label),
      data: {
        prUrl: ctx.prUrl,
        usageByProvider: ctx.usageSummary,
        propositions: ctx.options.map((o) => ({ option: o.label, why: o.why })),
        report: latest.report,
      },
      timeout: "2 days",
    });
    if (Option.isNone(pick)) return yield* stop("fixer selection timed out");
    fixerChoice = (ctx.options.find((o) => o.label === pick.value.choice) ?? ctx.options[0]!).builder;
  }

  for (let round = 1; !latest.passed && round <= 2; round++) {
    const fixBrief = [
      `Verdict round ${round} returned rework needed (${latest.reviewer}) for PR #${ctx.prNumber} in ${ctx.worktreePath}.`,
      "Fix ONLY the Blocking items listed below (never invent unrelated changes). Run tests, commit, and push (so the pre-push check records check-passed).",
      trailerInstruction(fixerChoice!, `fix-${round}`),
      "Do NOT run review.ts, do NOT merge, and NEVER close/reopen the PR.",
      `Complete review report:\n${latest.report}`,
    ].join("\n\n");

    const fixRun = fixThreadId
      ? yield* agent(`fix-${round}`, {
          thread: fixThreadId,
          brief: fixBrief,
          returns: Schema.Struct({ summary: Schema.String }),
          timeout: "1 hour",
        })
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

    const confirmRes = yield* step(
      `confirm-${round}`,
      { returns: ReviewResultSchema },
      Effect.sync(() => {
        const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
        const sf = trySmallFixScript(ctx.worktreePath, ctx.prNumber, meta.url, meta.headSha);
        if (sf?.passed) return sf;
        const rev = pickCrossProviderReviewer(ctx.providers, fixerChoice!.driver, ctx.tier, ctx.mode, ctx.strictPath, true, ctx.reviewerInstanceId, ctx.worktreePath);
        return runReviewScript(
          [ctx.worktreePath, String(ctx.prNumber), "confirm", rev.cli, rev.model, rev.effort],
          meta.url,
          `${rev.instanceId}/${rev.model} (effort: ${rev.effort})`,
          meta.headSha,
          reviewerEnvFor(rev.instanceId),
        );
      }),
    );

    latest = confirmRes;
    if (confirmRes.compound !== "none") compound = confirmRes.compound;

    if (!latest.passed && latest.reshaped) {
      latest = yield* step(
        `verdict-reshaped-${round}`,
        { returns: ReviewResultSchema },
        Effect.sync(() => {
          const meta = readPrMeta(ctx.worktreePath, ctx.prNumber);
          const rev = pickCrossProviderReviewer(ctx.providers, fixerChoice!.driver, ctx.tier, ctx.mode, ctx.strictPath, false, ctx.reviewerInstanceId, ctx.worktreePath);
          return runReviewScript(
            [ctx.worktreePath, String(ctx.prNumber), rev.cli, rev.model, rev.effort],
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
        title: `PR #${ctx.prNumber} still needs rework after confirm #${round}`,
        choices: round < 2 ? ["One more targeted fix", "Stop here (I will inspect)"] : ["Stop here (I will inspect)"],
        data: { prUrl: ctx.prUrl, round, reviewer: latest.reviewer, fixSummary: fixRun.value.summary, report: latest.report },
        timeout: "2 days",
      });
      if (Option.isNone(decision) || decision.value.choice !== "One more targeted fix") {
        return yield* stop(`stopped at user request after confirm #${round}`);
      }
    }
  }

  if (!latest.passed) return yield* stop(`PR #${ctx.prNumber} did not pass after 2 confirms`);

  // Guard: "debt added" cannot auto-land without tracked Reworks or Kept on purpose.
  if (latest.verdict === "debt added" && fieldOf(latest.report, "Reworks") === "none" && fieldOf(latest.report, "Kept on purpose") === "none") {
    const okDebt = yield* ask("confirm-debt-added", {
      title: `PR #${ctx.prNumber} verdict is "debt added" with no tracked rework — proceed?`,
      choices: ["Proceed & land anyway", "Stop here (I will track rework first)"],
      data: { prUrl: ctx.prUrl, report: latest.report },
      timeout: "2 days",
    });
    if (Option.isNone(okDebt) || okDebt.value.choice !== "Proceed & land anyway") {
      return yield* stop(`stopped for untracked debt added on PR #${ctx.prNumber}`);
    }
  }

  yield* step(
    "write-verdict-body",
    { returns: Schema.Void },
    Effect.sync(() =>
      writePrVerdictBody(ctx.worktreePath, ctx.prNumber, {
        reviewedSha: latest.headSha,
        signed: latest.reviewer,
        verdict: latest.verdict,
        report: latest.report,
        compound,
        fixesSummary: fixNotes.join("; ") || "none",
      }),
    ),
  );

  let merged = false;
  let landOutput = "autoLand disabled";
  let baseCheckedSha: string | undefined;
  if (ctx.autoLand) {
    for (let attempt = 1; !merged && attempt <= 3; attempt++) {
      const landRes = yield* step(
        `land-${attempt}`,
        { returns: Schema.Struct({ merged: Schema.Boolean, exitCode: Schema.Number, output: Schema.String }) },
        Effect.sync(() => runLandScript(ctx.worktreePath, ctx.prNumber, baseCheckedSha)),
      );
      merged = landRes.merged;
      landOutput = landRes.output;
      if (!merged && landRes.exitCode === 3) {
        const shaMatch = /LAND_BASE_CHECKED=([0-9a-f]{40})/.exec(landRes.output);
        const diffMatch = /git diff (\S+) --/.exec(landRes.output);
        if (shaMatch?.[1] && diffMatch?.[1]) {
          const baseProv = ctx.providers.find((p) => Boolean(p.ranks.junior)) ?? ctx.providers[0]!;
          const baseModel: ModelChoice = {
            instanceId: baseProv.instanceId,
            driver: baseProv.driver,
            model: baseProv.ranks.junior || baseProv.ranks.frontier,
            effort: "medium",
            rank: "junior",
          };
          const baseCheck = yield* agent(`base-review-${attempt}`, {
            project: ctx.project,
            interactionMode: "plan",
            model: toAgentModel(baseModel),
            title: `Base review PR #${ctx.prNumber} (attempt ${attempt})`,
            brief: [
              `Read ${join(SKILL_DIR, "base-review.md")} and follow it for PR #${ctx.prNumber} in ${ctx.worktreePath}.`,
              `Inspect the base diff ${diffMatch[1]} on the PR's files listed below. Do not edit files.`,
              `land.ts output:\n${landRes.output}`,
            ].join("\n\n"),
            returns: Schema.Struct({ clean: Schema.Boolean, summary: Schema.String }),
            timeout: "30 minutes",
          });
          if (baseCheck.value.clean) {
            baseCheckedSha = shaMatch[1];
            continue;
          }
        }
      }
      if (!merged) {
        const why = landRes.exitCode === 3 ? "base changes touch PR files (needs manual check)" : `land exited ${landRes.exitCode}`;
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
    if (!merged) return yield* stop(`PR #${ctx.prNumber} did not merge after 3 attempts`);
  }

  return { merged, verdict: latest.verdict, reviewer: latest.reviewer, compound, landOutput };
}

// ---------------------------------------------------------------------------
// Workflow 1: Full lifecycle (Plan -> Hard Plan Review -> Worktree Build -> Verdict -> Fix/Confirm -> Land)
// ---------------------------------------------------------------------------
workflow(
  "work-on-code",
  {
    version: 1,
    payload: Schema.Struct({
      project: Schema.String,
      goal: Schema.String,
      baseRef: Schema.optional(Schema.String),
      mode: Schema.optional(Schema.Literals(["normal", "fast", "ultrafast"])),
      tier: Schema.optional(Schema.Literals(["small", "standard", "hard"])),
      strictPath: Schema.optional(Schema.Boolean),
      planner: Schema.optional(Schema.String),
      builder: Schema.optional(Schema.String),
      autoLand: Schema.optional(Schema.Boolean),
    }),
  },
  Effect.fn(function* (payload) {
    const mode: Mode = payload.mode ?? "normal";
    const tier: Tier = payload.tier ?? "standard";
    const strictPath = payload.strictPath ?? false;
    const baseRef = payload.baseRef ?? "origin/main";
    const autoLand = payload.autoLand ?? true;

    yield* title(`work-on-code (${tier}/${mode}): ${payload.goal.slice(0, 90)}`);
    yield* tags(["work-on-code", tier, mode]);

    const discovery = yield* step(
      "discover-providers",
      { returns: DiscoverySchema },
      Effect.gen(function* () {
        const last = yield* lastPicksEntry.get;
        return discoverProviders(tier, mode, strictPath, Option.isSome(last) ? last.value : undefined);
      }),
    );
    if (discovery.providers.length === 0) return yield* stop("no enabled T3 providers found");

    const pol = stepPolicy(tier, mode, strictPath);
    const explicitPlanner = payload.planner ? discovery.providers.find((p) => p.instanceId === payload.planner) : undefined;
    const explicitBuilder = payload.builder ? discovery.providers.find((p) => p.instanceId === payload.builder) : undefined;
    let activeMode: Mode = mode;
    let plannerChoice: ModelChoice;
    let builderChoice: ModelChoice;
    let reviewerInstanceId: string | undefined;

    if (explicitPlanner && explicitBuilder) {
      plannerChoice = { instanceId: explicitPlanner.instanceId, driver: explicitPlanner.driver, model: explicitPlanner.ranks[pol.planRank] || explicitPlanner.ranks.frontier, effort: pol.planEffort, rank: pol.planRank };
      builderChoice = { instanceId: explicitBuilder.instanceId, driver: explicitBuilder.driver, model: explicitBuilder.ranks[pol.buildRank] || explicitBuilder.ranks.frontier, effort: pol.buildEffort, rank: pol.buildRank };
      reviewerInstanceId = pickCrossProviderReviewer(discovery.providers, builderChoice.driver, tier, activeMode, strictPath, false).instanceId;
    } else {
      const pick = yield* ask("pick-setup", {
        title: `How should we run "${payload.goal.slice(0, 60)}"? (${discovery.headline})`,
        choices: discovery.options.map((o) => o.label),
        data: {
          goal: payload.goal,
          tier,
          strictPath,
          usageByProvider: discovery.usageSummary,
          propositions: discovery.options.map((o) => ({ option: o.label, why: o.why })),
        },
        timeout: "2 days",
      });
      if (Option.isNone(pick)) return yield* stop("setup selection timed out");
      const chosen = discovery.options.find((o) => o.label === pick.value.choice) ?? discovery.options[0]!;
      activeMode = chosen.mode;
      plannerChoice = chosen.planner;
      builderChoice = chosen.builder;
      reviewerInstanceId = chosen.reviewerInstanceId;
    }

    yield* step(
      "save-last-picks",
      { returns: Schema.Void },
      lastPicksEntry.set({
        mode: activeMode,
        plannerInstanceId: plannerChoice.instanceId,
        builderInstanceId: builderChoice.instanceId,
        reviewerInstanceId: reviewerInstanceId ?? "",
      }),
    );
    yield* tags(["work-on-code", tier, activeMode, `plan:${plannerChoice.instanceId}`, `build:${builderChoice.instanceId}`]);

    const ranPlan = tier !== "small" && activeMode === "normal";
    let planSignature = "skipped";
    let debtPlan = `Tier: ${tier}\nMode: ${activeMode}\nSigned: skipped (no separate plan step)`;
    if (ranPlan) {
      planSignature = signLine(plannerChoice);
      const planRun = yield* agent("plan", {
        project: payload.project,
        interactionMode: "plan",
        model: toAgentModel(plannerChoice),
        title: `Plan: ${payload.goal.slice(0, 70)}`,
        brief: [
          `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
          `Goal: ${payload.goal}`,
          `Tier: ${tier}. Do not edit files. Produce a concise ## Debt plan (Inventory with rg file:line, Shape, State, Deletes, Net lines) ending with:`,
          `Signed: ${planSignature}`,
        ].join("\n\n"),
        returns: Schema.Struct({ debtPlan: Schema.String, summary: Schema.String }),
        timeout: "45 minutes",
      });
      debtPlan = planRun.value.debtPlan;

      if (tier === "hard") {
        const revProv = discovery.providers.find((p) => p.instanceId !== plannerChoice.instanceId && p.ranks.senior) ?? discovery.providers[0]!;
        const planRevChoice: ModelChoice = {
          instanceId: revProv.instanceId,
          driver: revProv.driver,
          model: revProv.ranks[pol.planReviewRank] || revProv.ranks.frontier,
          effort: "medium",
          rank: pol.planReviewRank,
        };
        const planCheck = yield* agent("plan-review", {
          project: payload.project,
          interactionMode: "plan",
          model: toAgentModel(planRevChoice),
          title: `Plan review: ${payload.goal.slice(0, 65)}`,
          brief: [
            `Read ${join(SKILL_DIR, "plan-review.md")} and follow it against this repo.`,
            `Plan to check:\n${debtPlan}`,
          ].join("\n\n"),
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
        `Goal: ${payload.goal}`,
        `Mode: ${activeMode}. Tier: ${tier}.`,
        `Debt plan:\n${debtPlan}`,
        trailerInstruction(builderChoice, "build"),
        "Implement cleanly, run relevant tests, push your branch, and open a PR whose description includes ## Debt plan (with Signed: line). Do NOT run review.ts or merge.",
        "Return prNumber, prUrl, branch, absolute worktreePath (pwd), and summary.",
      ].join("\n\n"),
      returns: Schema.Struct({
        prNumber: Schema.Number,
        prUrl: Schema.String,
        branch: Schema.String,
        worktreePath: Schema.String,
        summary: Schema.String,
      }),
      timeout: "2 hours",
    });

    yield* subject(buildRun.value.prUrl);
    const outcome = yield* runVerdictAndLand({
      project: payload.project,
      prNumber: buildRun.value.prNumber,
      prUrl: buildRun.value.prUrl,
      worktreePath: buildRun.value.worktreePath,
      tier,
      mode: activeMode,
      strictPath,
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
    version: 1,
    payload: Schema.Struct({
      project: Schema.String,
      pr: Schema.Number,
      worktreePath: Schema.String,
      tier: Schema.optional(Schema.Literals(["small", "standard", "hard"])),
      mode: Schema.optional(Schema.Literals(["normal", "fast", "ultrafast"])),
      strictPath: Schema.optional(Schema.Boolean),
      fixer: Schema.optional(Schema.String),
      autoLand: Schema.optional(Schema.Boolean),
    }),
  },
  Effect.fn(function* (payload) {
    const mode: Mode = payload.mode ?? "normal";
    const strictPath = payload.strictPath ?? false;
    const autoLand = payload.autoLand ?? true;

    const prInfo = yield* step(
      "inspect-pr",
      { returns: Schema.Struct({ url: Schema.String, tier: Schema.Literals(["small", "standard", "hard"]) }) },
      Effect.sync(() => {
        const meta = readPrMeta(payload.worktreePath, payload.pr);
        return { url: meta.url, tier: payload.tier ?? meta.tierFromBody ?? "standard" };
      }),
    );
    const tier: Tier = prInfo.tier;

    yield* title(`Review PR #${payload.pr} (${tier}/${mode})`);
    yield* tags(["work-on-code", "review", tier, mode]);
    yield* subject(prInfo.url);

    const discovery = yield* step(
      "discover-providers",
      { returns: DiscoverySchema },
      Effect.gen(function* () {
        const last = yield* lastPicksEntry.get;
        return discoverProviders(tier, mode, strictPath, Option.isSome(last) ? last.value : undefined);
      }),
    );

    const pol = stepPolicy(tier, mode, strictPath);
    const explicit = payload.fixer ? discovery.providers.find((p) => p.instanceId === payload.fixer) : undefined;
    const fixerChoice: ModelChoice | undefined = explicit
      ? { instanceId: explicit.instanceId, driver: explicit.driver, model: explicit.ranks[pol.buildRank] || explicit.ranks.frontier, effort: pol.buildEffort, rank: pol.buildRank }
      : undefined;

    const outcome = yield* runVerdictAndLand({
      project: payload.project,
      prNumber: payload.pr,
      prUrl: prInfo.url,
      worktreePath: payload.worktreePath,
      tier,
      mode,
      strictPath,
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
