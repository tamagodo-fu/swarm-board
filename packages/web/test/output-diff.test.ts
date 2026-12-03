import type { TaskEvent } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { diffLines, previousOutputOf } from "../src/output-diff.ts";

let seq = 0;
const run = (body: string): TaskEvent => ({
  id: `e${++seq}`, orgId: "o", taskId: "t", seq, type: "comment", actor: { kind: "agent", name: "claude-code" },
  body: `最終出力(提出) · run 0123abcd\n\n${body}`, data: {}, undoable: false, undoesEventId: null, createdAt: "2026-11-26T01:00:00Z",
});

describe("the line diff of two outputs", () => {
  it("marks added and removed lines and keeps the unchanged ones", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });

  it("is all same when nothing changed", () => {
    expect(diffLines("a\nb", "a\nb").every((l) => l.kind === "same")).toBe(true);
  });
});

describe("the previous submission", () => {
  it("is none for the first submission", () => {
    expect(previousOutputOf([run("one")], "one")).toBeNull();
    expect(previousOutputOf([], "one")).toBeNull();
  });

  it("is the submission before the current one", () => {
    expect(previousOutputOf([run("one"), run("two")], "two")).toBe("one");
  });

  it("is the latest one when the current output has no comment of its own", () => {
    expect(previousOutputOf([run("one")], "two")).toBe("one");
  });
});
