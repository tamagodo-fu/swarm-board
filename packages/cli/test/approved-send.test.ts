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
