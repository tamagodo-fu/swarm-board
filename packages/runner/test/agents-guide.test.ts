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
});
