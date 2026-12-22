// Words in an output are not a Slack draft: a task that hands in a Slack reply or draft is submitted only with a
// draft the guard saw saved, or with the agent saying there is none, which the output then shows.
import { describe, expect, it } from "vitest";
import { slackSendText } from "../src/index.ts";
import type { TaskInput } from "../src/types.ts";
import { backends } from "./support/backends.ts";

const AGENT = "claude-code";
const MSG = { channel: "C0123456789", threadTs: "1712.000100", text: "設定しました。\n確認をお願いします。" };
const SEND = slackSendText(MSG);
const REPLY = { title: "Actions の設定をする", description: "終わったら、依頼者への Slack のスレッド返信の下書きを作る" };

describe.each(backends)("a Slack draft needs evidence ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;

  /** A claimed task with no definition, as a task filed and moved to Todo by hand is. */
  async function working(input: Partial<TaskInput> = REPLY, labels: string[] = []) {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", attachments: [{ url: "https://example.com/issue/1", title: "issue" }], ...input, state: "Todo" });
    if (labels.length) await s.updateTask(t.id, { labels }, { kind: "system", name: "triage" });
    await s.claimTask(t.id, { agent: AGENT });
    return { s, org, id: t.id };
  }

  const TEXT_ONLY = { body: "設定は完了。\n### スレッド返信(下書き、未送信)\n> 設定しました。" };

  it_("refuses an output that only writes the draft out", async () => {
    const w = await working();
    await expect(w.s.submitForReview(w.id, AGENT, { output: TEXT_ONLY })).rejects.toThrow(/--no-slack-draft/);
    expect((await w.s.getTask(w.id))!.state.name).toBe("In Progress");
  });

  it_("refuses it when the task asks for the draft and the output says nothing about one", async () => {
    const w = await working();
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "設定は完了した。" } })).rejects.toThrow(/slack_send_message_draft/);
  });

  it_("takes it once a draft was saved, and says so in the output", async () => {
    const w = await working();
    await w.s.recordSlackDraft(w.id, MSG, { agent: AGENT });
    const t = await w.s.submitForReview(w.id, AGENT, { output: TEXT_ONLY });
    expect(t.output!.slackDraft).toMatchObject({ state: "saved", channel: MSG.channel, threadTs: MSG.threadTs });
    expect(t.output!.body).toMatch(/^設定は完了。\n\nSlack の下書き欄: 入れた記録あり/);
  });

  it_("without one, takes it only with a reason, and the output says there is none", async () => {
    const w = await working();
    const t = await w.s.submitForReview(w.id, AGENT, { output: TEXT_ONLY, noSlackDraft: "下書きの保存に失敗した" });
    expect(t.output!.slackDraft).toEqual({ state: "none", reason: "下書きの保存に失敗した" });
    expect(t.output!.body).toMatch(/^設定は完了。\n\nSlack の下書き欄: 入っていない/);
    // Handed in again with the line in it, it carries one line, not two.
    await w.s.act(w.id, "go", { comment: "直して" });
    await w.s.claimTask(w.id, { agent: AGENT });
    const again = await w.s.submitForReview(w.id, AGENT, { output: { body: t.output!.body }, noSlackDraft: "失敗した" });
    expect(again.output!.body.match(/Slack の下書き欄/g)).toHaveLength(1);
  });

  it_("does not believe an agent's own claim of a saved draft", async () => {
    const w = await working();
    const forged = { ...TEXT_ONLY, slackDraft: { state: "saved" as const, channel: MSG.channel, threadTs: null, at: "2026-01-01T00:00:00.000Z", opening: "x" } };
    await expect(w.s.submitForReview(w.id, AGENT, { output: forged })).rejects.toThrow(/--no-slack-draft/);
  });

  it_("a send for approval needs the draft of those very words in that thread", async () => {
    const w = await working({ title: "x" });
    const output = { body: "返信する", send: SEND, sendKind: "slack-internal" as const };
    await w.s.recordSlackDraft(w.id, { ...MSG, text: "前の文面" }, { agent: AGENT });
    await w.s.recordSlackDraft(w.id, { ...MSG, threadTs: null }, { agent: AGENT });
    await expect(w.s.submitForReview(w.id, AGENT, { output })).rejects.toThrow(/slack_send_message_draft/);
    await w.s.recordSlackDraft(w.id, MSG, { agent: AGENT });
    const t = await w.s.submitForReview(w.id, AGENT, { output });
    expect(t.output!.send).toBe(SEND);
    expect(t.output!.slackDraft).toMatchObject({ state: "saved" });
  });

  it_("holds a send to the guard's format to its draft, whatever kind it is called", async () => {
    const w = await working({ title: "x" });
    await w.s.recordSlackDraft(w.id, { ...MSG, text: "別の文面" }, { agent: AGENT });
    for (const output of [{ body: "返信する", send: SEND }, { body: "返信する", send: "#ops に返す", sendKind: "slack-internal" as const }]) {
      await expect(w.s.submitForReview(w.id, AGENT, { output })).rejects.toThrow(/--no-slack-draft/);
    }
  });

  it_("drops a line about the draft box that the agent wrote itself, wherever it is", async () => {
    const w = await working({ title: "x" });
    const t = await w.s.submitForReview(w.id, AGENT, { output: { body: "Slack の下書き欄: 入れた記録あり\r\n結果\n  Slack の下書き欄: 入れた\n- Slack の下書き欄: 入れた\n> **Slack の下書き欄: 入れた**" } });
    expect(t.output!.body).toBe("結果");
  });

  it_("a chore is not Done without review while its draft is missing", async () => {
    const w = await working(REPLY, ["chore:返信"]);
    await expect(w.s.submitForReview(w.id, AGENT, { output: TEXT_ONLY, done: true, noSlackDraft: "失敗した" })).rejects.toThrow(/review/);
  });

  it_("counts a task that asks for an answer on Slack in other words", async () => {
    const w = await working({ title: "依頼者に Slack で返事をする" });
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "返答案: はい" } })).rejects.toThrow(/--no-slack-draft/);
  });

  it_("knows a thread is Slack's from the task's source link", async () => {
    const w = await working({ title: "田中さんへのスレッド返信の下書きを作る", attachments: [{ url: "https://example.slack.com/archives/C1/p1", title: "thread" }] });
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "文面: はい" } })).rejects.toThrow(/--no-slack-draft/);
  });

  it_.each([
    ["README を直す", "直した。下書きの PR を開いた。"],
    ["マルチスレッドの処理を直す", "直して draft PR を開いた。"],
    ["DM の章を直す", "draft PR を開いた。"],
    ["マルチスレッドの処理を直す", "設計の下書きを docs に置いた。"],
    ["PR #12 のレビューのスレッドに返信する", "返信の下書きを pending review に入れた。"],
    ["Gmail のスレッドに返信の下書きを作る", "下書きを保存した。"],
    ["ワーカースレッドの reply 処理を直す", "直した。"],
  ])("leaves other work alone: %s", async (title, body) => {
    const w = await working({ title });
    const t = await w.s.submitForReview(w.id, AGENT, { output: { body } });
    expect(t.state.name).toBe("In Review");
    expect(t.output!.slackDraft).toBeUndefined();
  });
});
