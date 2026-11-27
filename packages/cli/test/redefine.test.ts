import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb tasks redefine — the agent absorbs the person's comment into the definition", () => {
  it("rewrites the definition of the task the agent holds, and says why in the history", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", goal: "g", definition: DEF, attachments: ATT, state: "Todo" });
    await b.sb(["claim", "EX-1", "--agent", "claude-code"]);

    const r = await b.sb([
      "tasks", "redefine", "EX-1", "--agent", "claude-code",
      "--outcome", "最適なやり方が決まっている",
      "--acceptance", "agent が確かめる: 案が 2 つ以上ある",
      "--form", "メモ",
      "--reason", "本人のコメント「考えるところから」を受けて",
    ]);

    expect(r.code).toBe(0);
    const t = (await b.store.listTasks(b.org.id))[0]!;
    expect(t.definition).toMatchObject({ outcome: "最適なやり方が決まっている", acceptance: ["agent が確かめる: 案が 2 つ以上ある"], deliverableForm: "メモ" });
    const last = (await b.store.listEvents(t.id)).at(-1)!;
    expect(last).toMatchObject({ type: "comment", actor: { kind: "agent", name: "claude-code" } });
    expect(last.body).toContain("考えるところから");
  });

  it("refuses an agent that does not hold the task", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", goal: "g", definition: DEF, attachments: ATT, state: "Todo" });

    const r = await b.sb(["tasks", "redefine", "EX-1", "--agent", "codex", "--outcome", "x", "--form", "y"]);

    expect(r.code).not.toBe(0);
  });
});
