// A request about swarm-board itself, said to the Chief of Staff, becomes a task of the system project and an agent
// (dev) starts on it on the runner's next tick, on the human's own words.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROPOSAL_LABEL } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { createRunner, createChiefOfStaff } from "../src/index.ts";
import { chiefOfStaffChatLaunch } from "../src/chief-of-staff-window.ts";
import { mkProject, mkRepo, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const orgsDir = (w: World) => join(w.fakes.root, "orgs");
const envOf = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORGS_DIR: orgsDir(w) });

async function system(): Promise<World> {
  const w = await world();
  mkdirSync(join(orgsDir(w), "ex"), { recursive: true });
  writeFileSync(join(orgsDir(w), "ex", "tools.json"), JSON.stringify({ systemProject: "board-app" }));
  mkRepo(w, "board-app");
  mkProject(w.home, "src", "legal-app");
  return w;
}

const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: envOf(w), stateDir: stateDir(w), now: () => w.clock.now });

const runner = (w: World, maxConcurrent = 4) =>
  createRunner({ store: w.store, org: "EX", env: envOf(w), stateDir: stateDir(w), orgsDir: orgsDir(w), systemProject: "board-app", now: () => w.clock.now, maxConcurrent });

/** The model's reply; `run` is what it ran through its tools before replying. */
function replies(w: World, say: string, opts: { run?: string; route?: unknown } = {}) {
  const result = JSON.stringify({ order: [], say, route: opts.route ?? { kind: "none" } });
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s1", result }), ...(opts.run ? { run: opts.run } : {}) });
}

async function says(w: World, text: string) {
  await w.store.addOrgMessage(w.org.id, { author: "you", body: text });
  return (await chiefOfStaff(w).catchUp()).at(-1)!;
}

const tasks = (w: World) => w.store.listTasks(w.org.id);
const chiefOfStaffLines = async (w: World) => (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "chief-of-staff").map((m) => m.body);
/** The first prompt the agent started in a pane got. */
const agentPrompts = (w: World) => w.fakes.calls().filter((c) => c.bin !== "herdr" && c.env.SWARM_BOARD_TASK).map((c) => c.args.join("\n"));

const ASK = "Chief of Staff とのやり取りの画面で、返事が二重に出る。直して";
const dev = (title: string, said: string, extra = "") => `sb chief-of-staff dev --title '${title}' --said '${said}' ${extra}`;

describe("Chief of Staff: a request about swarm-board itself", () => {
  it("files it in the system project as Todo with 今すぐ, on the human's own words, and the next tick starts dev first", async () => {
    const w = await system();
    const other = await w.todo({ priority: 1 });
    replies(w, "EX-2 を起票しました。次の確認で dev を起こします。", { run: dev("返事が二重に出るのを直す", "直して", "--body 'Chief of Staff の返事が画面に 2 回出る'") });

    const r = await says(w, ASK);

    const made = (await tasks(w)).find((t) => t.id !== other.id)!;
    expect(made).toMatchObject({ title: "返事が二重に出るのを直す", project: "board-app", priority: 1, state: { name: "Todo" } });
    expect(made.labels).toEqual(expect.arrayContaining(["今すぐ"]));
    expect(made.description).toContain(ASK);
    expect(made.description).toContain("Chief of Staff の返事が画面に 2 回出る");
    const events = await w.store.listEvents(made.id);
    expect(events.find((e) => e.type === "created")!.actor).toMatchObject({ kind: "human", name: "you" });
    expect(events.find((e) => e.type === "comment")!.body).toContain("(Chief of Staff 経由: 本人「直して」)");
    expect(r).toMatchObject({ routedTo: made.identifier, unbacked: [] });
    expect(r.acts).toEqual([expect.objectContaining({ command: "dev", task: made.identifier })]);

    const report = await runner(w, 1).tick();
    expect(report.started.map((s) => s.task)).toEqual([made.identifier]);
    const [prompt] = agentPrompts(w);
    expect(prompt).toContain("git worktree");
    expect(prompt).toMatch(/never merge, push, restart/);
    const tab = report.started[0]!.tab;
    const told = (await chiefOfStaffLines(w)).filter((l) => l.includes(tab));
    expect(told).toEqual([expect.stringContaining(made.identifier)]);
  });

  it("says where dev is only for its first start, not when it is started again", async () => {
    const w = await system();
    replies(w, "起票しました。", { run: dev("直す", "直して") });
    await says(w, ASK);
    const [first] = (await runner(w).tick()).started;
    const made = (await tasks(w))[0]!;
    await w.store.releaseLease(made.id, first!.agent, "stopped");
    const before = (await chiefOfStaffLines(w)).length;

    expect((await runner(w).tick()).started).toHaveLength(1);

    expect(await chiefOfStaffLines(w)).toHaveLength(before);
  });

  it("an unclear one goes to Triage (--triage) and nothing starts", async () => {
    const w = await system();
    replies(w, "Triage に置きました。どの画面のことですか?", { run: dev("画面の使いにくさを調べる", "なんか使いにくい", "--triage") });

    await says(w, "なんか使いにくいんだよね");

    expect(await tasks(w)).toEqual([expect.objectContaining({ project: "board-app", state: expect.objectContaining({ name: "Triage" }), labels: expect.not.arrayContaining(["今すぐ"]) })]);
    expect((await runner(w).tick()).started).toEqual([]);
    expect(agentPrompts(w)).toEqual([]);
  });

  it("asking back files nothing and starts nothing", async () => {
    const w = await system();
    replies(w, "どの画面のことですか?");

    await says(w, "なんか使いにくいんだよね");

    expect(await tasks(w)).toEqual([]);
    expect((await runner(w).tick()).started).toEqual([]);
  });

  it("writes nothing when the quoted words are not the human's", async () => {
    const w = await system();
    replies(w, "状況はこうです。", { run: dev("直す", "直して") });

    await says(w, "返事が二重に出るのはなぜ?");

    expect(await tasks(w)).toEqual([]);
  });

  it("a ledger event (no message from the human) can neither run it nor file through it", async () => {
    const w = await system();
    replies(w, "", { run: dev("直す", "直して") });

    await chiefOfStaff(w).run({ kind: "event" });

    expect(w.fakes.calls("claude").at(-1)!.args.join(" ")).not.toContain("Bash(sb chief-of-staff dev *)");
    expect(await tasks(w)).toEqual([]);
  });

  it("the same request sent again does not file a second task", async () => {
    const w = await system();
    replies(w, "起票しました。", { run: dev("直す", "直して") });
    await says(w, ASK);
    const again = await says(w, ASK);

    const all = await tasks(w);
    expect(all).toHaveLength(1);
    expect(again.routedTo).toBe(all[0]!.identifier);
  });

  it("a new_task route in the same reply does not file it twice", async () => {
    const w = await system();
    replies(w, "起票しました。", { run: dev("直す", "直して"), route: { kind: "new_task", title: "直す", project: "board-app" } });

    const r = await says(w, ASK);

    const all = await tasks(w);
    expect(all).toHaveLength(1);
    expect(r.routedTo).toBe(all[0]!.identifier);
  });

  it("is allowed on a message and named in its prompt", async () => {
    const w = await system();

    await says(w, ASK);

    const call = w.fakes.calls("claude").at(-1)!;
    expect(call.args).toContain("Bash(sb chief-of-staff dev *)");
    expect(call.args.at(-1)).toContain("sb chief-of-staff dev --title");
  });
});

describe("Chief of Staff tab: a request said or sent there", () => {
  it("gets the org settings folder, so sb chief-of-staff dev files into the same system project", async () => {
    const w = await system();
    const org = (await w.store.getOrg("EX"))!;

    const { command } = chiefOfStaffChatLaunch({ org, stateDir: stateDir(w), env: envOf(w) });

    expect(command).toContain(`SWARM_BOARD_ORGS_DIR=${orgsDir(w)}`);
    expect(command).toContain("Bash(sb chief-of-staff dev *)");
  });
});

describe("runner: the dev instructions", () => {
  it("are given for the system project only, and not to a judgement-rules proposal", async () => {
    const w = await system();
    await w.todo({ project: "legal-app" });
    await w.todo({ project: "board-app", labels: [PROPOSAL_LABEL] });

    expect((await runner(w).tick()).started).toHaveLength(2);

    for (const prompt of agentPrompts(w)) expect(prompt).not.toContain("This task changes swarm-board itself");
    expect(agentPrompts(w)).toHaveLength(2);
  });
});
