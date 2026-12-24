import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PREFIX } from "../src/shape.ts";

const GUIDE = join(import.meta.dirname, "..", "..", "..", ".agents", "skills", "swarm-board-work", "SKILL.md");
const read = () => readFileSync(GUIDE, "utf8");

describe(".agents/skills/swarm-board-work: one guide, for every agent kind", () => {
  it("is a skill, so Claude Code and Codex can load it by name", () => {
    expect(read()).toMatch(/^---\nname: swarm-board-work\ndescription: .+\n---\n\n/);
  });
  it("names the acceptance prefixes triage writes, so the agent can find its lines", () => {
    for (const prefix of Object.values(PREFIX)) expect(read()).toContain(prefix.trim());
  });
  it("tells the agent to give a document for a human decision one purpose, with the conclusion and the decision asked for first", () => {
    expect(read()).toMatch(/判断を求める資料は、1 つの資料に 1 つの用途/);
  });
  it("tells the agent to state the facts, with sources, between the conclusion and the proposal", () => {
    expect(read()).toMatch(/次に何が起きているかの事実\(出典つき\)を置き、解決案はその後に書く/);
  });
  it("tells the agent to put a document the person reads in front of them, not only name its path", () => {
    expect(read()).toMatch(/HTML にして `--artifact` で添付し、提出の前に本人の画面でも開く/);
  });
  it("tells the agent to try its search path on a known record early and write down what it did not check", () => {
    expect(read()).toMatch(/既知の資料やレコードを 1 件取れるかを早めに試す/);
    expect(read()).toMatch(/成果物に調べた範囲と未確認の範囲を書く/);
  });
  it("tells the agent to try another allowed way in when a connection or sign-in stops it, and to ask for sign-ins early", () => {
    expect(read()).toMatch(/許可されている別の接続手段や認証済みのブラウザを試す/);
    expect(read()).toMatch(/本人のサインインが要る時は早めにまとめて頼む/);
  });
  it("tells the agent to name in the submission what it left out of the source", () => {
    expect(read()).toMatch(/何を外したかと基準を提出の本文に書く/);
  });
  it("tells the agent to settle the level of the question before it works through the examples it was given", () => {
    expect(read()).toMatch(/それらに共通する仕組みや、それを一例として含む大きな選択/);
  });
  it("tells the agent, asked what the issues are, to answer what decides the proposal before the objections to it", () => {
    expect(read()).toMatch(/採るかどうかを分ける問い\(効くのか、できるのか\)に先に答え/);
  });
  it("tells the agent to write only what the reader can follow and needs", () => {
    expect(read()).toMatch(/読み手がその資料だけで分かることを書く/);
  });
  it("tells the agent to check for itself before it proposes work or asks the person to confirm", () => {
    expect(read()).toMatch(/もう済んでいないか、手元の道具やデータで自分が分からないかを、出す前に確かめる/);
  });
  it("tells the agent to keep a redone version mapped to what the request compares it with", () => {
    expect(read()).toMatch(/作り直した版でも、元の依頼が比べる相手にしたもの/);
  });
  it("tells the agent to take in a chosen option that asks for changes before the next question", () => {
    expect(read()).toMatch(/直す・外すを意味する選択肢が選ばれた時も同じ/);
  });
  it("tells the agent to read the place in the task's source before it asks the person which place is meant", () => {
    expect(read()).toMatch(/聞く前に、タスクの説明・添付・source の URL/);
    expect(read()).toMatch(/source の場所を選択肢の先頭に置き/);
  });
  it("tells the agent to write a question or permission request in what changes for the person, not in code names", () => {
    expect(read()).toMatch(/最初の 1〜2 文に、何が変わり、選ぶとどうなるかを/);
  });
  it("tells the agent to settle who pays and who approves before it asks to send a request that costs money", () => {
    expect(read()).toMatch(/誰の予算で払うか、誰がなぜ承認するか、本人が何を指定するか/);
  });
  it("tells the agent to run an error or a reported symptom down to its cause before it asks or calls the work finished", () => {
    expect(read()).toMatch(/原因を突き止めてから、聞くか提出する/);
    expect(read()).toMatch(/原因まで分からなかった件は「終わった」にせず/);
  });
  it("says that archiving a task nobody holds needs no words of the person", () => {
    expect(read()).toMatch(/誰も持っていないタスクのアーカイブは、本人の言葉が要らない/);
  });
});
