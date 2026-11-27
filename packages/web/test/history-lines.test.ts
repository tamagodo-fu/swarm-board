import type { TaskEvent } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { historyLines } from "../src/view.ts";

let seq = 0;
const ev = (type: TaskEvent["type"], body: string, actor: TaskEvent["actor"] = { kind: "human", name: "you" }): TaskEvent => ({
  id: `e${++seq}`, orgId: "o", taskId: "t", seq, type, actor, body, data: {}, undoable: false, undoesEventId: null, createdAt: "2026-11-26T01:00:00Z",
});

describe("the task's history", () => {
  it("says a decision's reason once: the decision, then your comment", () => {
    const lines = historyLines([ev("rejected", "対象が違う"), ev("comment", "対象が違う")]);
    expect(lines.map((l) => l.text)).toEqual(["棄却", "対象が違う"]);
  });

  it("keeps the reason on the decision when no comment follows it (older history)", () => {
    expect(historyLines([ev("archived", "不要")]).map((l) => l.text)).toEqual(["アーカイブ: 「不要」"]);
  });

  it("shows an agent's final output with its run as the heading and the output as the text", () => {
    const [l] = historyLines([ev("comment", "最終出力(提出) · run 0123abcd\n\n## 結果\n- 一覧", { kind: "agent", name: "codex" })]);
    expect(l!.head).toBe("最終出力(提出) · run 0123abcd");
    expect(l!.text).toBe("## 結果\n- 一覧");
  });
});
