import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb crux facts", () => {
  it("names the goals without a large task, with the fixed measures", async () => {
    const { store, org, sb } = await board();
    await store.importInitiatives(org.id, [{ key: "team/KR1", name: "KR1" }, { key: "team/KR2", name: "KR2" }]);
    await sb(["tasks", "create", "--title", "move the metric", "--initiative", "team/KR1", "--label", "kr-task"]);
    const got = (await sb(["crux", "facts", "team/KR1", "team/KR2", "--json"])).json();
    expect(got.goals).toMatchObject([{ key: "team/KR1", tasks: [{ identifier: "EX-1" }] }, { key: "team/KR2", tasks: [] }]);
    expect(got.done).toMatchObject({ total: 0 });
    const text = (await sb(["crux", "facts", "team/KR1", "team/KR2"])).stdout;
    expect(text).toContain("team/KR1\tEX-1");
    expect(text).toContain("team/KR2\t無い");
  });

  it("refuses an unknown goal and a date that is not one", async () => {
    const { sb } = await board();
    expect((await sb(["crux", "facts", "team/KR9"])).stderr).toMatch(/not_found/);
    expect((await sb(["crux", "facts", "--date", "next week"])).stderr).toMatch(/YYYY-MM-DD/);
  });
});
