import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRunner, createTriage } from "../src/index.ts";
import { claudeResult, DEF, launchScripts, mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;

const runnerFor = (w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) =>
  createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now, ...extra });

const chooses = (w: World, title: string, project: string | null) =>
  w.fakes.reply("claude", "-p", { contains: title, ...claudeResult(JSON.stringify({ project, reason: "内容から" })) });

const chore = (w: World, input: Parameters<World["todo"]>[0] = {}) => w.todo({ title: "備品の発注", project: null, delegate: "claude-code", ...input });

const asked = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p"));

describe("runner: a task without a project", () => {
  it("starts in an empty folder made for it when it belongs to no project, and says so to the agent", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await chore(w);
    chooses(w, "備品の発注", null);

    const report = await runnerFor(w).tick();

    expect(report.skipped).toEqual([]);
    const cwd = `${w.home}/src/swarm-board-work/${t.identifier.toLowerCase()}`;
    expect(w.fakes.herdr().tabs[0]!.cwd).toBe(cwd);
    expect(readdirSync(cwd)).toEqual([]);
    expect(launchScripts(w)[0]).toContain("This task belongs to no project");
    expect((await w.store.getTask(t.id))!).toMatchObject({ project: null, state: { name: "In Progress" } });
  });

  it("gives it the project judged from its content first, and starts it there", async () => {
    const w = await world();
    const dir = mkProject(w.home, "src", "handbook");
    mkProject(w.home, "src", "handbook/docs/workflows");
    mkProject(w.home, "src", "legal-app");
    const t = await chore(w, { title: "手順書の一覧の見直し", description: "docs/workflows/ の一覧を直す" });
    chooses(w, "一覧の見直し", "handbook");

    await runnerFor(w).tick();

    expect((await w.store.getTask(t.id))!.project).toBe("handbook");
    expect(w.fakes.herdr().tabs[0]!.cwd).toBe(dir);
    const prompt = asked(w)[0]!.args.at(-1)!;
    expect(prompt).toContain("handbook: docs/workflows/");
    expect(prompt).not.toContain("legal-app: docs/workflows/");
  });

  it("takes only a folder that exists under the project roots", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await chore(w);
    chooses(w, "備品の発注", "../elsewhere");

    await runnerFor(w).tick();

    expect((await w.store.getTask(t.id))!.project).toBeNull();
    expect(existsSync(w.fakes.herdr().tabs[0]!.cwd!)).toBe(true);
  });

  it("starts it anyway when the judgement fails", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await chore(w);
    w.fakes.reply("claude", "-p", { contains: "備品の発注", stdout: "not json" });
    const alerts: string[] = [];

    const report = await runnerFor(w, { onAlert: (m) => alerts.push(m) }).tick();

    expect(report.started).toHaveLength(1);
    expect(alerts.join("\n")).toContain("project");
  });

  it("does not judge again a task it already found to belong to none", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await chore(w);
    chooses(w, "備品の発注", null);
    const runner = runnerFor(w);
    await runner.tick();
    await w.store.releaseLease(t.id, "claude-code", "stopped");

    await runner.tick();

    expect(asked(w)).toHaveLength(1);
  });
});

describe("triage: a task without a project", () => {
  const verdict = (project: string | null) => claudeResult(JSON.stringify({ definition: DEF, priority: 3, reason: "チーム内", project }));

  it("gets the project judged from its content", async () => {
    const w = await world();
    mkProject(w.home, "src", "handbook");
    const t = await w.store.createTask(w.org.id, { title: "手順書の一覧の見直し" });
    w.fakes.reply("claude", "-p", { contains: "一覧の見直し", ...verdict("handbook") });

    await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w) }).draft();

    expect((await w.store.getTask(t.id))!.project).toBe("handbook");
  });

  it("keeps the project a task already has", async () => {
    const w = await world();
    mkProject(w.home, "src", "handbook");
    const t = await w.store.createTask(w.org.id, { title: "手順書の一覧の見直し", project: "legal-app" });
    w.fakes.reply("claude", "-p", { contains: "一覧の見直し", ...verdict("handbook") });

    await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w) }).draft();

    expect((await w.store.getTask(t.id))!.project).toBe("legal-app");
  });
});
