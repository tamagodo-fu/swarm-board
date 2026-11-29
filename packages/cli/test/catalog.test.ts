import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb inbox / orgs", () => {
  it("inbox next gives the one item waiting on you", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "define me", definition: DEF, attachments: ATT });
    const r = await sb(["inbox", "next", "--json"]);
    expect(r.json()).toMatchObject({ kind: "definition", task: { identifier: "EX-1" } });
    expect((await sb(["inbox", "next"])).stdout).toMatch(/^definition\tEX-1\tdefine me/);
  });

  it("inbox next says so when nothing is waiting", async () => {
    const { sb } = await board();
    const r = await sb(["inbox", "next", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toBeNull();
  });

  it("orgs create adds an org that tasks can be filed in", async () => {
    const { sb } = await board();
    expect((await sb(["orgs", "create", "--key", "PER", "--name", "Personal"])).code).toBe(0);
    expect((await sb(["orgs", "list"])).stdout).toBe("EX\tExample\nPER\tPersonal\n");
    await sb(["tasks", "create", "--org", "PER", "--title", "gym"]);
    expect((await sb(["tasks", "list", "--org", "PER", "--json"])).json()[0].identifier).toBe("PER-1");
  });
});
