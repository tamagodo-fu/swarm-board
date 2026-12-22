import { describe, expect, it } from "vitest";
import { board, DEF } from "./support.ts";

async function working() {
  const env: Record<string, string> = {};
  const b = await board(env);
  const t = await b.store.createTask(b.org.id, { title: "x", definition: DEF, state: "Todo" });
  const { run } = await b.store.claimTask(t.id, { agent: "claude-code" });
  Object.assign(env, { SWARM_BOARD_AGENT: "claude-code", SWARM_BOARD_ORG: "EX", SWARM_BOARD_RUN: run.id });
  return { ...b, env, id: t.id };
}

describe("sb tasks state", () => {
  it("moves the agent's own task, by the board's names for the states too", async () => {
    const { sb, store, id } = await working();
    const r = await sb(["tasks", "state", "EX-1", "On Hold", "--reason", "返事待ち"]);
    expect(r.code, r.stderr).toBe(0);
    expect((await store.getTask(id))!.state.name).toBe("Backlog");
    expect((await sb(["tasks", "state", "EX-1", "Draft", "--reason", "定義を直す"])).code).toBe(0);
    expect((await store.getTask(id))!.state.name).toBe("Triage");
  });

  it("completes only on the person's words, and archives without them", async () => {
    const { sb, store, id } = await working();
    const refused = await sb(["tasks", "state", "EX-1", "Done", "--reason", "終わり"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("said");
    await store.comment(id, "これはもう完了にして");
    const done = await sb(["tasks", "state", "EX-1", "Done", "--reason", "本人の依頼", "--said", "完了にして"]);
    expect(done.code, done.stderr).toBe(0);
    expect((await store.getTask(id))!.state.name).toBe("Done");
  });

  it("archives a task without the person's words", async () => {
    const { sb, store, id } = await working();
    const r = await sb(["tasks", "state", "EX-1", "Archived", "--reason", "誤って起票された"]);
    expect(r.code, r.stderr).toBe(0);
    expect((await store.getTask(id))!.state.name).toBe("Canceled");
  });

  it("never acts as the person from tasks block: an empty name is refused, and tasks link is the person's", async () => {
    const { sb, store, env } = await working();
    const org = (await store.getOrg("EX"))!;
    await store.createTask(org.id, { title: "first", state: "Backlog" });
    const linked = await sb(["tasks", "link", "EX-1", "--after", "EX-2"]);
    expect(linked.code).toBe(1);
    expect(linked.stderr).toContain("human");
    env.SWARM_BOARD_AGENT = "";
    for (const extra of [["--agent", ""], []]) expect((await sb(["tasks", "block", "EX-1", "--by", "EX-2", ...extra])).code).toBe(1);
    delete env.SWARM_BOARD_AGENT;
    expect((await sb(["tasks", "block", "EX-1", "--by", "EX-2"])).code).toBe(1);
    expect((await sb(["tasks", "link", "EX-1", "--after", "EX-2"])).code).toBe(0);
    expect((await sb(["tasks", "unlink", "EX-1", "--after", "EX-2"])).code).toBe(0);
  });

  it("adds a predecessor, and puts the task On Hold until it is done (--after)", async () => {
    const { sb, store, id } = await working();
    const org = (await store.getOrg("EX"))!;
    await store.createTask(org.id, { title: "first", state: "Backlog" });
    const added = await sb(["tasks", "block", "EX-1", "--by", "EX-2"]);
    expect(added.code, added.stderr).toBe(0);
    expect(added.stdout).toContain("EX-2 待ち");
    expect((await sb(["tasks", "get", "EX-1"])).stdout).toContain("EX-2 待ち");
    expect((await sb(["tasks", "unblock", "EX-1", "--by", "EX-2"])).code).toBe(0);
    const held = await sb(["tasks", "state", "EX-1", "On Hold", "--reason", "先が要る", "--after", "EX-2"]);
    expect(held.code, held.stderr).toBe(0);
    expect(await store.getTask(id)).toMatchObject({ resumeAfter: true, blockedBy: ["EX-2"] });
  });

  it("puts the task On Hold with a day to go back (--until), changes it and takes it off", async () => {
    const { sb, store, id } = await working();
    const until = (day: string) => sb(["tasks", "state", "EX-1", "On Hold", "--reason", "まだ先", "--until", day]);
    const held = await until("2099-01-05");
    expect(held.code, held.stderr).toBe(0);
    expect(held.stdout).toContain("2099-01-05");
    expect((await store.getTask(id))!.resumeOn).toBe("2099-01-05");
    expect((await until("2099-01-12")).code).toBe(0);
    expect((await store.getTask(id))!.resumeOn).toBe("2099-01-12");
    expect((await until("none")).code).toBe(0);
    expect((await store.getTask(id))!).toMatchObject({ resumeOn: null, state: { name: "Backlog" } });
  });
});
