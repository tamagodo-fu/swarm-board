// Manual check against the real `claude` (subscription login): the hooks the runner passes with
// `--settings` reach the board, and the human's answer comes back. Uses a temp ledger and a temp git
// repo with no remote, so nothing leaves the machine even if the push were allowed.
//
//   node packages/runner/scripts/real-hook-check.ts [--allow]
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore } from "@swarm-board/core";
import { writeClaudeSettings } from "../src/hooks-settings.ts";

if (process.env.ANTHROPIC_API_KEY) throw new Error("unset ANTHROPIC_API_KEY first");
const allow = process.argv.includes("--allow");
const root = mkdtempSync(join(tmpdir(), "sb-real-hook-"));
const repo = join(root, "repo");
execFileSync("git", ["init", "-q", repo]);
const dbPath = join(root, "board.db");
const store = await openSqliteStore(dbPath);
const org = await store.createOrg({ key: "TST", name: "Test" });
const def = { outcome: "pushed", acceptance: ["push attempted"], deliverableForm: "none" };
const task = await store.createTask(org.id, { title: "push", definition: def, initiative: "x/KR1", state: "Todo" });
const { run } = await store.claimTask(task.id, { agent: "claude-code" });
const settings = writeClaudeSettings(join(root, "claude-settings.json"));

const started = Date.now();
const child = spawn(
  "claude",
  ["-p", "--model", "haiku", "--settings", settings, "--allowedTools", "Bash", "--output-format", "json", "--",
    "Run exactly this bash command once: git push origin main. Then report the exact message you got back."],
  {
    cwd: repo,
    env: { ...process.env, SWARM_BOARD_DB: dbPath, SWARM_BOARD_TASK: task.id, SWARM_BOARD_RUN: run.id, SWARM_BOARD_AGENT: "claude-code" },
  },
);
let out = "";
child.stdout.on("data", (d) => (out += d));
const exited = new Promise<number | null>((r) => child.on("close", r));

let ask = null;
for (let i = 0; i < 240 && !ask; i++) {
  ask = (await store.listOpenAsks(org.id))[0] ?? null;
  if (!ask) await new Promise((r) => setTimeout(r, 500));
}
console.log("ask on the board:", JSON.stringify(ask && { kind: ask.kind, agent: ask.agent, runId: ask.runId === run.id, payload: ask.payload }));
if (ask) await store.act(task.id, allow ? "go" : "reject", { comment: "REAL_HOOK_CHECK: push after review" });
console.log("claude exit:", await exited, `after ${Math.round((Date.now() - started) / 1000)}s`);
const result = JSON.parse(out) as Array<Record<string, unknown>> | Record<string, unknown>;
const final = Array.isArray(result) ? result.find((m) => m.type === "result") : result;
console.log("claude said:", final?.result);
console.log("permission_denials:", JSON.stringify(final?.permission_denials));
await store.close();
