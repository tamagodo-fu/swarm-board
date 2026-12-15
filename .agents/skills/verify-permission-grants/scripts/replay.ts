#!/usr/bin/env node
// Replays the model's steps against the real code: the real sb-guard executable (Codex dialect, the
// outsideWrite path) on a temp SQLite ledger, with the ledger calls the screen, Slack and `sb` make.
// Each case is one model path, one step per model action. Run from the repo root:
//   node .agents/skills/verify-permission-grants/scripts/replay.ts
// Exit 0: the code behaves as the model says, and the rules hold. Exit 1: a step or a rule broke in the code.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openSqliteStore, type Store } from "../../../../packages/core/src/index.ts";

const repo = resolve(fileURLToPath(import.meta.url), "../../../../..");
const GUARD = join(repo, "packages/guard/bin/sb-guard.ts");
const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const call = (command: string) => ({ session_id: "s-1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "tu-1", tool_input: { command } });
const A = call("gh pr create --title fix --body done");
const B = call("gh pr create --title fix --body changed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Board { store: Store; dbPath: string; orgId: string; taskId: string; runId: string; dir: string }

async function board(): Promise<Board> {
  const dir = mkdtempSync(join(tmpdir(), "sb-permission-replay-"));
  const dbPath = join(dir, "board.db");
  const store = await openSqliteStore(dbPath);
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, { title: "x", definition: DEF, state: "Todo", attachments: [{ url: "https://example.com/s", title: "s" }] });
  const { run } = await store.claimTask(t.id, { agent: "codex" });
  return { store, dbPath, orgId: org.id, taskId: t.id, runId: run.id, dir };
}

/** The guard's decision for one held call: "allow", "deny", or "error" (exit 2, fail closed). */
function guard(b: Board, input: unknown, env: Record<string, string>): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [GUARD, "codex"], {
      env: { PATH: process.env.PATH ?? "", SWARM_BOARD_DB: b.dbPath, SWARM_BOARD_TASK: b.taskId, SWARM_BOARD_RUN: b.runId, ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 2) return done("error");
      try {
        done(JSON.parse(out).hookSpecificOutput.permissionDecision);
      } catch {
        done(`unreadable: ${out}`);
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

async function openAskId(b: Board): Promise<string> {
  for (let i = 0; i < 400; i++) {
    const [a] = await b.store.listOpenAsks(b.orgId);
    if (a) return a.id;
    await sleep(25);
  }
  throw new Error("the guard opened no ask");
}

type Verdict = "pass" | "fail";
const results: Array<[Verdict, string, string]> = [];
async function check(name: string, body: (b: Board) => Promise<boolean>, plain: string) {
  const b = await board();
  try {
    results.push([(await body(b)) ? "pass" : "fail", name, plain]);
  } catch (e) {
    results.push(["fail", name, `${plain} — threw: ${e instanceof Error ? e.message : String(e)}`]);
  } finally {
    await b.store.close();
    rmSync(b.dir, { recursive: true, force: true });
  }
}

// --- the steps the model takes as one transaction each, as the code does them ---

await check("answer-keeps-version", async (b) => {
  const v = (await b.store.getTask(b.taskId))!.version;
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50" });
  await openAskId(b);
  await b.store.act(b.taskId, "go");
  await hook;
  return (await b.store.getTask(b.taskId))!.version === v;
}, "PersonAllow: answering an ask does not bump tasks.version");

await check("done-closes", async (b) => {
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50", SWARM_BOARD_GUARD_TIMEOUT_MS: "3000" });
  const id = await openAskId(b);
  await b.store.move(b.taskId, "Done");
  const decided = await hook;
  return (await b.store.getAsk(id))!.status === "canceled" && decided === "deny";
}, "PersonMoveDone: open asks are canceled; the waiting guard denies");

await check("stop-keeps-permission", async (b) => {
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50" });
  await openAskId(b);
  await b.store.act(b.taskId, "go");
  await hook;
  await b.store.move(b.taskId, "Todo");
  return (await b.store.checkGrant(b.taskId, "permission", { tool_name: A.tool_name, tool_input: A.tool_input })).ok;
}, "PersonStop: a move to Todo leaves the permission grant live (only output grants are revoked)");

await check("open-ask-needs-in-progress", async (b) => {
  await b.store.move(b.taskId, "Todo");
  return (await guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50" })) === "error";
}, "GuardOpenAsk: on a task not In Progress, openAsk throws and the guard fails closed (exit 2)");

// --- OnlyAllowedContent ---

await check("pane-close-never-allows", async (b) => {
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50", SWARM_BOARD_GUARD_TIMEOUT_MS: "3000" });
  const id = await openAskId(b);
  await b.store.closeAskFromPane(id, "allowed");
  return (await hook) === "deny";
}, "OnlyAllowedContent: an ask closed \"allowed\" from the pane does not let the held call run");

await check("other-content-asks-again", async (b) => {
  const first = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50" });
  await openAskId(b);
  await b.store.act(b.taskId, "go");
  if ((await first) !== "allow") return false;
  return (await guard(b, B, { SWARM_BOARD_GUARD_POLL_MS: "50", SWARM_BOARD_GUARD_TIMEOUT_MS: "300" })) === "deny";
}, "OnlyAllowedContent: a grant for one body does not let a changed body run");

// --- NotAfterTakeBack ---

await check("not-after-done", async (b) => {
  // a slow poll, so that both of the person's steps land between two reads, as in the model's path
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "2500" });
  await openAskId(b);
  await sleep(300); // the guard's first read (still open) is done
  await b.store.act(b.taskId, "go");
  await b.store.move(b.taskId, "Done");
  const decided = await hook;
  return decided === "deny" && !(await b.store.listEvents(b.taskId)).some((e) => e.type === "permission_used");
}, "NotAfterTakeBack: allow, then Done before the guard's next read: the guard does not run the call");

// --- RanStaysAllowed ---

await check("no-undo-after-run", async (b) => {
  const hook = guard(b, A, { SWARM_BOARD_GUARD_POLL_MS: "50" });
  const id = await openAskId(b);
  await b.store.act(b.taskId, "go");
  if ((await hook) !== "allow") return false;
  const refused = await b.store.undo(b.orgId).then(() => false, (e: Error) => /already/.test(e.message));
  return refused && (await b.store.getAsk(id))!.status === "allowed";
}, "RanStaysAllowed: once the guard ran the call, z refuses to undo the allow and the ask stays allowed");

for (const [v, name, plain] of results) console.log(`${v.toUpperCase().padEnd(12)} ${name}: ${plain}`);
process.exit(results.some(([v]) => v === "fail") ? 1 : 0);
