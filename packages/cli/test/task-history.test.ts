import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb tasks get --history shows what happened on the task", () => {
  it("lists the comments and state changes, oldest first, in text and JSON", async () => {
    const b = await board();
    const t = await b.store.createTask(b.org.id, { title: "Reply to legal", definition: DEF, attachments: ATT });
    await b.store.comment(t.id, "法務の返事待ち", { kind: "human", name: "you" });

    const text = await b.sb(["tasks", "get", t.identifier, "--history"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("Reply to legal");
    expect(text.stdout).toMatch(/history:\n[\s\S]*created[\s\S]*comment\s+you\s+法務の返事待ち/);

    const json = (await b.sb(["tasks", "get", t.identifier, "--history", "--json"])).json();
    expect(json.identifier).toBe(t.identifier);
    expect(json.history.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["created", "comment"]));
  });

  it("leaves the plain output as it was", async () => {
    const b = await board();
    const t = await b.store.createTask(b.org.id, { title: "Reply to legal", definition: DEF, attachments: ATT });
    const json = (await b.sb(["tasks", "get", t.identifier, "--json"])).json();
    expect(json.history).toBeUndefined();
  });
});
