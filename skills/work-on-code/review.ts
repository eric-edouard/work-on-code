#!/usr/bin/env bun
// Run a review from the pushed checkout. Only the wrapper writes the verdict status.
// Full: the PR's whole diff. Confirm: only the fixes since the nearest full review, at most two confirms.
// Land: a base merge resolved by hand, uses no round (gate.md).
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CODEX_ENV_FLAGS, carries, EFFORTS, gh, isData, isRetargeted, mergedTree, meets, type Pr, proofOf, repoOf, reportVerdict, run } from "./gate";

/** Confirm rounds after a full review: with it, at most three review rounds per PR. */
const MAX_CONFIRMS = 2;
const DEFAULT_SMALL_FIX_MAX_LINES = 40;
const SMALL_FIX_MODEL = "small-fix";

async function review() {
  const args = process.argv.slice(2);
  const mode = ["confirm", "land", "small-fix"].includes(args[2] ?? "") ? args[2] : undefined;
  const partial = mode !== undefined; // confirm, land, or small-fix: judges only what changed since a review
  const [checkout, number, cli, model, effort, ...extra] = partial ? [...args.slice(0, 2), ...args.slice(3)] : args;
  const smallFix = mode === "small-fix";
  if (!checkout || !/^\d+$/.test(number ?? "") ||
      (smallFix ? Boolean(cli || model || effort || extra.length)
        : !["codex", "claude"].includes(cli ?? "") || !model || !/^[\w][\w./:[\]-]*$/.test(model) || (effort !== undefined && !EFFORTS.includes(effort)) || extra.length)) {
    throw new Error("usage: bun review.ts <checkout> <pr> [small-fix | [confirm|land] <codex|claude> <model> [effort]], started outside the checkout");
  }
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
  const prior = mode === "land" ? undefined : await refuseNeedless(dir, pr, mergeBase, reports, mode);
  if (smallFix) {
    const summary = await verifySmallFix(dir, pr, mergeBase, reports, prior);
    console.log(summary);
    postVerdict(dir, pr, view, checkHead, "confirm", "no debt added", "deterministic", SMALL_FIX_MODEL, "none", mergeBase);
    return;
  }
  const prompt = mode === "land" ? await landPrompt(dir, pr, model!, effort)
    : partial ? await confirmPrompt(dir, pr, mergeBase, reports, model!, effort, prior) : await fullPrompt(dir, pr, mergeBase);
  const temp = mkdtempSync(join(tmpdir(), "debt-review-"));
  try {
    const effortFile = join(temp, "effort");
    // Claude exposes applied effort (including a model downgrade) to its Stop hook.
    const stop = { type: "command", command: 'printf %s "$CLAUDE_EFFORT" > "$REVIEW_EFFORT_FILE"' };
    const cmd = cli === "claude"
      ? ["claude", "-p", "--model", model, ...(effort ? ["--effort", effort] : []), "--permission-mode", "plan",
         "--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob", "--output-format", "json",
         "--settings", JSON.stringify({ hooks: { Stop: [{ hooks: [stop] }] } })]
      : ["codex", "exec", "--model", model, "-s", "read-only", "--ephemeral", "--color", "never",
         ...CODEX_ENV_FLAGS.flatMap(([key, values]) => ["-c", `${key}=${values[0]}`]), "-c", "mcp_servers={}",
         ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []), "-"];
    const childEnv: Record<string, string | undefined> = { ...process.env, REVIEW_EFFORT_FILE: effortFile };
    // Let claude -p use the local subscription login instead of colliding with an ambient ANTHROPIC_API_KEY.
    if (cli === "claude" && process.env.REVIEW_USE_API_KEY !== "1") delete childEnv.ANTHROPIC_API_KEY;
    const proc = Bun.spawnSync(cmd, { cwd: dir, stdin: Buffer.from(prompt), stdout: "pipe", stderr: "pipe",
      env: childEnv, maxBuffer: 64 * 1024 * 1024 });
    if (proc.exitCode !== 0) throw new Error(`${cli} review failed (exit ${proc.exitCode}): ${proc.stderr.toString().trim().slice(-500)}`);
    let report = proc.stdout.toString();
    let usedModel: string | undefined;
    let usedEffort: string | undefined;
    if (cli === "claude") {
      const result = JSON.parse(report);
      const models = Object.keys(result.modelUsage ?? {});
      if (result.is_error || models.length !== 1) throw new Error("cannot identify a single successful Claude review model");
      [usedModel] = models;
      usedEffort = (await Bun.file(effortFile).text()).trim();
      report = result.result;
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
    const state = postVerdict(dir, pr, view, checkHead, mode, verdict, cli!, usedModel, usedEffort, mergeBase);
    // Kept only once posted, so the report a confirm reads is the one the gate trusts.
    if (!partial) {
      mkdirSync(reports, { recursive: true });
      await Bun.write(join(reports, `${pr.headRefOid}.md`), report);
    }
    if (state === "failure") process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function postVerdict(
  dir: string,
  pr: Pr,
  view: () => Pr,
  checkHead: () => void,
  mode: string | undefined,
  verdict: string,
  provider: string,
  usedModel: string,
  usedEffort: string,
  mergeBase: string,
) {
  checkHead();
  const after = view();
  if (pr.headRefOid !== after.headRefOid || pr.baseRefName !== after.baseRefName || pr.baseRefOid !== after.baseRefOid) {
    throw new Error("PR head or base moved during review; rerun review.ts");
  }
  const description = `${mode ? `${mode} ` : ""}${verdict} | ${usedModel} ${usedEffort} | ${pr.baseRefName}@${mergeBase}`;
  if (description.length > 140) throw new Error("debt-verdict status is over GitHub's 140 characters (base branch name too long)");
  const state = verdict === "rework needed" ? "failure" : "success";
  if (run(dir, ["gh", "api", `repos/${repoOf(pr)}/statuses/${pr.headRefOid}`, "-f", "context=debt-verdict",
    "-f", `state=${state}`, "-f", `description=${description}`]) === null) throw new Error("could not post debt-verdict status");
  logRun(pr.url, usedModel === SMALL_FIX_MODEL ? "small-fix" : (mode ?? "full"), provider, usedModel, usedEffort);
  return state;
}

function logRun(prUrl: string, kind: string, provider: string, model: string, effort: string) {
  try {
    const log = join(homedir(), ".agents", "work-on-code-runs.jsonl");
    mkdirSync(join(homedir(), ".agents"), { recursive: true });
    // Private PR URLs: owner-only before anything is written, whoever created the file.
    appendFileSync(log, "", { mode: 0o600 });
    chmodSync(log, 0o600);
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(),
      pr: prUrl, kind, provider, model, effort, seconds: Math.round(performance.now() / 1000) })}\n`);
  } catch {} // best effort: the verdict is already posted and kept
}

/** Deterministic zero-LLM confirm for a small, tested fix when no explicit repo reviewer policy requires a model confirm. */
async function verifySmallFix(dir: string, pr: Pr, mergeBase: string, reports: string, prior?: ReturnType<typeof proofOf>) {
  const proof = prior ?? proofOf(dir, pr);
  if (!proof) throw new Error("a docs-and-data PR needs no review");
  if (isRetargeted(proof, pr)) throw new Error("the PR was retargeted; run a full review");
  if (proof.policy) {
    throw new Error(`the repo's reviewer policy requires ${proof.policy.models.join(" or ")} at ${proof.policy.effort}+: run review.ts confirm`);
  }
  if (proof.state !== "failure") {
    throw new Error("the latest review already passed; no small-fix confirm is needed");
  }
  if (proof.reviewed === pr.headRefOid) {
    throw new Error(`HEAD (${pr.headRefOid.slice(0, 8)}) already has a failed review; push a new fix commit first`);
  }
  if (proof.confirms >= MAX_CONFIRMS) {
    throw new Error(`${MAX_CONFIRMS} confirm rounds already ran after the full review: the loop stops; escalate to the user instead of reopening the PR`);
  }
  const fullSha = proof.full.reviewed;
  const fullReportFile = Bun.file(join(reports, `${fullSha}.md`));
  if (!(await fullReportFile.exists())) {
    throw new Error(`the full review report of ${fullSha} is missing on this machine; run review.ts confirm`);
  }
  const fullReport = (await fullReportFile.text()).trim();
  if (!fullReport) throw new Error(`the full review report of ${fullSha} is empty; run review.ts confirm`);

  // Require a real code change since the latest failed review (prevents re-clearing an unchanged failed confirm).
  const sinceLatest = mergedTree(dir, proof.reviewed, mergeBase);
  if (!sinceLatest) throw new Error(`cannot read ${proof.reviewed}; fetch it first`);
  const latestChanged = run(dir, ["git", "diff", "--name-only", "--no-renames", sinceLatest, pr.headRefOid]);
  if (!latestChanged || !latestChanged.split("\n").filter(Boolean).some((p) => !isData(p))) {
    throw new Error(`no new code changes since the failed review at ${proof.reviewed.slice(0, 8)}`);
  }

  // Measure the cumulative fix since the full review against the fixed 40-line cap.
  const from = mergedTree(dir, fullSha, mergeBase);
  if (!from) throw new Error(`cannot read ${fullSha}; fetch it first`);
  const nameStatus = run(dir, ["git", "diff", "--name-status", "--no-renames", from, pr.headRefOid]);
  const numstat = run(dir, ["git", "diff", "--numstat", "--no-renames", from, pr.headRefOid]);
  if (nameStatus === null || numstat === null) throw new Error(`cannot read the fixes since ${fullSha}`);
  if (nameStatus === "") throw new Error(`no fixes since ${fullSha}`);
  const changedCodeFiles: string[] = [];
  const addedCode: string[] = [];
  for (const line of nameStatus.split("\n").filter(Boolean)) {
    const [st, path] = line.split("\t");
    if (!path || isData(path)) continue;
    changedCodeFiles.push(path);
    if (st === "A") addedCode.push(path);
  }
  if (addedCode.length) throw new Error(`small-fix refuses newly added code files (${addedCode.join(", ")}): run review.ts confirm`);
  if (changedCodeFiles.length === 0 || !changedCodeFiles.some((p) => fullReport.includes(p))) {
    throw new Error(`fix touches no exact file path named in the full review report (${changedCodeFiles.join(", ")}): run review.ts confirm`);
  }
  let changedLines = 0;
  for (const line of numstat.split("\n").filter(Boolean)) {
    const [a = "0", d = "0", path = ""] = line.split("\t");
    if (isData(path)) continue;
    if (a === "-" || d === "-") throw new Error(`small-fix refuses binary code change (${path}): run review.ts confirm`);
    changedLines += Number(a) + Number(d);
  }
  if (changedLines > DEFAULT_SMALL_FIX_MAX_LINES) {
    throw new Error(`fix diff is ${changedLines} changed code lines (limit ${DEFAULT_SMALL_FIX_MAX_LINES}): run review.ts confirm`);
  }
  const gitDir = resolve(dir, run(dir, ["git", "rev-parse", "--git-dir"]) ?? ".git");
  const headTree = run(dir, ["git", "rev-parse", "HEAD^{tree}"]);
  const passedFile = Bun.file(join(gitDir, "check-passed"));
  const passedTree = (await passedFile.exists()) ? (await passedFile.text()).trim() : "";
  if (!headTree || passedTree !== headTree) {
    throw new Error("small-fix requires a passing check bound to HEAD^{tree} (pre-push check records check-passed)");
  }
  return `small-fix verified (${changedLines}/${DEFAULT_SMALL_FIX_MAX_LINES} changed code lines since ${fullSha.slice(0, 8)}, checks passed)\nVerdict: no debt added`;
}

/** Refuses a review that would judge nothing new: only the base came in (a retargeted PR excepted: the gate wants it
 * reviewed on its new base), or a second full review nobody asked for.
 * Returns the proof it read (undefined when there is none yet: the PR's first full review, or a confirm that will say why). */
async function refuseNeedless(dir: string, pr: Pr, mergeBase: string, reports: string, mode?: string) {
  let prior;
  try {
    prior = proofOf(dir, pr);
  } catch {
    return;
  }
  if (!prior) return prior;
  const retargeted = isRetargeted(prior, pr);
  if (!retargeted && prior.reviewed !== pr.headRefOid && carries(dir, prior.reviewed, pr.headRefOid, mergeBase)) {
    throw new Error(`only ${pr.baseRefName} came in since the review of ${prior.reviewed}: nothing to review: land.ts carries the verdict`);
  }
  // A full review below the policy, or whose report is not on this machine (a confirm needs it), may be redone.
  if (mode || process.env.REVIEW_FULL_AGAIN || retargeted || !meets(prior.policy, prior.full) ||
      !(await Bun.file(join(reports, `${prior.full.reviewed}.md`)).exists())) return prior;
  throw new Error(`a full review already ran on ${prior.full.reviewed}: run review.ts <checkout> <pr> confirm … on the fixes (two at most), then bring what is still Blocking to the user. A new full review only when the user asks, a confirm said Reshaped: yes, or a land review said Base: touches or failed: rerun with REVIEW_FULL_AGAIN=<which one>`);
}

async function fullPrompt(dir: string, pr: Pr & { body: string }, mergeBase: string) {
  const range = `${mergeBase}..${pr.headRefOid}`;
  const diff = run(dir, ["git", "diff", "--no-ext-diff", "--no-textconv", range]);
  if (diff === null) throw new Error(`cannot read ${range}; fetch the base before reviewing`);
  const plan = pr.body?.split(/^## Debt plan[ \t]*\r?$/m)[1]?.split(/^## /m)[0]?.trim() || "(no plan)";
  const instructions = await Bun.file(join(import.meta.dir, "verdict-review.md")).text();
  const architecture = await Bun.file(join(import.meta.dir, "architecture.md")).text();
  return `${instructions}\n\n${architecture}\n\nDebt plan:\n${plan}\n\nPinned diff ${range}:\n${diff}`;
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
