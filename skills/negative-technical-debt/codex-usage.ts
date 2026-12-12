// Read only the current Codex session's latest provider counter, including in T3.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function codexCounter(env = process.env, home = homedir()) {
  const thread = env.CODEX_THREAD_ID;
  if (!thread || !/^[a-f0-9-]{36}$/i.test(thread)) return;
  try {
    const sessions = join(env.CODEX_HOME || join(home, ".codex"), "sessions");
    const files = [...new Bun.Glob(`????/??/??/rollout-*-${thread}.jsonl`).scanSync({ cwd: sessions })];
    if (files.length !== 1) return;
    const fd = openSync(join(sessions, files[0]), "r");
    try {
      // Skip a partial first or last line. Long tool results can put the last counter out of reach.
      const size = fstatSync(fd).size;
      const buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
      const first = size - buffer.length;
      const bytes = readSync(fd, buffer, 0, buffer.length, first);
      const lines = buffer.toString("utf8", 0, bytes).split("\n").slice(first ? 1 : 0, -1);
      for (const line of lines.reverse()) {
        if (!line.includes('"token_count"')) continue;
        const { type, payload } = JSON.parse(line);
        if (type !== "event_msg" || payload?.type !== "token_count") continue;
        const tokens = payload.info?.total_token_usage?.total_tokens;
        if (Number.isSafeInteger(tokens) && tokens >= 0) {
          return { source: createHash("sha256").update(thread).digest("hex"), tokens };
        }
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // The host may not expose a readable counter.
  }
}
