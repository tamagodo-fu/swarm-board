// One headless Grok turn for the Chief of Staff while Claude Code and Codex are both usage-limited.
// Grok's interactive TUI cannot refuse commands the way Claude's --allowedTools can, so this is a
// plan-mode one-shot: no shell, no edits, and the ledger context is already in the prompt.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, type Env } from "./exec.ts";

const TIMEOUT_MS = 120_000;

function chatEnv(env: Env): Env {
  const out: Env = {};
  // FAKE_LOG is set only by the runner's test double. Grok ignores it.
  for (const key of ["HOME", "PATH", "TMPDIR", "GROK_HOME", "FAKE_LOG"] as const) {
    const value = env[key];
    if (value) out[key] = value;
  }
  return out;
}

/** The reply text. The prompt file is removed before this returns. */
export async function grokChatTurn(o: { prompt: string; env: Env; cwd: string }): Promise<string> {
  const file = join(o.cwd, "prompt.txt");
  try {
    writeFileSync(file, o.prompt);
    const stdout = await run("grok", [
      "-p",
      "--output-format", "json",
      "--prompt-file", file,
      "--disallowed-tools", "Bash,Edit,Write",
      "--permission-mode", "plan",
    ], chatEnv(o.env), { cwd: o.cwd, timeoutMs: TIMEOUT_MS });
    const parsed = JSON.parse(stdout) as { text?: string; result?: string };
    const text = (parsed.text || parsed.result || "").trim();
    if (!text) throw new Error("Grok did not reply");
    return text;
  } finally {
    rmSync(file, { force: true });
  }
}
