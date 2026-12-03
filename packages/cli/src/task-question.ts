// A question about a task in review is answered by a copy of the agent's conversation (`claude -p --resume <id>
// --fork-session`), with no tools. The task, its lease and its runs are not touched; only the question and the answer
// join the history. The folder of the session comes from the runner's record (runner/src/resume.ts).
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SwarmBoardError, type Actor, type Store, type Task } from "@swarm-board/core";

const TIMEOUT_MS = 5 * 60_000;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HUMAN: Actor = { kind: "human", name: "you" };

export const questionPrompt = (question: string) =>
  [
    "swarm-board の人が、あなたが提出した output について質問しています。",
    "この会話の記録だけで答えてください。道具は使えません。作業の続きや修正はせず、質問に答えるだけにしてください。",
    "",
    question,
  ].join("\n");

const sessionCwd = (stateDir: string, runId: string): string | null => {
  try {
    return (JSON.parse(readFileSync(join(stateDir, "sessions", `${runId}.json`), "utf8")) as { cwd?: string }).cwd ?? null;
  } catch {
    return null;
  }
};

function claudeJson(args: string[], env: Record<string, string>, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("claude", args, { env, cwd, timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error(`claude failed: ${(stderr || err.message).trim().slice(0, 500)}`)) : resolve(stdout),
    );
  });
}

export async function askAboutTask(o: { store: Store; task: Task; question: string; stateDir: string; env: Record<string, string | undefined> }): Promise<{ answer: string }> {
  const { task } = o;
  const question = o.question.trim();
  if (!question) throw new SwarmBoardError("validation", "question is empty");
  if (task.state.name !== "In Review") throw new SwarmBoardError("validation", `${task.identifier} is ${task.state.name}: only a task In Review can be asked`);
  if (o.env.ANTHROPIC_API_KEY) throw new SwarmBoardError("validation", "ANTHROPIC_API_KEY is set: claude would bill the API instead of the subscription. Unset it.");
  const last = task.runs.filter((r) => r.agent === "claude-code" && r.sessionId && SESSION_ID.test(r.sessionId)).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1);
  const cwd = last ? sessionCwd(o.stateDir, last.id) : null;
  if (!last || !cwd) throw new SwarmBoardError("validation", `${task.identifier} has no Claude Code session to copy`);

  // The copy must not look like the run: without the task's variables, the guard's hooks leave the lease alone.
  const env = Object.fromEntries(Object.entries(o.env).filter(([k, v]) => v !== undefined && !k.startsWith("SWARM_BOARD_TASK") && !["SWARM_BOARD_RUN", "SWARM_BOARD_AGENT", "SWARM_BOARD_ORG"].includes(k))) as Record<string, string>;
  const args = [
    "-p", "--resume", last.sessionId!, "--fork-session", "--no-session-persistence",
    "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--output-format", "json", "--", questionPrompt(question),
  ];
  const parsed = JSON.parse(await claudeJson(args, env, cwd)) as unknown;
  const out = (Array.isArray(parsed) ? parsed.filter((m) => (m as { type?: string }).type === "result").at(-1) : parsed) as { result?: unknown; is_error?: boolean } | undefined;
  if (!out || out.is_error || typeof out.result !== "string" || !out.result.trim()) throw new Error(`claude gave no answer: ${String(out?.result ?? "no result")}`);
  const answer = out.result.trim();

  await o.store.comment(task.id, `質問\n${question}`, HUMAN, { keepSend: true, keepPutOff: true });
  await o.store.comment(task.id, `質問への答え(提出した会話の複製が答えました)\n\n${answer}`, { kind: "agent", name: "claude-code" });
  return { answer };
}
