import { describe, expect, it } from "vitest";
import { writeStartQueue } from "@swarm-board/cli";
import { button, ME, setup } from "./support.ts";

const later = () => new Date(Date.now() + 60_000).toISOString();

describe("the go reply says whether the task started or where it waits", () => {
  it("adds the start line to the 済 message, and updates it when the runner places or starts the task", async () => {
    const { inbox, slack, store, stateDir, triage } = await setup();
    const t = await triage("請求の基盤の定義", { goal: "kr/1" });
    await inbox.sync();
    const first = slack.posted[0]!;

    await inbox.handleAction({ user: ME, ...button(first.blocks, "sb_go") });

    expect(JSON.stringify(slack.latest(first.ts)!.blocks)).toContain("起動待ち: runner の次の確認");

    writeStartQueue(stateDir, {
      org: "EX", at: later(), maxConcurrent: 4,
      running: ["EX-91", "EX-92", "EX-93", "EX-94"].map((identifier, i) => ({ taskId: `x${i}`, identifier, agent: "claude-code", tab: null, workspace: null })),
      waiting: [{ taskId: t.id, identifier: t.identifier, position: 3, reason: "capacity" }],
    });
    await inbox.sync();
    const waiting = JSON.stringify(slack.latest(first.ts)!.blocks);
    expect(waiting).toContain("起動待ち: 3 番目(同時 4 本が動作中: EX-91, EX-92, EX-93, EX-94)");
    expect(waiting).toContain("sb_undo"); // still undoable

    await store.claimTask(t.id, { agent: "claude-code" });
    writeStartQueue(stateDir, { org: "EX", at: later(), maxConcurrent: 4, running: [{ taskId: t.id, identifier: t.identifier, agent: "claude-code", tab: "w9:t3", workspace: "w9" }], waiting: [] });
    const updates = slack.updated.length;
    await inbox.sync();
    expect(JSON.stringify(slack.latest(first.ts)!.blocks)).toContain("起動しました(herdr の tab w9:t3 · claude-code)");

    await inbox.sync(); // nothing new: no update
    expect(slack.updated.length).toBe(updates + 1);
  });

  it("says nothing about starting for an archive", async () => {
    const { inbox, slack, triage } = await setup();
    await triage("いらない");
    await inbox.sync();
    const first = slack.posted[0]!;

    await inbox.handleAction({ user: ME, ...button(first.blocks, "sb_archive") });

    expect(JSON.stringify(slack.latest(first.ts)!.blocks)).not.toContain("起動");
  });
});

describe("an answered question", () => {
  it("gets no start line: its agent is already running", async () => {
    const { inbox, slack, store, org } = await setup();
    const t = await store.createTask(org.id, { title: "質問中", definition: { outcome: "o", acceptance: ["a"], deliverableForm: "f" }, attachments: [{ url: "https://example.com/x", title: "x" }], goal: "kr/1", state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: "どっち?", options: [{ label: "A" }, { label: "B" }] } });
    await inbox.sync();
    const first = slack.posted[0]!;

    await inbox.handleAction({ user: ME, ...button(first.blocks, "sb_opt_1") });

    expect(slack.latest(first.ts)!.text).toContain("済");
    expect(JSON.stringify(slack.latest(first.ts)!.blocks)).not.toContain("起動");
  });
});
