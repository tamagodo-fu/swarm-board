import type { OrgMessage } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { asksToResume, cardsByLine, pushedIn } from "../src/chat-cards.ts";

const msg = (seq: number, author: "you" | "chief-of-staff", body: string, refs: string[] = []): OrgMessage => ({
  id: String(seq), orgId: "o", seq, author, body, refs, createdAt: new Date(seq * 1000).toISOString(),
});

describe("which tasks a conversation line gets a decision card for", () => {
  const line = (kind: "you" | "reply" | "report" | "card", refs: string[]) => ({ kind, refs });

  it("puts each task's card under the latest Chief of Staff line that talks about it", () => {
    const lines = [line("reply", ["EX-1", "EX-2"]), line("you", []), line("reply", ["EX-1"])];
    expect(cardsByLine(lines)).toEqual([["EX-2"], [], ["EX-1"]]);
  });

  it("leaves a task's card where it is when a later line would show none", () => {
    const lines = [line("card", ["EX-1"]), line("reply", ["EX-1"])];
    expect(cardsByLine(lines, (_, l) => l.kind === "card")).toEqual([["EX-1"], []]);
  });

  it("shows at most three under one line", () => {
    expect(cardsByLine([line("reply", ["EX-1", "EX-2", "EX-3", "EX-4"])])).toEqual([["EX-1", "EX-2", "EX-3"]]);
  });
});

describe("the tasks you cut in with", () => {
  const talk = (said: string, refs: string[]) => [msg(1, "you", said), msg(2, "chief-of-staff", "下に出します", refs)];

  it.each(["配布のやつ優先して処理したい", "EX-3 を先に見たい", "これを差し込みで", "優先度を上げて"])("takes the reply's tasks when you said %s", (said) => {
    expect(pushedIn(talk(said, ["EX-3"]), 0)).toEqual(["EX-3"]);
  });

  it.each(["EX-3 どうなってる?", "EX-3 の優先度を下げて"])("takes nothing for %s", (said) => {
    expect(pushedIn(talk(said, ["EX-3"]), 0)).toEqual([]);
  });

  it("takes only replies not seen before", () => {
    expect(pushedIn(talk("EX-3 を優先して", ["EX-3"]), 2)).toEqual([]);
  });
});

describe("asking for the one-at-a-time flow again", () => {
  it.each(["ガンガン聞いてくるやつを再開して", "流れ作業を再開して", "次の件を出して"])("takes %s", (said) => {
    expect(asksToResume(said)).toBe(true);
  });

  it.each(["EX-3 の作業を再開して", "EX-3 どうなってる?", "配布のやつ優先して処理したい"])("leaves %s", (said) => {
    expect(asksToResume(said)).toBe(false);
  });
});
