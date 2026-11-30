import { spawnSync } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { leaveLateNote, listLateNotes } from "@swarm-board/guard";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

async function startedTask(w: World) {
  mkProject(w.home, "src", "legal-app");
  const stateDir = `${w.fakes.root}/state`;
  const runner = createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir });
  const t = await w.todo({ delegate: "claude-code" });
  await runner.tick();
  const task = (await w.store.getTask(t.id))!;
  return { runner, stateDir, task, run: task.runs[0]! };
}

const prompts = (w: World) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt");

describe("runner: answers that came after the hook stopped waiting", () => {
  it("passes the state dir to the pane so the guard can leave notes", async () => {
    const w = await world();
    const { stateDir } = await startedTask(w);
    const [tab] = w.fakes.herdr().tabs;
    expect(tab!["env"]).toMatchObject({ SWARM_BOARD_STATE_DIR: stateDir });
  });

  it("puts an executable sb on the pane's PATH, so agents can run sb without a global install", async () => {
    const w = await world();
    const { stateDir } = await startedTask(w);
    const [tab] = w.fakes.herdr().tabs;
    const path = String((tab!["env"] as Record<string, string>)["PATH"]);
    expect(path.split(":")[0]).toBe(join(stateDir, "bin"));
    const sb = join(stateDir, "bin", "sb");
    expect(statSync(sb).mode & 0o111).not.toBe(0);
    const run = spawnSync(sb, ["--help"], { encoding: "utf8", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath } });
    expect(run.stdout + run.stderr).toMatch(/sb tasks list/);
  });

  it("types the human's late answer into the agent's session, once", async () => {
    const w = await world();
    const { runner, stateDir, task, run } = await startedTask(w);
    const ask = await w.store.openAsk(task.id, {
      agent: "claude-code",
      kind: "question",
      runId: run.id,
      payload: { question: "Who owns legal review?", options: [{ label: "Sato" }, { label: "Suzuki" }] },
    });
    leaveLateNote(stateDir, { askId: ask.id, taskId: task.id, runId: run.id, event: "PreToolUse" });

    await runner.tick();
    expect(prompts(w)).toEqual([]);

    await w.store.act(task.id, "go", { option: 0 });
    await runner.tick();
    await runner.tick();

    expect(prompts(w)).toHaveLength(1);
    const [, , pane, text] = prompts(w)[0]!.args;
    expect(pane).toBe("w9:p1");
    expect(text).toContain("Who owns legal review?");
    expect(text).toContain("Sato");
    expect(listLateNotes(stateDir)).toEqual([]);
  });

  it("relays to the run the ask belongs to, whatever the note says, and skips broken notes", async () => {
    const w = await world();
    const { runner, stateDir, task, run } = await startedTask(w);
    const other = await w.todo({ delegate: "codex" });
    await runner.tick();
    const otherRun = (await w.store.getTask(other.id))!.runs[0]!;
    const ask = await w.store.openAsk(task.id, {
      agent: "claude-code",
      kind: "question",
      runId: run.id,
      payload: { question: "Which thread?", options: [{ label: "11/12" }] },
    });
    leaveLateNote(stateDir, { askId: ask.id, taskId: other.id, runId: otherRun.id, event: "PreToolUse" });
    writeFileSync(join(stateDir, "late-asks", "broken.json"), "{not json");
    await w.store.act(task.id, "go", { option: 0 });

    await runner.tick();

    expect(prompts(w).map((c) => c.args[2])).toEqual(["w9:p1"]);
  });

  it("keeps the answer while the pane shows a dialog, and types it once the dialog is gone", async () => {
    const w = await world();
    const { runner, stateDir, task, run } = await startedTask(w);
    const ask = await w.store.openAsk(task.id, { agent: "claude-code", kind: "permission", runId: run.id, payload: { tool_name: "Bash" } });
    leaveLateNote(stateDir, { askId: ask.id, taskId: task.id, runId: run.id, event: "PermissionRequest" });
    await w.store.act(task.id, "go");
    w.fakes.setAgent("w9:p1", "claude", "blocked");

    await runner.tick();
    expect(prompts(w)).toEqual([]);
    expect(listLateNotes(stateDir)).toHaveLength(1);

    w.fakes.setAgent("w9:p1", "claude", "working");
    await runner.tick();
    expect(prompts(w)).toHaveLength(1);
  });

  it("tells the agent to retry a permission the human allowed late", async () => {
    const w = await world();
    const { runner, stateDir, task, run } = await startedTask(w);
    const ask = await w.store.openAsk(task.id, {
      agent: "claude-code",
      kind: "permission",
      runId: run.id,
      payload: { tool_name: "Bash", tool_input: { command: "git push" } },
    });
    leaveLateNote(stateDir, { askId: ask.id, taskId: task.id, runId: run.id, event: "PermissionRequest" });
    await w.store.act(task.id, "go");

    await runner.tick();

    const text = prompts(w)[0]!.args[3]!;
    expect(text).toContain("allowed");
    expect(text).toContain("git push");
  });

  it("tells the agent to leave a draft and submit when the human rejected a permission late", async () => {
    const w = await world();
    const { runner, stateDir, task, run } = await startedTask(w);
    const ask = await w.store.openAsk(task.id, {
      agent: "claude-code",
      kind: "permission",
      runId: run.id,
      payload: { tool_name: "mcp__claude_ai_Gmail__send_message", tool_input: { to: ["a@example.com"], body: "hi" } },
    });
    leaveLateNote(stateDir, { askId: ask.id, taskId: task.id, runId: run.id, event: "PreToolUse" });
    await w.store.act(task.id, "reject", { comment: "自分で送る" });

    await runner.tick();

    const text = prompts(w)[0]!.args[3]!;
    expect(text).toContain("自分で送る");
    expect(text).toContain("Do not retry it");
    expect(text).toContain("sb submit");
  });
});
