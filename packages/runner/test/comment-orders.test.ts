// The person's archive / reject comments often say more than "not this task": a hint for other tasks, or
// feedback on swarm-board itself ("stop splitting tasks, fix the skill"). Those become tasks an agent starts on.
import { basename, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { handoverLines } from "../src/handover-prompt.ts";
import { createCommentOrders, createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const REPO_NAME = basename(resolve(import.meta.dirname, "../../.."));
const SOURCE = [{ url: "https://tracker.example.com/task/2", title: "Tracker" }];

function judgeSays(w: World, orders: unknown[]) {
  w.fakes.reply("claude", "-p", { contains: "comment the person wrote", stdout: JSON.stringify({ type: "result", result: JSON.stringify({ orders }) }) });
}

const ordersFor = (w: World) => createCommentOrders({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

describe("comment orders: instructions in archive and reject comments", () => {
  it("files feedback on swarm-board itself as a Todo task in the system project, and the runner starts it", async () => {
    const w = await world();
    mkProject(w.home, "src", REPO_NAME);
    const t = await w.store.createTask(w.org.id, { title: "Board 資料用の OKR 1 枚サマリを作る", project: "example-hub", attachments: SOURCE });
    await w.store.act(t.id, "archive", { comment: "嫌だからタスク分けんな。致命的だからスキルを見直してこい。" });
    judgeSays(w, [{ kind: "system", title: "triage がタスクを細かく分けすぎないようにする", instruction: "分割の基準を見直し、1 つの成果物にまとまる仕事は分けない" }]);

    const filed = await ordersFor(w).tick();

    expect(filed).toHaveLength(1);
    const made = (await w.store.getTask(filed[0]!))!;
    expect(made).toMatchObject({ state: { name: "Todo" }, project: REPO_NAME, title: "triage がタスクを細かく分けすぎないようにする" });
    expect(made.description).toContain("嫌だからタスク分けんな。致命的だからスキルを見直してこい。");
    expect(made.description).toContain(t.identifier);
    expect(made.relations.map((r) => r.identifier)).toContain(t.identifier);
    const original = (await w.store.listEvents(t.id)).map((e) => e.body).join("\n");
    expect(original).toContain(`コメントを指示として ${made.identifier} を起票した`);

    const report = await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, agents: ["claude-code"] }).tick();
    expect(report.started.map((s) => s.task)).toEqual([made.identifier]);
  });

  it("files a hint for other work in the project the judge names, and a reject comment counts too", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "OKR dashboard の配信を週次にする", project: "example-hub", attachments: SOURCE });
    await w.store.act(t.id, "reject", { comment: "ゴール分けんな。GAS 配信と一緒にやれ" });
    judgeSays(w, [{ kind: "other", title: "OKR dashboard の週次更新を GAS 配信のタスクにまとめる", instruction: "週次更新は GAS 配信のタスクの中でやる", project: "example-hub" }]);

    const [id] = await ordersFor(w).tick();

    expect((await w.store.getTask(id!))!).toMatchObject({ state: { name: "Todo" }, project: "example-hub" });
  });

  it("files nothing when the comment is only the reason for this task, and reads each comment once", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "不要になった調査", attachments: SOURCE });
    await w.store.act(t.id, "archive", { comment: "もう要らない" });
    judgeSays(w, []);
    const orders = ordersFor(w);

    expect(await orders.tick()).toEqual([]);
    expect(await orders.tick()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(1);
    expect(await w.store.listTasks(w.org.id)).toHaveLength(0);
  });

  it("does not read a rejected ask (that comment answers the agent) or an archive the person undid", async () => {
    const w = await world();
    const t = await w.todo();
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "Bash" } });
    await w.store.act(t.id, "reject", { comment: "それは送らないで" });
    const u = await w.store.createTask(w.org.id, { title: "u", attachments: SOURCE });
    await w.store.act(u.id, "archive", { comment: "やっぱり要る" });
    await w.store.undo(w.org.id);

    expect(await ordersFor(w).tick()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(0);
  });

  it("does not read archives without a comment, or ones made by the system", async () => {
    const w = await world();
    const a = await w.store.createTask(w.org.id, { title: "a", attachments: SOURCE });
    const b = await w.store.createTask(w.org.id, { title: "b", attachments: SOURCE });
    await w.store.act(a.id, "archive");
    await w.store.act(b.id, "archive", { comment: "auto", actor: { kind: "system", name: "auto-close" } });

    expect(await ordersFor(w).tick()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(0);
  });

  it("adds an order an open task already covers to that task instead of filing, and its next agent reads it", async () => {
    const w = await world();
    const open = await w.todo({ title: "triage でタスクを分割しない", project: REPO_NAME });
    const t = await w.store.createTask(w.org.id, { title: "Board 資料用の OKR サマリ", attachments: SOURCE });
    await w.store.act(t.id, "archive", { comment: "分けんな" });
    judgeSays(w, [{ kind: "system", title: "triage で分割しない", instruction: "分割しない", existing: open.identifier }]);

    expect(await ordersFor(w).tick()).toEqual([]);

    expect(await w.store.listTasks(w.org.id)).toHaveLength(1);
    expect(w.fakes.calls("claude")[0]!.args.join(" ")).toContain(open.title);
    expect(handoverLines(await w.store.listEvents(open.id)).join("\n")).toContain("分けんな");
    expect((await w.store.getTask(open.id))!.relations.map((r) => r.identifier)).toContain(t.identifier);
    expect((await w.store.listEvents(t.id)).map((e) => e.body).join("\n")).toContain(`${open.identifier} と重なる`);
  });

  it.each(["archived", "still in Triage", "in another project than swarm-board"])("files as usual when the task named as covering it is %s", async (why) => {
    const w = await world();
    const named = await w.store.createTask(w.org.id, { title: "分割しない", project: REPO_NAME, attachments: SOURCE });
    if (why === "archived") await w.store.act(named.id, "archive");
    const existing = why.startsWith("in another") ? (await w.todo()).identifier : named.identifier;
    const t = await w.store.createTask(w.org.id, { title: "x", attachments: SOURCE });
    await w.store.act(t.id, "archive", { comment: "分けんな" });
    judgeSays(w, [{ kind: "system", title: "分割しない", instruction: "分割しない", existing }]);

    expect(await ordersFor(w).tick()).toHaveLength(1);
  });
});
