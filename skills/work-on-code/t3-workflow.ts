// Durable 2-track T3 Code workflows for work-on-code (Default advisory vs Strict blast-radius).
// Install at ~/.t3/workflows/work-on-code.ts (Settings -> Labs -> Workflows).
// Zero hardcoded models: discovers live enabled providers, current models, rates and 24h/7d usage from ~/.t3/userdata.

import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { workflow, step, agent, ask, title, tags, subject, stop } = T3;

const T3_USERDATA = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata");
const SKILL_DIR = join(homedir(), ".agents", "skills", "work-on-code");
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
  quotaPercent: Schema.NullOr(Schema.Number),
  tokens24h: Schema.NullOr(Schema.Number),
  tokens7d: Schema.NullOr(Schema.Number),
});

const PickOptionSchema = Schema.Struct({
  label: Schema.String,
  skipPlan: Schema.Boolean,
  main: ModelChoiceSchema,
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

type ProviderInstanceCfg = {
  driver?: string;
  displayName?: string;
  enabled?: boolean;
  config?: { binaryPath?: string; homePath?: string };
};

function resolveHomePath(raw?: string): string {
  if (!raw) return "";
  return raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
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
    const bucket = entry.p === "claude" ? "claudeAgent" : (entry.p ?? "other");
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

function readClaudeHomeTokens(homePath: string): { t24: number; t7d: number } | null {
  const projectsDir = join(homePath, "projects");
  if (!existsSync(projectsDir)) return null;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const weekMs = 7 * dayMs;
  let t24 = 0;
  let t7d = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(p);
      } else if (entry.name.endsWith(".jsonl")) {
        const st = statSync(p);
        if (now - st.mtimeMs > weekMs) continue;
        for (const line of readFileSync(p, "utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line) as { timestamp?: string; message?: { usage?: Record<string, unknown> } };
            const u = j.message?.usage;
            if (!u) continue;
            const ts = j.timestamp ? Date.parse(j.timestamp) : st.mtimeMs;
            if (!Number.isFinite(ts) || now - ts > weekMs) continue;
            const tok =
              (typeof u.input_tokens === "number" ? u.input_tokens : 0) +
              (typeof u.output_tokens === "number" ? u.output_tokens : 0) +
              (typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0) +
              (typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0);
            if (tok > 0) {
              t7d += tok;
              if (now - ts <= dayMs) t24 += tok;
            }
          } catch {}
        }
      }
    }
  };
  try {
    walk(projectsDir);
    return { t24, t7d };
  } catch {
    return null;
  }
}

async function readHttpQuotas(settings: Record<string, unknown> | null): Promise<Map<string, number>> {
  const quotas = new Map<string, number>();
  const sources = (settings?.usageLimitSources ?? {}) as Record<string, { kind?: string; url?: string; enabled?: boolean }>;
  await Promise.all(
    Object.values(sources).map(async (src) => {
      if (!src || src.enabled === false || src.kind !== "http" || !src.url) return;
      try {
        const res = await fetch(src.url, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return;
        const data = (await res.json()) as {
          accounts?: Array<{ id?: string; providerInstanceId?: string; windows?: Array<{ id?: string; label?: string; usedPercent?: number }> }>;
        };
        for (const acct of data.accounts ?? []) {
          const id = acct.providerInstanceId ?? acct.id;
          if (!id || !Array.isArray(acct.windows) || acct.windows.length === 0) continue;
          const primary = acct.windows.filter((w) => !/3p|claude|gpt/i.test(`${w.id ?? ""} ${w.label ?? ""}`));
          const pool = primary.length > 0 ? primary : acct.windows;
          const pcts = pool.map((w) => w.usedPercent).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
          if (pcts.length > 0) quotas.set(id, Math.round(Math.max(...pcts) * 10) / 10);
        }
      } catch {}
    }),
  );
  return quotas;
}

function readCodexQuota(homePath?: string): number | null {
  const root = join(homePath || join(homedir(), ".codex"), "sessions");
  if (!existsSync(root)) return null;
  const recentFiles: Array<{ path: string; mtime: number }> = [];
  const listDesc = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
  try {
    for (const y of listDesc(root).slice(0, 2)) {
      for (const m of listDesc(join(root, y)).slice(0, 2)) {
        for (const d of listDesc(join(root, y, m)).slice(0, 7)) {
          const dayDir = join(root, y, m, d);
          for (const f of readdirSync(dayDir)) {
            if (!f.endsWith(".jsonl")) continue;
            const p = join(dayDir, f);
            recentFiles.push({ path: p, mtime: statSync(p).mtimeMs });
          }
          if (recentFiles.length >= 10) break;
        }
        if (recentFiles.length >= 10) break;
      }
      if (recentFiles.length >= 10) break;
    }
    recentFiles.sort((a, b) => b.mtime - a.mtime);
    for (const { path: file } of recentFiles.slice(0, 5)) {
      const lines = readFileSync(file, "utf8").trim().split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.includes("rate_limits")) continue;
        try {
          const j = JSON.parse(lines[i]!) as {
            rate_limits?: { primary?: { used_percent?: number }; secondary?: { used_percent?: number } };
            payload?: { rate_limits?: { primary?: { used_percent?: number }; secondary?: { used_percent?: number } } };
          };
          const rl = j.payload?.rate_limits ?? j.rate_limits;
          const pcts = [rl?.primary?.used_percent, rl?.secondary?.used_percent].filter(
            (v): v is number => typeof v === "number" && Number.isFinite(v),
          );
          if (pcts.length > 0) return Math.round(Math.max(...pcts) * 10) / 10;
        } catch {}
      }
    }
  } catch {}
  return null;
}

function readAgyLiveSlugs(binaryPath?: string): string[] {
  try {
    const out = execFileSync(binaryPath || "agy", ["models"], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const seen = new Set<string>();
    const slugs: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      const raw = /^([a-z0-9][a-z0-9._-]*)\s/i.exec(line.trim())?.[1];
      if (!raw || !/^gemini-/i.test(raw) || /orchestrator/i.test(raw)) continue;
      const base = raw.replace(/-(xhigh|max|high|medium|low|minimal|none|ultra)$/i, "");
      if (!seen.has(base)) {
        seen.add(base);
        slugs.push(base);
      }
    }
    return slugs;
  } catch {
    return [];
  }
}

function loadScore(p: ProviderInfo): number {
  if (p.quotaPercent !== null) return p.quotaPercent;
  if (p.tokens24h !== null) return Math.min(95, 50 + Math.round((p.tokens24h / 10_000_000) * 10));
  return 85;
}

function formatLoad(p: ProviderInfo): string {
  const parts: string[] = [];
  if (p.quotaPercent !== null) parts.push(`${p.quotaPercent}% quota`);
  if (p.tokens24h !== null) parts.push(`24h: ${fmtTokens(p.tokens24h)}`);
  if (p.tokens7d !== null) parts.push(`7d: ${fmtTokens(p.tokens7d)}`);
  if (p.quotaPercent === null) parts.push(parts.length > 0 ? "quota % unknown" : "usage unknown");
  return parts.join(", ");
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
  // Sub-$1/M-output nano models (e.g. Luna/Haiku tier) stay at intern; never promote them to junior build/review.
  const coding = ordered.filter((slug) => {
    const c = costOf(slug);
    return c === null || c >= 1e-6;
  });
  const main = coding.length > 0 ? coding : ordered;
  const intern = ordered[ordered.length - 1]!;

  if (main.length === 1) return { frontier: main[0]!, senior: main[0]!, junior: main[0]!, intern };
  if (main.length === 2) return { frontier: main[0]!, senior: main[1]!, junior: main[1]!, intern };
  return { frontier: main[0]!, senior: main[1]!, junior: main[2]!, intern };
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

function runtimeModeFor(_choice: ModelChoice): "full-access" {
  // Full-access lets worktree builders (including Codex) run tests, commit, and push themselves.
  return "full-access";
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
  const rawModel = chosen.ranks[rank] || chosen.ranks.senior || chosen.ranks.frontier;
  const model = cli === "agy" ? rawModel.replace(/-(xhigh|max|high|medium|low|minimal|none|ultra)$/i, "") : rawModel;
  return { instanceId: chosen.instanceId, cli, model, effort: defaultEffort };
}

function reviewerEnvFor(instanceId: string): Record<string, string | undefined> | undefined {
  const settings = readJsonSafe(join(T3_USERDATA, "settings.json"));
  const cfg = ((settings?.providerInstances ?? {}) as Record<string, ProviderInstanceCfg>)[instanceId];
  const driver = cfg?.driver ?? instanceId;
  if (driver !== "claudeAgent") return undefined;
  const home = resolveHomePath(cfg?.config?.homePath);
  if (home && existsSync(home)) return { CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: undefined };
  return { ANTHROPIC_API_KEY: undefined };
}

async function discoverProviders(strict: boolean) {
  const settings = readJsonSafe(join(T3_USERDATA, "settings.json"));
  const manifestWrap = readJsonSafe(join(T3_USERDATA, "model-manifest.json"));
  const manifest = (manifestWrap?.manifest ?? {}) as {
    currentModels?: Record<string, string[]>;
    providers?: Record<string, { models?: Array<{ slug?: string; status?: string }> }>;
  };
  const ratesDoc = ((readJsonSafe(join(T3_USERDATA, "usage-model-rates.json"))?.document ?? {}) as Record<string, Record<string, unknown>>);
  const tokenBuckets = readUsageByBucket();
  const httpQuotas = await readHttpQuotas(settings);
  const codexLive = readCodexLiveSlugs();
  const rawInstances = (settings?.providerInstances ?? {}) as Record<string, ProviderInstanceCfg>;

  const providers: ProviderInfo[] = [];
  for (const [instanceId, cfg] of Object.entries(rawInstances)) {
    if (!cfg || cfg.enabled === false) continue;
    const driver = cfg.driver ?? instanceId;
    const manifestModels = (manifest.providers?.[driver]?.models ?? [])
      .filter((m) => m.status === "current" && typeof m.slug === "string")
      .map((m) => m.slug!);
    const manifestCurrent = (manifest.currentModels?.[driver] ?? []).filter((s) => manifestModels.length === 0 || manifestModels.includes(s));
    const useCodexLive = driver === "codex" && codexLive.length > 0;
    const agyLive = driver === "antigravity" ? readAgyLiveSlugs(cfg.config?.binaryPath) : [];
    const slugs = useCodexLive
      ? codexLive
      : agyLive.length > 0
        ? agyLive
        : manifestCurrent.length > 0
          ? manifestCurrent
          : manifestModels;
    const ranks = rankModels(slugs, ratesDoc, useCodexLive);
    const home = resolveHomePath(cfg.config?.homePath);
    const quotaPercent =
      httpQuotas.get(instanceId) ??
      (instanceId === driver ? httpQuotas.get(driver) : undefined) ??
      (driver === "codex" ? readCodexQuota(home || undefined) : null) ??
      null;
    const tokenEntry =
      driver === "claudeAgent" && home
        ? readClaudeHomeTokens(home)
        : (tokenBuckets.get(instanceId) ?? (instanceId === driver ? tokenBuckets.get(driver) : undefined) ?? null);
    providers.push({
      instanceId,
      driver,
      displayName: cfg.displayName ?? instanceId,
      ranks,
      quotaPercent,
      tokens24h: tokenEntry?.t24 ?? null,
      tokens7d: tokenEntry?.t7d ?? null,
    });
  }

  const byLoad = [...providers].sort(
    (a, b) =>
      Number(!a.ranks.frontier) - Number(!b.ranks.frontier) ||
      loadScore(a) - loadScore(b) ||
      (a.tokens7d ?? Number.MAX_SAFE_INTEGER) - (b.tokens7d ?? Number.MAX_SAFE_INTEGER),
  );
  const knownByLoad = byLoad.filter((p) => Boolean(p.ranks.frontier));
  const makeChoice = (p: ProviderInfo, rank: Rank, effort: string): ModelChoice => ({
    instanceId: p.instanceId,
    driver: p.driver,
    model: p.ranks[rank] || p.ranks.frontier,
    effort,
    rank,
  });

  const fresh = knownByLoad
    .filter((p) => p.quotaPercent !== null && p.quotaPercent < 50)
    .map((p) => `${p.displayName} (${p.quotaPercent}%)`);
  const loaded = knownByLoad
    .filter((p) => p.quotaPercent === null || p.quotaPercent >= 50)
    .map((p) => `${p.displayName} (${formatLoad(p)})`);
  const headline = [fresh.length ? `Fresh: ${fresh.join(", ")}` : "", loaded.length ? `Other: ${loaded.join(", ")}` : ""]
    .filter(Boolean)
    .join(" · ") || "Usage ready";

  const options: PickOption[] = [];
  const lightest = knownByLoad[0] ?? byLoad[0];
  const second = knownByLoad[1] ?? lightest;
  if (lightest && second) {
    // Proposition 1: Balanced (Recommended) — one warm senior thread (frontier on strict) + fresh cross-provider review
    const p1Main = makeChoice(lightest, strict ? "frontier" : "senior", strict ? "high" : "medium");
    const p1Rev = pickCrossProviderReviewer(byLoad, p1Main.driver, strict, false);
    options.push({
      label: `1. Balanced (Recommended) — ${lightest.displayName} (${p1Main.model}), Review ${p1Rev.instanceId}/${p1Rev.model}`,
      skipPlan: !strict,
      main: p1Main,
      reviewerInstanceId: p1Rev.instanceId,
      why: strict
        ? "Strict track: one warm frontier worktree thread (plan -> plan-review -> build -> fix) + blocking cross-provider verdict."
        : "Default track: one warm senior worktree thread (1-line plan + build + fix) + 1 advisory cross-provider review.",
    });

    // Proposition 2: Fast & Light — junior (e.g. Hydrogen) on lightest fresh subscription + fresh cross-provider review
    const fastProv = loadScore(second) <= loadScore(lightest) ? second : lightest;
    const p2Main = makeChoice(fastProv, strict ? "frontier" : "junior", strict ? "high" : "medium");
    const p2Rev = pickCrossProviderReviewer(byLoad, p2Main.driver, strict, false);
    options.push({
      label: strict
        ? `2. Alternate Fresh Provider — ${fastProv.displayName} (${p2Main.model}), Review ${p2Rev.instanceId}/${p2Rev.model}`
        : `2. Fast & Light — ${fastProv.displayName} (${p2Main.model}), Advisory review ${p2Rev.instanceId}/${p2Rev.model}`,
      skipPlan: !strict,
      main: p2Main,
      reviewerInstanceId: p2Rev.instanceId,
      why: strict
        ? "Uses your alternate fresh subscription with full strict-track rigor."
        : "Fastest & cheapest: one warm junior thread + 1 advisory cross-provider check.",
    });

    // Proposition 3: Careful / Max Quality — one warm frontier thread with explicit plan turn + cross-provider review
    const p3Main = makeChoice(lightest, "frontier", "high");
    const p3Rev = pickCrossProviderReviewer(byLoad, p3Main.driver, strict, false);
    options.push({
      label: `3. Careful / Max Quality — ${lightest.displayName} (${p3Main.model}), Review ${p3Rev.instanceId}/${p3Rev.model}`,
      skipPlan: false,
      main: p3Main,
      reviewerInstanceId: p3Rev.instanceId,
      why: "One warm frontier worktree thread (explicit plan turn -> build -> fix) + cross-provider review.",
    });
  }

  const usageSummary: Record<string, string> = {};
  for (const p of byLoad) {
    usageSummary[p.displayName] = `${formatLoad(p)} | frontier=${p.ranks.frontier || "default"}, senior=${p.ranks.senior || "default"}, junior=${p.ranks.junior || "default"}, intern=${p.ranks.intern || "default"}`;
  }
  return { providers: byLoad, options, usageSummary, headline };
}

function logWorkflowRun(entry: Record<string, unknown>) {
  try {
    mkdirSync(join(homedir(), ".agents"), { recursive: true });
    appendFileSync(RUNS_LOG, "", { mode: 0o600 });
    chmodSync(RUNS_LOG, 0o600);
    appendFileSync(RUNS_LOG, `${JSON.stringify({ at: new Date().toISOString(), app: "t3", event: "workflow", ...entry })}\n`);
  } catch {}
}

function readLatestPostedRun(prUrl: string, fallbackReviewer: string): { reviewer: string; kind?: string } {
  try {
    if (!existsSync(RUNS_LOG)) return { reviewer: fallbackReviewer };
    const lines = readFileSync(RUNS_LOG, "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const row = JSON.parse(lines[i]!) as { event?: string; outcome?: string; pr?: string; kind?: string; provider?: string; model?: string; effort?: string };
      if (row.pr === prUrl && row.model && (row.event === undefined || row.event === "review") && row.outcome !== "error") {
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
  const env: Record<string, string | undefined> = { ...process.env, WOC_APP: "t3", ...extraEnv };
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
      env: { ...process.env, WOC_APP: "t3", LAND_DIR: worktreePath, ...(baseCheckedSha ? { LAND_BASE_CHECKED: baseCheckedSha } : {}) },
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
    fixerChoice = (ctx.options.find((o) => o.label === pick.value.choice) ?? ctx.options[0]!).main;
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
        const baseRank: Rank = ctx.strict ? "junior" : "intern";
        const baseProv = ctx.providers.find((p) => Boolean(p.ranks[baseRank])) ?? ctx.providers[0]!;
        const baseCheck = yield* agent(`base-review-${attempt}`, {
          project: ctx.project,
          interactionMode: "plan",
          model: toAgentModel({ instanceId: baseProv.instanceId, driver: baseProv.driver, model: baseProv.ranks[baseRank] || baseProv.ranks.junior || baseProv.ranks.frontier, effort: "medium", rank: baseRank }),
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

  yield* step(
    "log-workflow",
    { returns: Schema.Void },
    Effect.sync(() =>
      logWorkflowRun({
        pr: ctx.prUrl,
        track: fullVerdict.advisory ? "default" : "strict",
        builder: ctx.fixerChoice ? `${ctx.fixerChoice.instanceId}/${ctx.fixerChoice.model}` : "external",
        reviewer: latest.reviewer,
        verdict: latest.verdict,
        reworkRounds: fixNotes.length,
        outcome: merged ? "merged" : ctx.autoLand ? "unmerged" : "reviewed",
      }),
    ),
  );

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
      Effect.promise(() => discoverProviders(strict)),
    );
    if (discovery.providers.length === 0) return yield* stop("no enabled T3 providers found");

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
    const skipPlan = strict ? false : chosen.skipPlan;
    const mainChoice = chosen.main;
    const reviewerInstanceId = chosen.reviewerInstanceId;
    yield* tags(["work-on-code", track, `main:${mainChoice.instanceId}`]);

    // Single-thread-first: one warm worktree thread owns read -> plan -> build -> fix (zero cold re-reads).
    let planSignature = "skipped";
    let debtPlan = `Track: ${track}\nSigned: ${signLine(mainChoice)}`;
    let warmThreadId: string | undefined;
    if (!skipPlan) {
      planSignature = signLine(mainChoice);
      const planRun = yield* agent("plan", {
        project: payload.project,
        workspace: { type: "worktree", baseRef, startFromOrigin: true },
        runtimeMode: runtimeModeFor(mainChoice),
        model: toAgentModel(mainChoice),
        title: `${payload.goal.slice(0, 75)}`,
        brief: [
          `Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`,
          `Goal: ${payload.goal}. Track: ${track}.`,
          `Do NOT edit files yet. Inspect the codebase and produce a concise ## Debt plan ending with:\nSigned: ${planSignature}`,
        ].join("\n\n"),
        returns: Schema.Struct({ debtPlan: Schema.String, summary: Schema.String }),
        timeout: "45 minutes",
      });
      warmThreadId = planRun.thread;
      debtPlan = planRun.value.debtPlan;

      if (strict) {
        const revProv = discovery.providers.find((p) => p.instanceId !== mainChoice.instanceId && p.ranks.senior) ?? discovery.providers[0]!;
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

    const buildBrief = [
      ...(warmThreadId ? [] : [`Read ${join(SKILL_DIR, "SKILL.md")} and the repo's AGENTS.md.`, `Goal: ${payload.goal}. Track: ${track}.`]),
      `Debt plan:\n${debtPlan}`,
      trailerInstruction(mainChoice, "build"),
      "Implement cleanly, run relevant tests, push your branch, and open a PR whose description includes ## Debt plan (with Signed: line). Do NOT run review.ts or merge.",
      "Return prNumber, prUrl, branch, absolute worktreePath (pwd), and summary.",
    ].join("\n\n");
    const buildSchema = Schema.Struct({ prNumber: Schema.Number, prUrl: Schema.String, branch: Schema.String, worktreePath: Schema.String, summary: Schema.String });
    const buildRun = warmThreadId
      ? yield* agent("build", { thread: warmThreadId, brief: buildBrief, returns: buildSchema, timeout: "2 hours" })
      : yield* agent("build", {
          project: payload.project,
          workspace: { type: "worktree", baseRef, startFromOrigin: true },
          runtimeMode: runtimeModeFor(mainChoice),
          model: toAgentModel(mainChoice),
          title: `${payload.goal.slice(0, 75)}`,
          brief: buildBrief,
          returns: buildSchema,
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
      builderDriver: mainChoice.driver,
      reviewerInstanceId,
      fixerChoice: mainChoice,
      existingThreadId: buildRun.thread,
    });

    return {
      prNumber: buildRun.value.prNumber,
      prUrl: buildRun.value.prUrl,
      ...outcome,
      signatures: { plan: planSignature, build: signLine(mainChoice), reviewer: outcome.reviewer },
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
      Effect.promise(() => discoverProviders(strict)),
    );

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
      builderDriver: "",
    });

    return { pr: payload.pr, prUrl: prInfo.url, ...outcome };
  }),
);
