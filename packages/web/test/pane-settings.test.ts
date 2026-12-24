import { describe, expect, it } from "vitest";
import type { TaskEvent } from "@swarm-board/core";
import { paneModelOf, paneModelsOf } from "../src/view.ts";

const line = (body: string, kind: "human" | "system") => ({ type: "comment", body, actor: { kind, name: "x" } }) as TaskEvent;

describe("the pane model the task's detail shows", () => {
  it("offers Fable on an explore task only, and shows it until the person picks another", () => {
    const triaged = [line("pane のモデル: opus — 実装", "system")];
    expect([paneModelsOf([]), paneModelsOf(["kind=explore"])]).toEqual([["sonnet", "opus"], ["fable", "sonnet", "opus"]]);
    expect(paneModelOf(triaged, ["kind=explore"])).toBe("fable");
    expect(paneModelOf([...triaged, line("pane のモデル: sonnet", "human")], ["kind=explore"])).toBe("sonnet");
    expect(paneModelOf(triaged, [])).toBe("opus");
    expect(paneModelOf([line("pane のモデル: fable", "human")], [])).toBe("sonnet");
  });
});
