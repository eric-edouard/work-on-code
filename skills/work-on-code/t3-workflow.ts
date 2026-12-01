// Durable T3 Code workflows for work-on-code.
// Install at ~/.t3/workflows/work-on-code.ts (Settings -> Labs -> Workflows).
// Zero hardcoded models: reads live enabled providers, current models, rates and 24h/7d usage from ~/.t3/userdata.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const { workflow, step, agent, ask, title, tags, subject, stop, store } = T3;

const T3_USERDATA = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata");
const SKILL_DIR = join(homedir(), ".agents", "skills", "work-on-code");
const PICKS_FILE = join(homedir(), ".agents", "work-on-code.json");

type Rank = "frontier" | "senior" | "junior" | "intern";
type Tier = "small" | "standard" | "hard";
type Mode = "normal" | "fast" | "ultrafast";

interface ProviderInfo {
  instanceId: string;
  driver: string;
  displayName: string;
  ranks: Record<Rank, string>;
  tokens24h: number;
  tokens7d: number;
}

interface ModelChoice {
  instanceId: string;
  driver: string;
  model: string;
  effort: string;
  rank: Rank;
}

interface PickOption {
  label: string;
  planner: ModelChoice;
  builder: ModelChoice;
}

const ModelChoiceSchema = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  rank: Schema.Literals(["frontier", "senior", "junior", "intern"]),
});

const LastPicksSchema = Schema.Struct({
  plannerInstanceId: Schema.String,
  builderInstanceId: Schema.String,
});

const lastPicksEntry = store.entry("work-on-code/last-picks", LastPicksSchema);

const DiscoverySchema = Schema.Struct({
  providers: Schema.Array(
    Schema.Struct({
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
    }),
  ),
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      planner: ModelChoiceSchema,
      builder: ModelChoiceSchema,
    }),
  ),
  usageSummary: Schema.Record(Schema.String, Schema.String),
});

const ReviewResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  passed: Schema.Boolean,
  verdict: Schema.String,
  compound: Schema.String,
  report: Schema.String,
  reviewer: Schema.String,
});

const FixReturnSchema = Schema.Struct({
  summary: Schema.String,
});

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

/** Single policy table for ranks and efforts across plan, build, and verdict. */
function stepPolicy(tier: Tier, mode: Mode, strictPath: boolean) {
  const highVerdict = tier === "hard" && mode === "normal" && strictPath;
  return {
    planRank: (tier === "hard" ? "frontier" : tier === "standard" ? "senior" : "junior") as Rank,
    buildRank: (tier === "hard" ? "frontier" : "junior") as Rank,
    verdictRank: (tier === "hard" && mode === "normal" ? "senior" : "junior") as Rank,
    planEffort: tier === "hard" ? "high" : "medium",
    buildEffort: tier === "hard" ? "high" : "medium",
    verdictEffort: mode === "ultrafast" ? "low" : highVerdict ? "high" : "medium",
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

function signLine(choice: ModelChoice): string {
  return `${choice.instanceId}/${choice.model || "default"} (effort: ${choice.effort})`;
}

function trailerInstruction(choice: ModelChoice, stepName: string): string {
  return [
    "Every git commit you create MUST end with these two standard git trailers (blank line before them):",
    `Agent-Model: ${signLine(choice)}`,
    `Agent-Step: ${stepName}`,
  ].join("\n");
}

function discoverProviders(tier: Tier, mode: Mode, strictPath: boolean, lastPicks?: { plannerInstanceId: string; builderInstanceId: string }) {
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

  const options: PickOption[] = [];
  const seen = new Set<string>();
  const pushOpt = (label: string, planner: ModelChoice, builder: ModelChoice) => {
    const key = `${planner.instanceId}/${planner.model}|${builder.instanceId}/${builder.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    options.push({ label, planner, builder });
  };

  const lightest = knownByLoad[0] ?? byLoad[0];
  const second = knownByLoad[1] ?? lightest;
  if (lightest) {
    const recPlanner = makeChoice(lightest, pol.planRank, pol.planEffort);
    const recBuilder = makeChoice(tier === "standard" && second ? second : lightest, pol.buildRank, pol.buildEffort);
    pushOpt(
      `Recommended (${tier}): Plan ${recPlanner.instanceId}/${recPlanner.model || "default"} · Build ${recBuilder.instanceId}/${recBuilder.model || "default"}`,
      recPlanner,
      recBuilder,
    );
  }

  if (lastPicks) {
    const lp = providers.find((p) => p.instanceId === lastPicks.plannerInstanceId);
    const lb = providers.find((p) => p.instanceId === lastPicks.builderInstanceId);
    if (lp && lb) {
      pushOpt(
        `Last used: Plan ${lp.displayName} · Build ${lb.displayName}`,
        makeChoice(lp, pol.planRank, pol.planEffort),
        makeChoice(lb, pol.buildRank, pol.buildEffort),
      );
    }
  }

  for (const p of byLoad) {
    const pc = makeChoice(p, pol.planRank, pol.planEffort);
    const bc = makeChoice(p, pol.buildRank, pol.buildEffort);
    pushOpt(`${p.displayName} (${fmtTokens(p.tokens24h)}/24h · ${bc.model || "default"})`, pc, bc);
  }

  const usageSummary: Record<string, string> = {};
  for (const p of byLoad) {
    usageSummary[p.displayName] = `24h: ${fmtTokens(p.tokens24h)}, 7d: ${fmtTokens(p.tokens7d)} | frontier=${p.ranks.frontier || "default"}, junior=${p.ranks.junior || "default"}`;
  }

  return { providers: byLoad, options, usageSummary };
}

function resolveVerdictCli(
  providers: ProviderInfo[],
  tier: Tier,
  mode: Mode,
  strictPath: boolean,
  isConfirm: boolean,
): { cli: "codex" | "claude"; model: string; effort: string } {
  const picks = readJsonSafe(PICKS_FILE) as Record<string, { cli?: string; as?: Rank }> | null;
  const pol = stepPolicy(tier, mode, strictPath);
  const rank: Rank = isConfirm ? "junior" : pol.verdictRank;
  const pick = picks?.[rank];
  const cli: "codex" | "claude" = pick?.cli === "claude" ? "claude" : "codex";
  const targetRank: Rank = pick?.as ?? rank;
  const driver = cli === "claude" ? "claudeAgent" : "codex";
  const prov = providers.find((p) => p.driver === driver) ?? providers.find((p) => p.driver === "codex" || p.driver === "claudeAgent");
  const model = prov?.ranks[targetRank] || prov?.ranks.frontier || (cli === "codex" ? (readCodexLiveSlugs()[0] ?? "") : "");
  if (!model) throw new Error(`cannot resolve a live ${cli} model for verdict; check T3 model-manifest.json or ${cli} login`);
  return { cli, model, effort: isConfirm ? pol.confirmEffort : pol.verdictEffort };
}

function runReviewScript(args: string[]) {
  try {
    const out = execFileSync("bun", [join(SKILL_DIR, "review.ts"), ...args], {
      cwd: homedir(),
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const verdict = /^Verdict:\s*(.+)$/m.exec(out)?.[1]?.trim() ?? "no debt added";
    const compound = /^Compound:\s*(.+)$/m.exec(out)?.[1]?.trim() ?? "none";
    return { ok: true, passed: verdict !== "rework needed", verdict, compound, report: out.trim() };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim();
    const verdict = /^Verdict:\s*(.+)$/m.exec(out)?.[1]?.trim() ?? "rework needed";
    const compound = /^Compound:\s*(.+)$/m.exec(out)?.[1]?.trim() ?? "none";
    return { ok: false, passed: false, verdict, compound, report: out || err.message || "review failed" };
  }
}

function runLandScript(worktreePath: string, prNumber: number) {
  try {
    const out = execFileSync("bun", [join(SKILL_DIR, "land.ts"), String(prNumber)], {
      cwd: worktreePath,
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { merged: true, output: out.slice(-2000) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return { merged: false, output: `${err.stdout ?? ""}\n${err.stderr ?? err.message ?? "land failed"}`.trim().slice(-2000) };
  }
}

/** Shared durable lifecycle: full verdict -> bounded visible fix + small-fix/confirm -> ask() escalation -> land. */
function* runVerdictAndLand(ctx: {
  project: string;
  prNumber: number;
  prUrl?: string;
  worktreePath: string;
  tier: Tier;
  mode: Mode;
  strictPath: boolean;
  autoLand: boolean;
  providers: ProviderInfo[];
  options: PickOption[];
  usageSummary: Record<string, string>;
  fixerChoice?: ModelChoice;
  existingThreadId?: string;
}) {
  const fullVerdict = yield* step(
    "verdict-full",
    { returns: ReviewResultSchema },
    Effect.sync(() => {
      const rev = resolveVerdictCli(ctx.providers, ctx.tier, ctx.mode, ctx.strictPath, false);
      const res = runReviewScript([ctx.worktreePath, String(ctx.prNumber), rev.cli, rev.model, rev.effort]);
      return { ...res, reviewer: `${rev.cli}/${rev.model} (effort: ${rev.effort})` };
    }),
  );

  let passed = fullVerdict.passed;
  let latestReport = fullVerdict.report;
  let compound = fullVerdict.compound;
  let lastReviewer = fullVerdict.reviewer;
  let fixerChoice = ctx.fixerChoice;
  let fixThreadId = ctx.existingThreadId;

  if (!passed && !fixerChoice) {
    const pick = yield* ask("pick-fixer", {
      title: `PR #${ctx.prNumber} needs fixes — pick fixer provider`,
      choices: ctx.options.map((o) => o.label),
      data: { prUrl: ctx.prUrl, usageByProvider: ctx.usageSummary, report: latestReport },
      timeout: "2 days",
    });
    if (Option.isNone(pick)) return yield* stop("fixer selection timed out");
    fixerChoice = (ctx.options.find((o) => o.label === pick.value.choice) ?? ctx.options[0]!).builder;
  }

  for (let round = 1; !passed && round <= 2; round++) {
    const fixBrief = [
      `Verdict round ${round} returned rework needed (${lastReviewer}) for PR #${ctx.prNumber} in ${ctx.worktreePath}.`,
      "Fix ONLY the Blocking items listed below (never invent unrelated changes). Run tests, commit, and push (so the pre-push check records check-passed).",
      trailerInstruction(fixerChoice!, `fix-${round}`),
      "Do NOT run review.ts, do NOT merge, and NEVER close/reopen the PR.",
      `Complete review report:\n${latestReport}`,
    ].join("\n\n");

    const fixRun = fixThreadId
      ? yield* agent(`fix-${round}`, {
          thread: fixThreadId,
          brief: fixBrief,
          returns: FixReturnSchema,
          timeout: "1 hour",
        })
      : yield* agent(`fix-${round}`, {
          project: ctx.project,
          model: toAgentModel(fixerChoice!),
          runtimeMode: "full-access",
          title: `Fix PR #${ctx.prNumber} (round ${round})`,
          brief: fixBrief,
          returns: FixReturnSchema,
          timeout: "1 hour",
        });
    fixThreadId = fixRun.thread;

    const confirmRes = yield* step(
      `confirm-${round}`,
      { returns: ReviewResultSchema },
      Effect.sync(() => {
        // Let review.ts deterministically decide if small-fix applies (<=40 lines, no new code files, cited file, check-passed, no repo reviewer policy).
        const sf = runReviewScript([ctx.worktreePath, String(ctx.prNumber), "small-fix"]);
        if (sf.passed) return { ...sf, reviewer: "deterministic/small-fix (effort: none)" };
        const rev = resolveVerdictCli(ctx.providers, ctx.tier, ctx.mode, ctx.strictPath, true);
        const res = runReviewScript([ctx.worktreePath, String(ctx.prNumber), "confirm", rev.cli, rev.model, rev.effort]);
        return { ...res, reviewer: `${rev.cli}/${rev.model} (effort: ${rev.effort})` };
      }),
    );

    passed = confirmRes.passed;
    latestReport = confirmRes.report;
    lastReviewer = confirmRes.reviewer;
    if (confirmRes.compound !== "none") compound = confirmRes.compound;

    if (!passed) {
      const decision = yield* ask(`escalate-${round}`, {
        title: `PR #${ctx.prNumber} still needs rework after confirm #${round}`,
        choices: round < 2 ? ["One more targeted fix", "Stop here (I will inspect)"] : ["Stop here (I will inspect)"],
        data: { prUrl: ctx.prUrl, round, reviewer: lastReviewer, fixSummary: fixRun.value.summary, report: latestReport },
        timeout: "2 days",
      });
      if (Option.isNone(decision) || decision.value.choice !== "One more targeted fix") {
        return yield* stop(`stopped at user request after confirm #${round}`);
      }
    }
  }

  if (!passed) return yield* stop(`PR #${ctx.prNumber} did not pass after 2 confirms`);

  const landResult = ctx.autoLand
    ? yield* step(
        "land",
        { returns: Schema.Struct({ merged: Schema.Boolean, output: Schema.String }) },
        Effect.sync(() => runLandScript(ctx.worktreePath, ctx.prNumber)),
      )
    : { merged: false, output: "autoLand disabled" };

  return { merged: landResult.merged, compound, verdict: lastReviewer, landOutput: landResult.output };
}

// ---------------------------------------------------------------------------
// Workflow 1: Full lifecycle (Plan -> Worktree Build -> Verdict -> Fix/Confirm -> Escalate -> Land)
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
    let plannerChoice: ModelChoice;
    let builderChoice: ModelChoice;

    if (explicitPlanner && explicitBuilder) {
      plannerChoice = { instanceId: explicitPlanner.instanceId, driver: explicitPlanner.driver, model: explicitPlanner.ranks[pol.planRank] || explicitPlanner.ranks.frontier, effort: pol.planEffort, rank: pol.planRank };
      builderChoice = { instanceId: explicitBuilder.instanceId, driver: explicitBuilder.driver, model: explicitBuilder.ranks[pol.buildRank] || explicitBuilder.ranks.frontier, effort: pol.buildEffort, rank: pol.buildRank };
    } else {
      const pick = yield* ask("pick-models", {
        title: `Pick provider for ${tier} task (${mode} mode)`,
        choices: discovery.options.map((o) => o.label),
        data: { goal: payload.goal, tier, mode, strictPath, usageByProvider: discovery.usageSummary },
        timeout: "2 days",
      });
      if (Option.isNone(pick)) return yield* stop("model selection timed out");
      const chosen = discovery.options.find((o) => o.label === pick.value.choice) ?? discovery.options[0]!;
      plannerChoice = chosen.planner;
      builderChoice = chosen.builder;
    }

    yield* step(
      "save-last-picks",
      { returns: Schema.Void },
      lastPicksEntry.set({ plannerInstanceId: plannerChoice.instanceId, builderInstanceId: builderChoice.instanceId }),
    );
    yield* tags(["work-on-code", tier, mode, `plan:${plannerChoice.instanceId}`, `build:${builderChoice.instanceId}`]);

    let debtPlan = `Tier: ${tier}\nMode: ${mode}\nSigned: ${signLine(plannerChoice)}`;
    if (tier !== "small" && mode === "normal") {
      const planRun = yield* agent("plan", {
        project: payload.project,
        interactionMode: "plan",
        model: toAgentModel(plannerChoice),
        title: `Plan: ${payload.goal.slice(0, 70)}`,
        brief: [
          `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
          `Goal: ${payload.goal}`,
          `Tier: ${tier}. Do not edit files. Produce a concise ## Debt plan (Inventory with rg file:line, Shape, State, Deletes, Net lines) ending with:`,
          `Signed: ${signLine(plannerChoice)}`,
        ].join("\n\n"),
        returns: Schema.Struct({ debtPlan: Schema.String, summary: Schema.String }),
        timeout: "45 minutes",
      });
      debtPlan = planRun.value.debtPlan;
    }

    const buildRun = yield* agent("build", {
      project: payload.project,
      workspace: { type: "worktree", baseRef, startFromOrigin: true },
      runtimeMode: "full-access",
      model: toAgentModel(builderChoice),
      title: `Build: ${payload.goal.slice(0, 70)}`,
      brief: [
        `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
        `Goal: ${payload.goal}`,
        `Mode: ${mode}. Tier: ${tier}.`,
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
      mode,
      strictPath,
      autoLand,
      providers: discovery.providers,
      options: discovery.options,
      usageSummary: discovery.usageSummary,
      fixerChoice: builderChoice,
      existingThreadId: buildRun.thread,
    });

    return {
      prNumber: buildRun.value.prNumber,
      prUrl: buildRun.value.prUrl,
      ...outcome,
      signatures: { plan: signLine(plannerChoice), build: signLine(builderChoice), verdict: outcome.verdict },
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
    const tier: Tier = payload.tier ?? "standard";
    const mode: Mode = payload.mode ?? "normal";
    const strictPath = payload.strictPath ?? false;
    const autoLand = payload.autoLand ?? true;

    yield* title(`Review PR #${payload.pr} (${tier}/${mode})`);
    yield* tags(["work-on-code", "review", tier, mode]);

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
      worktreePath: payload.worktreePath,
      tier,
      mode,
      strictPath,
      autoLand,
      providers: discovery.providers,
      options: discovery.options,
      usageSummary: discovery.usageSummary,
      fixerChoice,
    });

    return { pr: payload.pr, ...outcome };
  }),
);
