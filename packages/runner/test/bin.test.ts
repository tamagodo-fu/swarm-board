import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { DEF, mkProject, world } from "./support.ts";

const BIN = join(import.meta.dirname, "..", "bin", "sb-runner.ts");

describe("sb-runner executable", () => {
  it("--once starts the org's Todo tasks and wakes the secretary", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.createTask(w.org.id, { title: "Needs a definition", definition: t.definition });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") },
    });

    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
    expect(w.fakes.calls("herdr").map((c) => c.args.slice(0, 2).join(" "))).toEqual([
      "workspace list", // no swarm-board workspace yet: the secretary's tab comes with it
      "workspace list",
      "workspace create",
      "tab rename",
      "pane run",
      "tab create", // the secretary's tab: its chat, then the log pane below it
      "pane run",
      "pane split",
      "pane run",
    ]);
    // The secretary is woken once (claude -p); the task's claude runs in its pane.
    expect(w.fakes.calls("claude").filter((c) => c.args[0] === "-p")).toHaveLength(1);
  });

  it("--once leaves the decision loop alone; --decision-loop runs the daily distillation once", async () => {
    const w = await world();
    const t = await w.todo({ project: "web" });
    await w.store.comment(t.id, "Reply in the thread, not by DM");
    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") };
    const distills = () => w.fakes.calls("claude").filter((c) => c.args.join(" ").includes("--output-format text"));

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], { env });
    expect(distills()).toHaveLength(0);

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once", "--decision-loop"], { env });
    expect(distills()).toHaveLength(1);
    expect(distills()[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("--rescore judges the Triage tasks without a priority once, then exits without starting anything", async () => {
    const w = await world();
    const drafting = await w.store.createTask(w.org.id, { title: "取締役会の資料のレビュー対応" });
    const drafted = await w.store.createTask(w.org.id, { title: "社内 wiki の誤字", definition: DEF });
    const verdict = (priority: number) =>
      JSON.stringify({ type: "result", result: JSON.stringify({ definition: DEF, priority, highBecause: "due", reason: "r" }) });
    w.fakes.reply("claude", "-p", { contains: "取締役会", stdout: verdict(1) });
    w.fakes.reply("claude", "-p", { contains: "wiki", stdout: verdict(4) });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--rescore"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") },
    });

    expect((await w.store.getTask(drafting.id))!).toMatchObject({ priority: 1, drafting: false, state: { name: "Triage" } });
    expect((await w.store.getTask(drafted.id))!).toMatchObject({ priority: 4, state: { name: "Backlog" } });
    expect(w.fakes.calls("claude")).toHaveLength(2);
    expect(w.fakes.calls("herdr")).toEqual([]);
  });

  it("--reshape --dry-run prints what the reshape would do and changes nothing; --reshape applies it", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "社内 wiki の誤字", definition: DEF, priority: 3 });
    w.fakes.reply("claude", "-p", { contains: "wiki", stdout: JSON.stringify({ type: "result", result: JSON.stringify({ definition: DEF, priority: 4, reason: "r" }) }) });
    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") };

    const dry = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--reshape", "--dry-run"], { env });
    expect(dry.stderr).toContain(`"task":"${t.identifier}"`);
    expect((await w.store.getTask(t.id))!).toMatchObject({ priority: 3, state: { name: "Triage" } });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--reshape", "--limit", "1"], { env });
    expect((await w.store.getTask(t.id))!).toMatchObject({ priority: 4, state: { name: "Backlog" } });
    expect(w.fakes.calls("herdr")).toEqual([]);
  });
});
