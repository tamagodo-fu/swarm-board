import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

/** A Chief of Staff call: the human's message of this call, and where the commands log what they wrote. */
function call(said: string) {
  const dir = mkdtempSync(join(tmpdir(), "sb-chief-of-staff-call-"));
  writeFileSync(join(dir, "said.txt"), said);
  const acts = () => {
    try {
      return readFileSync(join(dir, "acts.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { env: { SWARM_BOARD_CHIEF_OF_STAFF_CALL: dir }, acts };
}

const ready = { title: "t", definition: DEF, attachments: ATT };

describe("sb chief-of-staff — what the human told the Chief of Staff in this message", () => {
  it("moves Done back to Todo as the human, marked as said through the Chief of Staff", async () => {
    const c = call("EX-1 はまだ終わってない、Todo に戻して");
    const { store, org, sb } = await board(c.env);
    const t = await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const r = await sb(["chief-of-staff", "move", "EX-1", "Todo", "--said", "EX-1 はまだ終わってない、Todo に戻して", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json().state.name).toBe("Todo");
    const moved = (await store.listEvents(t.id)).find((e) => e.type === "state_changed")!;
    expect(moved.actor).toMatchObject({ kind: "human", name: "you" });
    expect(moved.body).toContain("Chief of Staff 経由");
    expect(moved.body).toContain("Todo に戻して");
    expect(c.acts()).toEqual([expect.objectContaining({ command: "move", task: "EX-1", to: "Todo" })]);
  });

  it("moves off the usual route as the human said: a running task to In Progress → Backlog, and Backlog → In Progress", async () => {
    const c = call("EX-1 は一旦置いて、あとで作業中に戻して");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { title: "t", state: "Todo", definition: DEF });
    await store.claimTask(t.id, { agent: "codex" });

    const put = await sb(["chief-of-staff", "move", "EX-1", "Backlog", "--said", "EX-1 は一旦置いて", "--json"]);
    expect(put.code, put.stderr).toBe(0);
    expect(put.json()).toMatchObject({ state: { name: "Backlog" }, lease: null });

    const back = await sb(["chief-of-staff", "move", "EX-1", "In Progress", "--said", "EX-1 は一旦置いて、あとで作業中に戻して", "--json"]);
    expect(back.json()).toMatchObject({ state: { name: "In Progress" }, heldByHand: true });

    const now = await sb(["chief-of-staff", "now", "EX-1", "--said", "作業中に戻して"]);
    expect(now.code).toBe(1);
    expect(now.stderr).toMatch(/move it to Todo first/);
  });

  it("comments on a task in the human's name", async () => {
    const c = call("EX-1 に「出力はスプシに」と書いておいて");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { title: "t" });

    const r = await sb(["chief-of-staff", "comment", "EX-1", "--body", "出力はスプシに", "--said", "「出力はスプシに」と書いておいて"]);

    expect(r.code).toBe(0);
    const comment = (await store.listEvents(t.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(comment.actor).toMatchObject({ kind: "human", name: "you" });
    expect(comment.body).toMatch(/^出力はスプシに\n\(Chief of Staff 経由/);
    expect(c.acts()).toHaveLength(1);
  });

  it("comments in its own name when it quotes nobody", async () => {
    const c = call("EX-1 はどうなった?");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { title: "t" });

    const r = await sb(["chief-of-staff", "comment", "EX-1", "--body", "EX-2 で手順が変わった"]);

    expect(r.code, r.stderr).toBe(0);
    const comment = (await store.listEvents(t.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(comment).toMatchObject({ actor: { kind: "agent", name: "chief-of-staff" }, body: "EX-2 で手順が変わった" });
    expect(c.acts()).toEqual([{ command: "comment", task: "EX-1", own: true }]);
  });

  it("changes the priority (a word or 0-4)", async () => {
    const c = call("EX-1 の優先度を High にして");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, { title: "t", priority: 3 });

    const r = await sb(["chief-of-staff", "priority", "EX-1", "high", "--said", "優先度を High にして", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json().priority).toBe(2);
  });

  it("sends a Done task back: it waits for an agent without a stop at Todo, and 「今すぐ」 takes it", async () => {
    const said = "EX-1 を差し戻して、今すぐ直して";
    const c = call(said);
    const { store, org, sb } = await board(c.env);
    const t = await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const back = await sb(["chief-of-staff", "move", "EX-1", "In Progress", "--comment", "直して", "--said", said, "--json"]);
    expect(back.code, back.stderr).toBe(0);
    const now = await sb(["chief-of-staff", "now", "EX-1", "--said", said, "--json"]);

    expect(now.code, now.stderr).toBe(0);
    expect(now.json()).toMatchObject({ state: { name: "In Progress" }, priority: 1 });
    expect((await store.listClaimable(org.id)).map((x) => x.id)).toEqual([t.id]);
  });

  it("「今すぐ進めて」 puts a Todo or sent-back task at the head of the runner's line: Urgent, marked now", async () => {
    const c = call("EX-1 何止めてんだよ進めろ");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo", priority: 3 });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.submitForReview(t.id, "claude-code", { output: { body: "v1" } });
    await store.act(t.id, "reject", { comment: "repo を作って" }); // sent back: In Progress, no lease

    const r = await sb(["chief-of-staff", "now", "EX-1", "--said", "進めろ", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ priority: 1, labels: ["今すぐ"], state: { name: "In Progress" }, lease: null });
    expect(c.acts()).toEqual([expect.objectContaining({ command: "now", task: "EX-1" })]);
  });

  it("answers 今すぐ for a task that already runs as done, not as a failure, and writes nothing", async () => {
    const c = call("EX-1 今すぐ進めて");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo", priority: 3 });
    await store.claimTask(t.id, { agent: "claude-code" });

    const r = await sb(["chief-of-staff", "now", "EX-1", "--said", "今すぐ進めて"]);

    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/already running/);
    expect((await store.getTask("EX-1"))!.priority).toBe(3);
    expect(c.acts()).toEqual([]);
  });

  it("refuses 今すぐ for a task that waits on the human's review, and says which move does it", async () => {
    const c = call("EX-1 進めて");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "v1" } });

    const r = await sb(["chief-of-staff", "now", "EX-1", "--said", "進めて"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/chief-of-staff move EX-1/);
    expect(c.acts()).toEqual([]);
  });

  it("writes nothing unless --said quotes the human's message of this call", async () => {
    const c = call("EX-1 どうなってる?");
    const { store, org, sb } = await board(c.env);
    await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const r = await sb(["chief-of-staff", "move", "EX-1", "Todo", "--said", "Todo に戻して"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not in the human's message/);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Done");
    expect(c.acts()).toEqual([]);
  });

  it("writes nothing outside a Chief of Staff call (no message of the human to act on)", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t" });

    const r = await sb(["chief-of-staff", "priority", "EX-1", "urgent", "--said", "急いで"]);

    expect(r.code).toBe(1);
    expect((await store.getTask("EX-1"))!.priority).toBe(0);
  });

  it("makes the human's decisions when their words ask for it: go, approve, archive", async () => {
    const c = call("EX-1 は進めて、EX-2 は承認で、EX-3 はアーカイブして");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, ready);
    const review = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(review.id, { agent: "codex" });
    await store.submitForReview(review.id, "codex", { output: { body: "v1" } });
    await store.createTask(org.id, { title: "要らない" });

    for (const [task, to, said] of [["EX-1", "Todo", "EX-1 は進めて"], ["EX-2", "Done", "EX-2 は承認で"], ["EX-3", "Canceled", "EX-3 はアーカイブして"]] as const) {
      const r = await sb(["chief-of-staff", "move", task, to, "--said", said]);
      expect(r.code, `${task} → ${to}: ${r.stderr}`).toBe(0);
    }
    expect((await store.getTask("EX-1"))!.state.name).toBe("Todo");
    expect((await store.getTask("EX-2"))!.state.name).toBe("Done");
    expect((await store.getTask("EX-3"))!.state.name).toBe("Canceled");
    expect(c.acts().map((a) => a.to)).toEqual(["Todo", "Done", "Canceled"]);
  });

  it("sends back the task the conversation was about, from words that carry no task number, and says so on the task", async () => {
    const c = call("ちょっと言いたいことがあるのでまだ承認できない");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "v1" } });

    const r = await sb(["chief-of-staff", "move", "EX-1", "In Progress", "--comment", "ライトモードも出して", "--said", "まだ承認できない"]);

    expect(r.code, r.stderr).toBe(0);
    expect((await store.getTask("EX-1"))!.state.name).toBe("In Progress");
    const said = (await store.listEvents(t.id)).find((e) => e.type === "feedback")!;
    expect(said.body).toMatch(/^ライトモードも出して\n.*まだ承認できない.*番号の指定なし/);
    expect(c.acts()).toEqual([expect.objectContaining({ command: "move", task: "EX-1", to: "In Progress" })]);
  });

  it("does not move a task on words that name only another task (EX-12 is not EX-1)", async () => {
    const c = call("EX-12 は保留、そのあと進めて");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, ready);

    const r = await sb(["chief-of-staff", "move", "EX-1", "Backlog", "--said", "EX-12 は保留"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/name EX-12, not EX-1/);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
  });

  it("refuses a decision the human's message does not say", async () => {
    const c = call("EX-1 どうなってる?");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, ready);
    const r = await sb(["chief-of-staff", "move", "EX-1", "Todo", "--said", "進めて"]);
    expect(r.code).toBe(1);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
  });

  it("puts a task On Hold until the day the human named", async () => {
    const c = call("これは来年まで置いておいて");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, ready);
    const r = await sb(["chief-of-staff", "move", "EX-1", "Backlog", "--until", "2099-01-05", "--said", "来年まで置いておいて"]);
    expect(r.code, r.stderr).toBe(0);
    expect(await store.getTask("EX-1")).toMatchObject({ resumeOn: "2099-01-05", state: { name: "Backlog" } });
  });

  it("puts a task off, and takes it back, as the human said", async () => {
    const c = call("これは後回しで");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, { ...ready, priority: 2 });

    const off = await sb(["chief-of-staff", "snooze", "EX-1", "--said", "後回しで"]);
    expect(off.code, off.stderr).toBe(0);
    expect((await store.getTask("EX-1"))!.putOffAt).not.toBeNull();

    const back = await sb(["chief-of-staff", "snooze", "EX-1", "--clear", "--said", "後回しで"]);
    expect(back.code, back.stderr).toBe(0);
    expect((await store.getTask("EX-1"))!.putOffAt).toBeNull();
    expect(c.acts().map((a) => a.command)).toEqual(["snooze", "snooze"]);
  });

  it("answers the question an agent waits on, by option or in the human's words", async () => {
    const c = call("A 案でいい。次のは佐藤さんに");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    const first = await store.openAsk(t.id, { agent: "codex", kind: "question", payload: { question: "どれ?", options: [{ label: "A 案" }, { label: "B 案" }] } });

    const byOption = await sb(["chief-of-staff", "answer", "EX-1", "--option", "a", "--said", "A 案でいい"]);
    expect(byOption.code, byOption.stderr).toBe(0);
    expect((await store.getAsk(first.id))!).toMatchObject({ status: "answered", answer: { text: "A 案" } });

    const second = await store.openAsk(t.id, { agent: "codex", kind: "question", payload: { question: "担当は?" } });
    const inWords = await sb(["chief-of-staff", "answer", "EX-1", "--said", "次のは佐藤さんに"]);
    expect(inWords.code, inWords.stderr).toBe(0);
    expect((await store.getAsk(second.id))!).toMatchObject({ status: "answered", answer: { text: "次のは佐藤さんに" } });
    expect((await store.listEvents(t.id)).at(-1)!.body).toContain("Chief of Staff 経由");
    expect(c.acts().map((a) => a.command)).toEqual(["answer", "answer"]);
  });

  it("does not answer a permission: that stays the human's", async () => {
    const c = call("いいよ、許可して");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    const ask = await store.openAsk(t.id, { agent: "codex", kind: "permission", payload: { command: "send" } });

    const r = await sb(["chief-of-staff", "answer", "EX-1", "--said", "許可して"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/permission/);
    expect((await store.getAsk(ask.id))!.status).toBe("open");
    expect(c.acts()).toEqual([]);
  });

  it("does not answer a dialog of the pane: what it grants is the human's to pick, on the card", async () => {
    const c = call("いいよ、進めて");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    const ask = await store.openAsk(t.id, { agent: "codex", kind: "question", payload: { question: "Trust this folder?", options: [{ label: "No" }, { label: "Yes" }], paneDialog: true } });

    const r = await sb(["chief-of-staff", "answer", "EX-1", "--option", "b", "--said", "進めて"]);

    expect(r.code).toBe(1);
    expect((await store.getAsk(ask.id))!.status).toBe("open");
    expect(c.acts()).toEqual([]);
  });

  it("is refused where an agent runs", async () => {
    const c = call("EX-1 を急いで");
    const { store, org, sb } = await board({ ...c.env, SWARM_BOARD_AGENT: "codex" });
    await store.createTask(org.id, { title: "t" });
    const r = await sb(["chief-of-staff", "priority", "EX-1", "urgent", "--said", "急いで"]);
    expect(r.code).toBe(1);
  });

  it("is not reached by its old name, sb secretary", async () => {
    const c = call("EX-1 を Todo に戻して");
    const { store, org, sb } = await board(c.env);
    const t = await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const r = await sb(["secretary", "move", "EX-1", "Todo", "--said", "EX-1 を Todo に戻して"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/unknown command: secretary move/);
    expect((await store.getTask(t.id))!.state.name).toBe("Done");
    expect(c.acts()).toEqual([]);
  });
});

describe("sb chief-of-staff move — approving a send", () => {
  it("follows the setting, and --no-send is for words that say not to send", async () => {
    for (const [flags, state] of [[[], "In Progress"], [["--no-send"], "Done"]] as const) {
      const c = call("EX-1 は送らないで承認して");
      const { store, org, sb } = await board(c.env);
      const t = await store.createTask(org.id, { ...ready, state: "Todo" });
      await store.claimTask(t.id, { agent: "claude-code" });
      await store.submitForReview(t.id, "claude-code", { output: { body: "draft", send: "post it" } });

      const r = await sb(["chief-of-staff", "move", "EX-1", "Done", "--said", "EX-1 は送らないで承認して", ...flags]);

      expect(r.code, r.stderr).toBe(0);
      expect((await store.getTask(t.id))!.state.name).toBe(state);
    }
  });
});

describe("sb chief-of-staff move — no sending against the setting", () => {
  it("has no --send", async () => {
    const c = call("EX-1 は送って承認して");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo" });
    const r = await sb(["chief-of-staff", "move", "EX-1", "Done", "--said", "EX-1 は送って承認して", "--send"]);
    expect(r.code).not.toBe(0);
    expect((await store.getTask(t.id))!.state.name).toBe("Todo");
  });
});
