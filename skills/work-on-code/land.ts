#!/usr/bin/env bun
// Lands one PR with no model (work-on-code, verdict step 6). Run it in the background from the PR's checkout:
//   bun land.ts <pr number> [area...]
// Takes the landing lock, merges origin/<base> once, pushes (the repo's pre-push check runs), applies the gate's
// verdict rule to the pushed head, merges, drops the lock. Exit 0 merged; 1 refused or failed (why on stderr); 3 the
// base changed the PR's own files since its review: run the base-review.md on the diff it names, then
// run again with LAND_BASE_CHECKED=<the sha it printed> (a later base change asks again). LAND_METHOD: merge (default),
// squash or rebase.
import { join } from "node:path";
import { gh, logRun, PR_FIELDS, type Pr, proofOf, run, verdictOf } from "./gate";

const [pr, ...areas] = process.argv.slice(2);
const dir = process.env.LAND_DIR || process.cwd();
let prUrl = pr ?? "";
function fail(why: string, code = 1, outcome: "failed" | "conflict" | "base_changed" = "failed"): never {
  logRun({ event: "land", pr: prUrl, outcome, why, seconds: Math.round(performance.now() / 1000) });
  console.error(`land: ${why}`);
  process.exit(code);
}
/** Runs a command with its output shown; true when it succeeded. */
const shown = (cmd: string[], env?: Record<string, string>) =>
  Bun.spawnSync(cmd, { cwd: dir, env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] }).exitCode === 0;
const view = () => {
  try {
    return JSON.parse(gh(dir, ["pr", "view", pr as string, "--json", `${PR_FIELDS},headRefName`])) as Pr & { headRefName: string };
  } catch (e) {
    return fail(`cannot read PR ${pr}: ${(e as Error).message}`);
  }
};

if (!/^\d+$/.test(pr ?? "")) {
  fail("usage: bun land.ts <pr number> [area...]", 2);
}
const before = view();
prUrl = before.url;
if (run(dir, ["git", "branch", "--show-current"]) !== before.headRefName) {
  fail(`this checkout is not on PR ${pr}'s branch (${before.headRefName})`);
}
if (run(dir, ["git", "status", "--porcelain"]) !== "") {
  fail("this checkout has uncommitted changes");
}
// The lock records this process, so a landing killed past these handlers (SIGKILL) frees it at the next take.
const lock = (op: string) => shown(["sh", join(import.meta.dir, "land-lock.sh"), op, ...areas], { LAND_LOCK_PID: String(process.pid) });
if (!lock("take")) {
  fail("could not take the landing lock");
}
process.on("exit", () => lock("drop"));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => fail(`stopped by ${signal}`));
}
process.on("uncaughtException", (e) => fail(String(e)));

const base = before.baseRefName;
if (!(shown(["git", "fetch", "-q", "origin", base]) && shown(["git", "merge", "-q", "--no-edit", `origin/${base}`]))) {
  run(dir, ["git", "merge", "--abort"]);
  fail(`conflict with ${base}: merge it by hand, commit and push, then review.ts <checkout> ${pr} land <cli> <model> <effort> (a full review only when it says Base: touches), then land.ts again`, 1, "conflict");
}
const head = run(dir, ["git", "rev-parse", "HEAD"]) as string;
if (!shown(["git", "push", "-q", "origin", "HEAD"])) {
  fail("push failed (the check)");
}
const pushed = view();
if (pushed.headRefOid !== head || pushed.baseRefName !== base || pushed.baseRefOid !== run(dir, ["git", "rev-parse", `origin/${base}`])) {
  fail("GitHub's PR head or base differs from the checkout; run land.ts again");
}
const proof = proofOf(dir, pushed);
const { state, why } = verdictOf(dir, pushed, true, proof);
if (state !== "success") {
  fail(why);
}
// From the full review's base: a confirm never saw what a base merge brought in (a land review did).
const reviewedBase = proof && (proof.kind === "land" ? proof.baseSha : proof.full.baseSha);
if (reviewedBase && reviewedBase !== pushed.baseRefOid && process.env.LAND_BASE_CHECKED !== pushed.baseRefOid) {
  const range = `${reviewedBase}..${pushed.baseRefOid}`;
  const files = run(dir, ["git", "diff", "--name-only", "--no-renames", `${reviewedBase}...${head}`])?.split("\n").filter(Boolean);
  if (!files) fail("cannot list the PR files for the base round");
  const moved = run(dir, ["git", "diff", "--name-only", range, "--", ...files]);
  if (moved === null) fail(`cannot read the base diff ${range}`);
  if (moved) fail(`${base} changed PR ${pr}'s files: base round on git diff ${range} -- <the PR's files>; then LAND_BASE_CHECKED=${pushed.baseRefOid}\n${moved}`, 3, "base_changed");
}
if (!shown(["gh", "pr", "merge", pr as string, `--${process.env.LAND_METHOD ?? "merge"}`, "--match-head-commit", head])) {
  fail("gh pr merge failed");
}
logRun({ event: "land", pr: pushed.url, outcome: "merged", seconds: Math.round(performance.now() / 1000) });
