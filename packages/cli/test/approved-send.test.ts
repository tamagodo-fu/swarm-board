import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb submit --send / --sent", () => {
  it("shows what approval will send, and finishes the task once sent", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    const submitted = await sb(["submit", t.identifier, "--agent", "claude-code", "--body", "draft", "--send", "submit the pending review"]);
    expect(submitted.code).toBe(0);
    expect((await sb(["tasks", "get", t.identifier])).stdout).toContain("submit the pending review");

    await store.act(t.id, "go");
    await store.claimTask(t.id, { agent: "claude-code" });
    expect((await sb(["submit", t.identifier, "--agent", "claude-code", "--body", "sent", "--sent"])).code).toBe(0);
    expect((await store.getTask(t.id))!.state.name).toBe("Done");
  });

  it("--send needs the output it belongs to", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    expect((await sb(["submit", t.identifier, "--agent", "claude-code", "--send", "post it"])).code).not.toBe(0);
  });
});

describe("sb approvals of a send", () => {
  async function inReview() {
    const w = await board();
    const t = await w.store.createTask(w.org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.sb(["submit", t.identifier, "--agent", "claude-code", "--body", "draft", "--send", "post it", "--send-kind", "github"]);
    return { ...w, id: t.id, identifier: t.identifier };
  }

  it.each([
    [["tasks", "go"], "In Progress"],
    [["tasks", "done"], "In Progress"],
  ])("%j follows the setting (here: send), and --no-send overrides it", async (command, followed) => {
    const a = await inReview();
    expect((await a.store.getTask(a.id))!.output?.sendKind).toBe("github");
    await a.sb([...command, a.identifier]);
    expect((await a.store.getTask(a.id))!.state.name).toBe(followed);

    const b = await inReview();
    expect((await b.sb([...command, b.identifier, "--no-send"])).code).toBe(0);
    expect((await b.store.getTask(b.id))!.state.name).toBe("Done");
  });

  it("tasks move takes the override too; both flags at once are refused", async () => {
    const w = await inReview();
    expect((await w.sb(["tasks", "move", w.identifier, "Done", "--send", "--no-send"])).code).not.toBe(0);
    expect((await w.sb(["tasks", "move", w.identifier, "Done", "--no-send"])).code).toBe(0);
    expect((await w.sb(["tasks", "get", w.identifier])).stdout).toContain("not sent");
  });

  it("an unknown kind is refused", async () => {
    const w = await board();
    const t = await w.store.createTask(w.org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    expect((await w.sb(["submit", t.identifier, "--agent", "claude-code", "--body", "d", "--send", "post", "--send-kind", "fax"])).code).not.toBe(0);
  });
});

describe("--send from the Chief of Staff's shell", () => {
  it.each([["go"], ["done"], ["move"]])("tasks %s refuses it; --no-send is fine", async (verb) => {
    const w = await board({ SWARM_BOARD_CHIEF_OF_STAFF_CALL: "/nonexistent" });
    const t = await w.store.createTask(w.org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "d", send: "post it" } });
    const args = ["tasks", verb, t.identifier, ...(verb === "move" ? ["Done"] : [])];

    expect((await w.sb([...args, "--send"])).code).not.toBe(0);
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Review");
    expect((await w.sb([...args, "--no-send"])).code).toBe(0);
  });
});
