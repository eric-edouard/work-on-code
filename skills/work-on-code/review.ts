#!/usr/bin/env bun
// Run a review from the pushed checkout. Only the wrapper writes the verdict status.
// Default (advisory): one single-pass cross-provider review on non-strict PRs (never blocks merge on follow-up fixes).
// Strict (--strict, or repo .work-on-code.json reviewer/strict globs): hard-blocking verdict + up to two confirms.
// Land: a base merge resolved by hand, uses no round (gate.md).
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CODEX_ENV_FLAGS, carries, EFFORTS, gh, isRetargeted, logRun, mergedTree, meets, type Pr, prPolicyOf, proofOf, repoOf, reportVerdict, run } from "./gate";

/** Confirm rounds after a strict full review: with it, at most three review rounds per PR. */
const MAX_CONFIRMS = 2;

const AGY_EFFORT_SUFFIX = new RegExp(`^(.+)-(${EFFORTS.join("|")})$`);
const AGY_READONLY_SETTINGS = JSON.stringify({
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ["write_file(*)", "command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"],
  },
});

function agyEnv() {
  const env: Record<string, string> = { TERM: "dumb" };
  for (const key of ["HOME", "PATH", "USER", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return env;
}

function parseAgyModel(model: string, effort?: string) {
  const match = AGY_EFFORT_SUFFIX.exec(model);
  if (match && effort && effort !== match[2]) {
    throw new Error(`agy model ${model} conflicts with effort ${effort}`);
  }
  const resolvedEffort = effort ?? match?.[2];
  if (!resolvedEffort) {
    throw new Error("agy review needs an explicit effort (or a model slug ending in -low, -medium, -high, -xhigh, or -max)");
  }
  return { effort: resolvedEffort, model: match ? match[1]! : model };
}

type TokenCounts = { input?: number; output?: number; cacheRead?: number };

function extractTokens(u?: Record<string, unknown>): TokenCounts | undefined {
  if (!u || typeof u !== "object") return undefined;
  const num = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : undefined);
  const input = num("input_tokens") ?? num("inputTokens");
  const output = num("output_tokens") ?? num("outputTokens");
  const cacheRead = num("cache_read_input_tokens") ?? num("cacheReadInputTokens");
  return input !== undefined || output !== undefined || cacheRead !== undefined ? { input, output, cacheRead } : undefined;
}

function parseClaudeOutput(output: string) {
  const primaryModels = new Set<string>();
  let result: { is_error?: boolean; modelUsage?: Record<string, unknown>; result?: string; usage?: Record<string, unknown> } | undefined;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: { type?: string; parent_tool_use_id?: unknown; message?: { model?: string } } & typeof result;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed.type === "assistant" && parsed.parent_tool_use_id == null &&
        typeof parsed.message?.model === "string" && parsed.message.model) {
      primaryModels.add(parsed.message.model);
    } else if (parsed.type === "result") {
      result = parsed;
    }
  }
  const usageModels = Object.keys(result?.modelUsage ?? {});
  const usedModel = primaryModels.size === 1
    ? [...primaryModels][0]
    : primaryModels.size === 0 && usageModels.length === 1
      ? usageModels[0]
      : undefined;
  if (!result || result.is_error || typeof result.result !== "string" || !usedModel) {
    throw new Error("cannot identify a single successful Claude review model");
  }
  return { report: result.result, usedModel, tokens: extractTokens(result.usage) };
}

function parseAgyOutput(output: string, requestedEffort?: string) {
  let initModel: string | undefined;
  let result: { error?: string; response?: string; status?: string; usage?: Record<string, unknown> } | undefined;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: { event?: string; init?: { model?: string }; result?: typeof result };
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed.event === "init" && typeof parsed.init?.model === "string") {
      initModel = parsed.init.model;
    } else if (parsed.event === "result" && parsed.result) {
      result = parsed.result;
    }
  }
  if (!result || result.status !== "SUCCESS" || typeof result.response !== "string") {
    throw new Error(`agy review did not succeed: ${result?.error || result?.status || "missing result event"}`);
  }
  const match = initModel ? AGY_EFFORT_SUFFIX.exec(initModel) : null;
  return {
    report: result.response,
    usedEffort: match?.[2] ?? requestedEffort,
    usedModel: match ? match[1] : initModel,
    tokens: extractTokens(result.usage),
  };
}

async function review() {
  const args = process.argv.slice(2);
  const strictFlag = args[2] === "--strict";
  const mode = ["confirm", "land"].includes(args[2] ?? "") ? args[2] : undefined;
  const partial = mode !== undefined; // confirm or land: judges only what changed since a review
  const [checkout, number, cli, model, effort, ...extra] = (partial || strictFlag) ? [...args.slice(0, 2), ...args.slice(3)] : args;
  if (!checkout || !/^\d+$/.test(number ?? "") || !["codex", "claude", "agy"].includes(cli ?? "") ||
      !model || !/^[\w][\w./:[\]-]*$/.test(model) || (effort !== undefined && !EFFORTS.includes(effort)) || extra.length) {
    throw new Error("usage: bun review.ts <checkout> <pr> [--strict|confirm|land] <codex|claude|agy> <model> [effort], started outside the checkout");
  }
  const policyTarget = cli === "agy" ? parseAgyModel(model, effort) : { effort, model };
  const dir = run(checkout, ["git", "rev-parse", "--show-toplevel"]);
  if (!dir) throw new Error("review needs a git checkout");
  // Bun reads bunfig.toml (preloads) from its working directory: a PR must not run code before this check.
  const cwd = realpathSync(process.cwd());
  if (cwd === dir || cwd.startsWith(`${dir}/`)) throw new Error("start review.ts outside the checkout it reviews");
  const view = () => JSON.parse(gh(dir, ["pr", "view", number!, "--json", "url,headRefOid,baseRefOid,baseRefName,body"])) as Pr & { body: string };
  const pr = view();
  // The status is posted after a long run: do not start one GitHub's rate limit would throw away.
  const left = run(dir, ["gh", "api", "rate_limit", "-q", ".resources.core | \"\\(.remaining) \\(.reset)\""])?.split(" ");
  if (left && Number(left[0]) < 50) {
    throw new Error(`GitHub's API limit is nearly used up (${left[0]} calls left); retry after ${new Date(Number(left[1]) * 1000).toTimeString().slice(0, 5)}`);
  }
  const checkHead = () => {
    if (run(dir, ["git", "rev-parse", "HEAD"]) !== pr.headRefOid || run(dir, ["git", "status", "--porcelain", "--untracked-files=all"]) !== "") {
      throw new Error("review needs a clean checkout of the pushed PR head");
    }
  };
  checkHead();
  // The reviewer sees the diff from the merge base: record that as the reviewed base, so landing checks everything after it.
  const mergeBase = run(dir, ["git", "merge-base", pr.baseRefOid, pr.headRefOid]);
  if (!mergeBase) throw new Error("cannot find the merge base; fetch the base before reviewing");
  // Each full report is kept beside the repo's objects (shared by its worktrees), for a confirm review to read.
  const reports = join(resolve(dir, run(dir, ["git", "rev-parse", "--git-common-dir"]) ?? ".git"), "work-on-code");
  const prior = mode === "land" ? undefined : await refuseNeedless(dir, pr, mergeBase, reports, mode, strictFlag);
  const cfg = prPolicyOf(dir, pr);
  const isAdvisory = !partial && !strictFlag && !cfg.isStrict;
  const prompt = mode === "land" ? await landPrompt(dir, pr, policyTarget.model, policyTarget.effort)
    : partial ? await confirmPrompt(dir, pr, mergeBase, reports, policyTarget.model, policyTarget.effort, prior) : await fullPrompt(dir, pr, mergeBase, !isAdvisory, cfg.strictPaths);
  const temp = mkdtempSync(join(tmpdir(), "debt-review-"));
  try {
    const effortFile = join(temp, "effort");
    // Claude exposes applied effort (including a model downgrade) to its Stop hook.
    const stop = { type: "command", command: 'printf %s "$CLAUDE_EFFORT" > "$REVIEW_EFFORT_FILE"' };
    const cmd = cli === "claude"
      ? ["claude", "-p", "--model", model, ...(effort ? ["--effort", effort] : []), "--permission-mode", "plan",
         "--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob", "--output-format", "stream-json", "--verbose",
         "--settings", JSON.stringify({ hooks: { Stop: [{ hooks: [stop] }] } })]
      : cli === "agy"
      ? ["agy", "--input-format", "stream-json", "--output-format", "stream-json", "--sandbox", "--disable-slash-commands",
         "--model", model, ...(effort ? ["--effort", effort] : []), "--settings", AGY_READONLY_SETTINGS]
      : ["codex", "exec", "--model", model, "-s", "read-only", "--ephemeral", "--color", "never",
         ...CODEX_ENV_FLAGS.flatMap(([key, values]) => ["-c", `${key}=${values[0]}`]), "-c", "mcp_servers={}",
         ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []), "-"];
    const stdin = cli === "agy"
      ? Buffer.from(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`)
      : Buffer.from(prompt);
    const proc = Bun.spawnSync(cmd, { cwd: dir, stdin, stdout: "pipe", stderr: "pipe",
      env: cli === "agy" ? agyEnv() : { ...process.env, REVIEW_EFFORT_FILE: effortFile }, maxBuffer: 64 * 1024 * 1024 });
    if (proc.exitCode !== 0) throw new Error(`${cli} review failed (exit ${proc.exitCode}): ${proc.stderr.toString().trim().slice(-500)}`);
    let report = proc.stdout.toString();
    let usedModel: string | undefined;
    let usedEffort: string | undefined;
    let tokens: TokenCounts | undefined;
    if (cli === "claude") {
      ({ report, usedModel, tokens } = parseClaudeOutput(report));
      usedEffort = (await Bun.file(effortFile).text()).trim();
    } else if (cli === "agy") {
      ({ report, usedEffort, usedModel, tokens } = parseAgyOutput(report, effort));
    } else {
      // Read only the startup settings, before any tool or model output.
      const header = proc.stderr.toString().split(/^user\r?$/m, 1)[0]!;
      usedModel = /^model: (\S+)$/m.exec(header)?.[1];
      usedEffort = /^reasoning effort: (\S+)$/m.exec(header)?.[1];
    }
    console.log(report);
    const verdict = reportVerdict(report);
    if (!usedModel || !/^\S+$/.test(usedModel) || !usedEffort || !EFFORTS.includes(usedEffort)) {
      throw new Error("reviewer did not report its effective model and effort");
    }
    checkHead();
    const after = view();
    if (pr.headRefOid !== after.headRefOid || pr.baseRefName !== after.baseRefName || pr.baseRefOid !== after.baseRefOid) {
      throw new Error("PR head or base moved during review; rerun review.ts");
    }
    const statusPrefix = isAdvisory ? "advisory " : mode ? `${mode} ` : "";
    const description = `${statusPrefix}${verdict} | ${usedModel} ${usedEffort} | ${pr.baseRefName}@${mergeBase}`;
    if (description.length > 140) throw new Error("debt-verdict status is over GitHub's 140 characters (base branch name too long)");
    const state = isAdvisory ? "success" : verdict === "rework needed" ? "failure" : "success";
    if (run(dir, ["gh", "api", `repos/${repoOf(pr)}/statuses/${pr.headRefOid}`, "-f", "context=debt-verdict",
      "-f", `state=${state}`, "-f", `description=${description}`]) === null) throw new Error("could not post debt-verdict status");
    // Kept only once posted, so the report a confirm reads is the one the gate trusts.
    if (!partial) {
      mkdirSync(reports, { recursive: true });
      await Bun.write(join(reports, `${pr.headRefOid}.md`), report);
    }
    // One line per posted run, so an audit can time reviews and track bottlenecks across apps.
    logRun({
      event: "review",
      pr: pr.url,
      kind: isAdvisory ? "advisory" : (mode ?? "full"),
      provider: cli,
      model: usedModel,
      effort: usedEffort,
      verdict,
      outcome: "ok",
      seconds: Math.round(performance.now() / 1000),
      ...(tokens ? { tokens } : {}),
    });
    if (state === "failure") process.exitCode = 1;
  } catch (e) {
    logRun({
      event: "review",
      pr: pr.url,
      kind: isAdvisory ? "advisory" : (mode ?? "full"),
      provider: cli,
      model: policyTarget.model,
      effort: policyTarget.effort,
      outcome: "error",
      error: (e as Error).message,
      seconds: Math.round(performance.now() / 1000),
    });
    throw e;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Refuses a review that would judge nothing new: only the base came in (a retargeted PR excepted: the gate wants it
 * reviewed on its new base), or a second full review nobody asked for.
 * Returns the proof it read (undefined when there is none yet: the PR's first full review, or a confirm that will say why). */
async function refuseNeedless(dir: string, pr: Pr, mergeBase: string, reports: string, mode?: string, strictFlag = false) {
  let prior;
  try {
    prior = proofOf(dir, pr);
  } catch {
    return;
  }
  if (!prior) return prior;
  const retargeted = isRetargeted(prior, pr);
  // Allow upgrading an advisory review to a strict blocking review when --strict or strict globs apply.
  const upgradingToStrict = !mode && (strictFlag || prior.isStrict) && prior.full.kind === "advisory";
  if (!retargeted && !upgradingToStrict && prior.reviewed !== pr.headRefOid && carries(dir, prior.reviewed, pr.headRefOid, mergeBase)) {
    throw new Error(`only ${pr.baseRefName} came in since the review of ${prior.reviewed}: nothing to review: land.ts carries the verdict`);
  }
  if (mode || upgradingToStrict || process.env.REVIEW_FULL_AGAIN || retargeted || !meets(prior.policy, prior.full) ||
      !(await Bun.file(join(reports, `${prior.full.reviewed}.md`)).exists())) return prior;
  throw new Error(`a full review already ran on ${prior.full.reviewed}: run review.ts <checkout> <pr> confirm … on the fixes (two at most), then bring what is still Blocking to the user. A new full review only when the user asks, a confirm said Reshaped: yes, or a land review said Base: touches or failed: rerun with REVIEW_FULL_AGAIN=<which one>`);
}

async function fullPrompt(dir: string, pr: Pr & { body: string }, mergeBase: string, isStrict: boolean, strictPaths: string[]) {
  const range = `${mergeBase}..${pr.headRefOid}`;
  const diff = run(dir, ["git", "diff", "--no-ext-diff", "--no-textconv", range]);
  if (diff === null) throw new Error(`cannot read ${range}; fetch the base before reviewing`);
  const plan = pr.body?.split(/^## Debt plan[ \t]*\r?$/m)[1]?.split(/^## /m)[0]?.trim() || "(no plan)";
  const instructions = await Bun.file(join(import.meta.dir, "verdict-review.md")).text();
  const architecture = await Bun.file(join(import.meta.dir, "architecture.md")).text();
  const scopeNote = isStrict
    ? `Review track: STRICT.${strictPaths.length ? ` Matched strict files: ${strictPaths.join(", ")}.` : ""} Only findings affecting strict blast-radius domains (money/payments, auth/trust boundaries, external sends, data loss/migrations/deletes, privacy/security, or the matched strict files) may be marked Blocking; everything else in the PR is Later.`
    : "Review track: ADVISORY (default). Flag real bugs and debt clearly; the builder fixes what matters and merges after checks pass.";
  return `${instructions}\n\n${architecture}\n\n${scopeNote}\n\nDebt plan:\n${plan}\n\nPinned diff ${range}:\n${diff}`;
}

/** The proof a confirm or land review builds on, refused before running when the named model is below the repo policy. */
function partialProof(dir: string, pr: Pr, model: string, effort?: string, proof = proofOf(dir, pr)) {
  if (!proof) throw new Error("a docs-and-data PR needs no review");
  if (!meets(proof.policy, { model, effort: effort ?? "" })) {
    throw new Error(`the repo's reviewer policy needs ${proof.policy!.models.join(" or ")} at ${proof.policy!.effort} or above, named exactly with its effort`);
  }
  return proof;
}

/** The fixes since the nearest full review, from that review merged with the base the head holds (so a base merge is not shown as the PR's; a conflict's resolution is). */
async function confirmPrompt(dir: string, pr: Pr, mergeBase: string, reports: string, model: string, effort?: string, prior?: ReturnType<typeof proofOf>) {
  const proof = partialProof(dir, pr, model, effort, prior);
  if (proof.confirms >= MAX_CONFIRMS) throw new Error(`${MAX_CONFIRMS} confirm rounds already ran after the full review: the loop stops; what is still Blocking is rework needed: split it into a rework PR or ask the user`);
  const fullSha = proof.full.reviewed;
  const report = Bun.file(join(reports, `${fullSha}.md`));
  if (!(await report.exists())) throw new Error(`the full review of ${fullSha} is not on this machine; run a full review`);
  const from = mergedTree(dir, fullSha, mergeBase);
  if (!from) throw new Error(`cannot read ${fullSha}; fetch it first`);
  const diff = run(dir, ["git", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", from, pr.headRefOid]);
  if (diff === null) throw new Error(`cannot read the fixes since ${fullSha}`);
  if (diff === "") throw new Error(`no fixes since ${fullSha}`);
  const instructions = await Bun.file(join(import.meta.dir, "verdict-confirm.md")).text();
  return `${instructions}\n\nEarlier full review of ${fullSha}:\n${await report.text()}\n\nFixes since then:\n${diff}`;
}

/** A base merge resolved by hand: the resolution (head against git's own merge of its parents) and the base changes under the PR's files. */
async function landPrompt(dir: string, pr: Pr, model: string, effort?: string) {
  const proof = partialProof(dir, pr, model, effort);
  const [, ours, theirs, ...more] = run(dir, ["git", "rev-list", "--parents", "-n", "1", pr.headRefOid])?.split(" ") ?? [];
  if (!ours || !theirs || more.length || run(dir, ["git", "merge-base", "--is-ancestor", theirs, pr.baseRefOid]) === null) {
    throw new Error("land reviews a head that merges the base into the PR; merge origin/<base>, commit and push first");
  }
  if (proof.reviewed === pr.headRefOid) throw new Error("this head already has a review: rerun nothing if it passed; after a failed land review, run a full review");
  // Earlier clean base merges carry the review to the commit before this merge, as at landing.
  const held = run(dir, ["git", "merge-base", ours, theirs]);
  if (proof.reviewed !== ours && !(held && carries(dir, proof.reviewed, ours, held))) {
    throw new Error(`the commit before the merge (${ours}) changed more than a clean base merge since its review; run a confirm first`);
  }
  // A land review never reads the earlier report: it must stand on a passing one.
  if (proof.state !== "success") throw new Error("the review before the merge did not pass; fix it with a confirm first");
  const auto = mergedTree(dir, ours, theirs);
  const resolution = auto ? run(dir, ["git", "diff", "--no-ext-diff", "--no-textconv", auto, pr.headRefOid]) : null;
  const files = run(dir, ["git", "diff", "--name-only", "--no-renames", `${proof.full.baseSha}...${ours}`])?.split("\n").filter(Boolean);
  const base = files && run(dir, ["git", "diff", "--no-ext-diff", "--no-textconv", `${proof.full.baseSha}..${theirs}`, "--", ...files]);
  if (resolution === null || base === null || base === undefined) throw new Error("cannot read the merge; fetch the base first");
  const instructions = await Bun.file(join(import.meta.dir, "base-review.md")).text();
  return `${instructions}\n\nResolution (git's merge with conflict markers → the pushed head):\n${resolution || "(none: a clean merge)"}\n\nBase changes under the PR's files:\n${base || "(none)"}`;
}

review().catch(e => { console.error(`review: ${e.message}`); process.exitCode = 1; });
