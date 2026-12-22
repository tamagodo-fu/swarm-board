import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb crux facts", () => {
  it("reports the fixed measures only, with no per-goal task check", async () => {
    const { sb } = await board();
    const got = (await sb(["crux", "facts", "--json"])).json();
    expect(got.goals).toBeUndefined();
    expect(got.done).toMatchObject({ total: 0 });
    expect((await sb(["crux", "facts"])).stdout).toContain("In Review: 0");
  });

  it("refuses a date that is not one", async () => {
    const { sb } = await board();
    expect((await sb(["crux", "facts", "--date", "next week"])).stderr).toMatch(/YYYY-MM-DD/);
  });
});
