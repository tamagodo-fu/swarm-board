import { describe, expect, it } from "vitest";
import { actionIds, button, ME, setup, STRANGER, working } from "./support.ts";

/** The owner writes in the DM: Slack delivers it with the message's ts. */
let n = 0;
const said = (text: string, user = ME) => ({ user, text, ts: `9${++n}.000` });

/** The choice message the bot posted for a DM text (the newest post). */
const lastPost = (slack: Awaited<ReturnType<typeof setup>>["slack"]) => slack.posted.at(-1)!;

describe("a text in the DM becomes a comment on the item shown", () => {
  it("answers the owner's text with one message of choices", async () => {
    const { inbox, slack, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();

    await inbox.handleMessage(said("もっと短く"));

    expect(slack.posted).toHaveLength(2);
    const choice = lastPost(slack);
    expect(choice.channel).toBe(`D-${ME}`);
    expect(choice.text).toContain("「もっと短く」をどうしますか");
    expect(actionIds(choice.blocks)).toEqual(["sb_cgo", "sb_creject", "sb_carchive", "sb_csecretary"]);
  });

  it("このコメントで進める moves the task on and leaves the comment on it", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信", { initiative: "kr/1" });
    await triage("Bさんへの返信");
    await inbox.sync();
    const item = slack.posted[0]!;
    await inbox.handleMessage(said("宛先に Cさんも"));
    const choice = lastPost(slack);

    await inbox.handleAction({ user: ME, ...button(choice.blocks, "sb_cgo") });

    const t = (await store.getTask("EX-1"))!;
    expect(t.state.name).toBe("Todo");
    const comments = (await store.listEvents(t.id)).filter((e) => e.type === "comment");
    expect(comments.map((e) => [e.actor.kind, e.body])).toEqual([["human", "宛先に Cさんも"]]);
    expect(slack.latest(item.ts)!.text).toContain("済:");
    expect(slack.latest(choice.ts)!.text).toContain("済: このコメントで進める");
    // the next item comes
    expect(JSON.stringify(lastPost(slack).blocks)).toContain("Bさんへの返信");
  });

  it.each([
    ["sb_creject", "Triage", "対象が違う"],
    ["sb_carchive", "Canceled", "もう要らない"],
  ] as const)("%s acts on the task with the comment", async (action, state, text) => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    await inbox.handleMessage(said(text));

    await inbox.handleAction({ user: ME, ...button(lastPost(slack).blocks, action) });

    const t = (await store.getTask("EX-1"))!;
    expect(t.state.name).toBe(state);
    const events = await store.listEvents(t.id);
    expect(events.filter((e) => e.type === "comment").map((e) => e.body)).toEqual([text]);
    if (action === "sb_creject") expect(t.drafting).toBe(true);
  });

  it("a review gets the comment as FB", async () => {
    const { inbox, slack, store, org } = await setup();
    const t = await working(store, org.id, "返信の下書き");
    await store.submitForReview(t.id, "claude-code", { output: { to: "#general", body: "お疲れさまです。" } });
    await inbox.sync();
    await inbox.handleMessage(said("敬語を弱めて"));

    await inbox.handleAction({ user: ME, ...button(lastPost(slack).blocks, "sb_creject") });

    expect((await store.getTask(t.id))!.state.name).toBe("In Progress");
    expect((await store.listEvents(t.id)).some((e) => e.type !== "comment" && e.body.includes("敬語を弱めて"))).toBe(true);
  });

  it.each([
    ["sb_cgo", "allowed"],
    ["sb_creject", "denied"],
  ] as const)("a permission ask: %s → %s, with the comment", async (action, status) => {
    const { inbox, slack, store, org } = await setup();
    const t = await working(store, org.id, "掃除");
    const ask = await store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { command: "rm build.log" } });
    await inbox.sync();
    await inbox.handleMessage(said("ログだけなら良い"));
    const choice = lastPost(slack);
    expect(actionIds(choice.blocks)).toEqual(["sb_cgo", "sb_creject", "sb_csecretary"]);
    expect(JSON.stringify(choice.blocks)).toContain("このコメントで許可");

    await inbox.handleAction({ user: ME, ...button(choice.blocks, action) });

    const after = (await store.getAsk(ask.id))!;
    expect(after.status).toBe(status);
    expect((await store.listEvents(t.id)).filter((e) => e.type === "comment").map((e) => e.body)).toEqual(["ログだけなら良い"]);
  });

  it("a question ask: これで答える answers with the text", async () => {
    const { inbox, slack, store, org } = await setup();
    const t = await working(store, org.id, "調べもの");
    const ask = await store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: "どちらで送る?", options: [{ label: "メール" }, { label: "Slack" }] } });
    await inbox.sync();
    await inbox.handleMessage(said("電話にして"));
    const choice = lastPost(slack);
    expect(actionIds(choice.blocks)).toEqual(["sb_cgo", "sb_csecretary"]);
    expect(JSON.stringify(choice.blocks)).toContain("これで答える");

    await inbox.handleAction({ user: ME, ...button(choice.blocks, "sb_cgo") });

    const answered = (await store.getAsk(ask.id))!;
    expect(answered.status).toBe("answered");
    expect(JSON.stringify(answered.answer)).toContain("電話にして");
  });

  it("ignores a choice made for an item that is no longer shown", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await triage("Bさんへの返信");
    await inbox.sync();
    await inbox.handleMessage(said("古いコメント"));
    const stale = lastPost(slack);
    // EX-1 is handled with the ordinary button; EX-2 is shown now
    await inbox.handleAction({ user: ME, ...button(slack.posted[0]!.blocks, "sb_archive") });

    await inbox.handleAction({ user: ME, ...button(stale.blocks, "sb_carchive") });

    expect((await store.getTask("EX-2"))!.state.name).toBe("Triage");
    expect((await store.listEvents((await store.getTask("EX-2"))!.id)).filter((e) => e.type === "comment")).toHaveLength(0);
  });
});

describe("texts the secretary gets", () => {
  it("goes to the secretary when nothing is shown, and says so", async () => {
    const { inbox, slack, store, org } = await setup();
    await inbox.sync();

    await inbox.handleMessage(said("今日の予定を教えて"));

    expect((await store.listOrgMessages(org.id)).map((m) => [m.author, m.body])).toEqual([["you", "今日の予定を教えて"]]);
    expect(lastPost(slack).text).toContain("Chief of Staff に送りました");
  });

  it("Chief of Staff に送る hands the text to the secretary and leaves the item alone", async () => {
    const { inbox, slack, store, org, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    await inbox.handleMessage(said("これは後で相談"));
    const choice = lastPost(slack);

    await inbox.handleAction({ user: ME, ...button(choice.blocks, "sb_csecretary") });

    expect((await store.listOrgMessages(org.id)).map((m) => [m.author, m.body])).toEqual([["you", "これは後で相談"]]);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
    expect(slack.latest(choice.ts)!.text).toContain("Chief of Staff に送りました");
  });

  it("brings the secretary's reply to the DM once", async () => {
    const { inbox, slack, store, org } = await setup();
    await store.addOrgMessage(org.id, { author: "secretary", body: "昨日の話" });
    await inbox.sync();
    await inbox.handleMessage(said("今日の予定は?"));
    await store.addOrgMessage(org.id, { author: "secretary", body: "10時に定例です" });

    await inbox.sync();
    await inbox.sync();

    const texts = slack.posted.map((p) => p.text);
    expect(texts.filter((t) => t.includes("10時に定例です"))).toHaveLength(1);
    // lines from before the bot started watching are not replayed
    expect(texts.some((t) => t.includes("昨日の話"))).toBe(false);
  });

  it("does not relay the secretary's own reports when the owner did not write from Slack", async () => {
    const { inbox, slack, store, org } = await setup();
    await inbox.sync();
    await store.addOrgMessage(org.id, { author: "secretary", body: "EX-1 がレビュー待ちで届きました" });

    await inbox.sync();

    expect(slack.posted.some((p) => p.text.includes("レビュー待ちで届きました"))).toBe(false);
  });

  it("stops relaying 15 minutes after the owner's text", async () => {
    let t = Date.parse("2026-11-27T00:00:00Z");
    const { inbox, slack, store, org } = await setup({ now: () => new Date(t) });
    await inbox.sync();
    await inbox.handleMessage(said("今日の予定は?"));
    t += 16 * 60_000;
    await store.addOrgMessage(org.id, { author: "secretary", body: "あとで来た報告" });

    await inbox.sync();

    expect(slack.posted.some((p) => p.text.includes("あとで来た報告"))).toBe(false);
  });
});

describe("texts that are not the owner's", () => {
  it("ignores and logs someone else's text", async () => {
    const { inbox, slack, store, org, logs, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();

    await inbox.handleMessage(said("勝手に", STRANGER));

    expect(slack.posted).toHaveLength(1);
    expect(await store.listOrgMessages(org.id)).toHaveLength(0);
    expect(logs.some((l) => l.includes(STRANGER))).toBe(true);
  });

  it("a stranger cannot press the choice", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    await inbox.handleMessage(said("アーカイブして"));

    await inbox.handleAction({ user: STRANGER, ...button(lastPost(slack).blocks, "sb_carchive") });

    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
  });
});

describe("logs", () => {
  it("logs the text received and the choice made", async () => {
    const { inbox, slack, logs, triage } = await setup();
    await triage("Aさんへの返信", { initiative: "kr/1" });
    await inbox.sync();
    await inbox.handleMessage(said("進めて"));
    await inbox.handleAction({ user: ME, ...button(lastPost(slack).blocks, "sb_cgo") });

    expect(logs.some((l) => l.includes("text") && l.includes("進めて"))).toBe(true);
    expect(logs.some((l) => l.includes("EX-1") && l.includes("このコメントで進める"))).toBe(true);
  });
});
