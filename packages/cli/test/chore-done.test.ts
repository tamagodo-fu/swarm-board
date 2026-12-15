import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb submit --done", () => {
  it("closes a chore the agent found done, and refuses any other task", async () => {
    const { store, org, sb } = await board();
    const chore = await store.createTask(org.id, { title: "share", definition: DEF, attachments: ATT, state: "Todo" });
    await store.updateTask(chore.id, { labels: ["chore:共有の承認"] }, { kind: "system", name: "triage" });
    const other = await store.createTask(org.id, { title: "report", definition: DEF, attachments: ATT, state: "Todo" });
    for (const t of [chore, other]) await store.claimTask(t.id, { agent: "claude-code" });

    expect((await sb(["submit", chore.identifier, "--agent", "claude-code", "--body", "already allowed", "--done"])).code).toBe(0);
    expect((await store.getTask(chore.id))!.state.name).toBe("Done");
    expect((await sb(["submit", other.identifier, "--agent", "claude-code", "--body", "done", "--done"])).code).not.toBe(0);
    expect((await store.getTask(other.id))!.state.name).toBe("In Progress");
  });
});
