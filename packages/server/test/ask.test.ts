import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEF, SRC, makeApp } from "./support.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
let t: Awaited<ReturnType<typeof makeApp>>;
afterEach(() => t.cleanup());

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "sb-srv-ask-"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/claude"), `#!${process.execPath}\nconsole.log(JSON.stringify([{type:"result",result:"答えです"}]));\n`);
  chmodSync(join(root, "bin/claude"), 0o755);
  mkdirSync(join(root, "state/sessions"), { recursive: true });
  t = await makeApp({ stateDir: join(root, "state"), env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root } });
  const org = await t.store.createOrg({ key: "EX", name: "Example" });
  const task = await t.store.createTask(org.id, { title: "A", attachments: SRC, definition: DEF, state: "Todo" });
  const { run } = await t.store.claimTask(task.id, { agent: "claude-code", sessionId: SESSION });
  writeFileSync(join(root, "state/sessions", `${run.id}.json`), JSON.stringify({ cwd: root, confined: false }));
  await t.store.submitForReview(task.id, "claude-code", { output: { body: "出力" } }, { runId: run.id });
  return task;
}

describe("POST /api/tasks/:id/ask", () => {
  it("answers from the copy and keeps the task In Review", async () => {
    const task = await setup();
    const r = await t.call("POST", `/api/tasks/${task.id}/ask`, { question: "なぜ?" });
    expect(r).toEqual({ status: 200, body: { answer: "答えです" } });
    expect((await t.store.getTask(task.id))!.state.name).toBe("In Review");
  });

  it("is a 400 for an empty question or a task that is not in review", async () => {
    const task = await setup();
    expect((await t.call("POST", `/api/tasks/${task.id}/ask`, { question: " " })).status).toBe(400);
    await t.store.move(task.id, "In Progress");
    expect((await t.call("POST", `/api/tasks/${task.id}/ask`, { question: "q" })).status).toBe(400);
  });
});
