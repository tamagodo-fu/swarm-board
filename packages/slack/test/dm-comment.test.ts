import { waitForWake } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { actionIds, button, ME, setup, STRANGER, working } from "./support.ts";

/** The owner writes in the DM: Slack delivers it with the message's ts. */
let n = 0;
const said = (text: string, user = ME) => ({ user, text, ts: `9${++n}.000` });

/** The newest post. */
const lastPost = (slack: Awaited<ReturnType<typeof setup>>["slack"]) => slack.posted.at(-1)!;

describe("a text in the DM goes to the Chief of Staff", () => {
  it("wakes the runner, so the Chief of Staff (or its quick answer) does not wait for the runner's next look", async () => {
    const { inbox, stateDir } = await setup();
    const woken = waitForWake(stateDir, 5_000);

    await inbox.handleMessage(said("EX-1 はどうなってる?"));

    expect(await woken).toBe(true);
  });

  it("with a card shown, hands over the words with the card as context and leaves the task alone", async () => {
    const { inbox, slack, store, org, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();

    await inbox.handleMessage(said("いや、コメントじゃなくて新しいタスクとして起票して"));

    const lines = await store.listOrgMessages(org.id);
    expect(lines.map((m) => [m.author, m.body])).toEqual([["you", "いや、コメントじゃなくて新しいタスクとして起票して"]]);
    expect(lines[0]!.card).toEqual({ identifier: "EX-1", title: "Aさんへの返信", kind: "definition" });
    expect(slack.posted).toHaveLength(2);
    expect(lastPost(slack).text).toContain("Chief of Staff に送りました");
    expect(actionIds(lastPost(slack).blocks)).toEqual([]);
    const t = (await store.getTask("EX-1"))!;
    expect(t.state.name).toBe("Triage");
    expect((await store.listEvents(t.id)).filter((e) => e.type === "comment")).toHaveLength(0);
  });

  it("the card's own buttons still work afterwards", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信", { initiative: "kr/1" });
    await inbox.sync();
    const card = slack.posted[0]!;
    await inbox.handleMessage(said("別件を起票して"));

    await inbox.handleAction({ user: ME, ...button(card.blocks, "sb_go") });

    expect((await store.getTask("EX-1"))!.state.name).toBe("Todo");
  });

  it.each([
    ["permission", { command: "rm build.log" }],
    ["question", { question: "どちらで送る?", options: [{ label: "メール" }] }],
  ] as const)("a %s ask: the card carries the ask id, and the ask stays open", async (kind, payload) => {
    const { inbox, slack, store, org } = await setup();
    const t = await working(store, org.id, "掃除");
    const ask = await store.openAsk(t.id, { agent: "claude-code", kind, payload });
    await inbox.sync();

    await inbox.handleMessage(said("OK"));

    expect((await store.listOrgMessages(org.id))[0]!.card).toEqual({ identifier: t.identifier, title: "掃除", kind, askId: ask.id });
    expect((await store.getAsk(ask.id))!.status).toBe("open");
    // only a permission needs the owner's button: the note says so
    expect(lastPost(slack).text.includes("カードのボタン")).toBe(kind === "permission");
  });

  it("attaches no card when the item shown no longer waits", async () => {
    const { inbox, store, org, triage } = await setup();
    const t = await triage("Aさんへの返信");
    await inbox.sync();
    await store.act(t.id, "archive");

    await inbox.handleMessage(said("今日の予定は?"));

    expect((await store.listOrgMessages(org.id))[0]!.card).toBeUndefined();
  });
});

describe("texts the Chief of Staff gets", () => {
  it("goes to the Chief of Staff when nothing is shown, and says so", async () => {
    const { inbox, slack, store, org } = await setup();
    await inbox.sync();

    await inbox.handleMessage(said("今日の予定を教えて"));

    expect((await store.listOrgMessages(org.id)).map((m) => [m.author, m.body])).toEqual([["you", "今日の予定を教えて"]]);
    expect(lastPost(slack).text).toContain("Chief of Staff に送りました");
  });

  it("brings the Chief of Staff's reply to the DM once", async () => {
    const { inbox, slack, store, org } = await setup();
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "昨日の話" });
    await inbox.sync();
    await inbox.handleMessage(said("今日の予定は?"));
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "10時に定例です" });

    await inbox.sync();
    await inbox.sync();

    const texts = slack.posted.map((p) => p.text);
    expect(texts.filter((t) => t.includes("10時に定例です"))).toHaveLength(1);
    // lines from before the bot started watching are not replayed
    expect(texts.some((t) => t.includes("昨日の話"))).toBe(false);
  });

  it("does not relay the Chief of Staff's own reports when the owner did not write from Slack", async () => {
    const { inbox, slack, store, org } = await setup();
    await inbox.sync();
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "EX-1 がレビュー待ちで届きました" });

    await inbox.sync();

    expect(slack.posted.some((p) => p.text.includes("レビュー待ちで届きました"))).toBe(false);
  });

  it("stops relaying 15 minutes after the owner's text", async () => {
    let t = Date.parse("2026-11-27T00:00:00Z");
    const { inbox, slack, store, org } = await setup({ now: () => new Date(t) });
    await inbox.sync();
    await inbox.handleMessage(said("今日の予定は?"));
    t += 16 * 60_000;
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "あとで来た報告" });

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
});

describe("logs", () => {
  it("logs the text received and handed over", async () => {
    const { inbox, logs, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    await inbox.handleMessage(said("進めて"));

    expect(logs.some((l) => l.includes("text received") && l.includes("進めて"))).toBe(true);
    expect(logs.some((l) => l.includes("sent to the Chief of Staff") && l.includes("EX-1"))).toBe(true);
  });
});

describe("the card comes back under the Chief of Staff's reply", () => {
  /** A card on screen, a text from the owner, then the Chief of Staff's reply relayed. */
  async function talk(reply: { body: string; refs?: string[] }, env: Awaited<ReturnType<typeof setup>>) {
    const { inbox, store, org } = env;
    await inbox.handleMessage(said("これはどうなった?"));
    await store.addOrgMessage(org.id, { author: "chief-of-staff", ...reply });
    await inbox.sync();
  }

  it("posts the waiting card again below the reply, and leaves no buttons on the old one", async () => {
    const env = await setup();
    const { inbox, slack, store, triage } = env;
    await triage("Aさんへの返信", { initiative: "kr/1" });
    await inbox.sync();
    const first = slack.posted[0]!;

    await talk({ body: "確認します" }, env);
    await inbox.sync();

    const card = lastPost(slack);
    expect(slack.posted.map((p) => p.text)).toEqual([first.text, expect.stringContaining("Chief of Staff に送りました"), "Chief of Staff: 確認します", first.text]);
    expect(actionIds(slack.latest(first.ts)!.blocks)).toEqual([]);
    expect(slack.latest(first.ts)!.text).toContain("下に出し直しました");
    await inbox.handleAction({ user: ME, ...button(card.blocks, "sb_go") });
    expect((await store.getTask("EX-1"))!.state.name).toBe("Todo");
  });

  it("brings the permission the reply talks about, though it is not the head, and keeps it", async () => {
    const env = await setup();
    const { inbox, slack, store, org, triage } = env;
    await triage("急ぎの定義", { priority: 1 });
    const t = await working(store, org.id, "掃除", { priority: 3 });
    await store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { command: "rm build.log" } });
    await inbox.sync();
    const first = slack.posted[0]!;
    expect(first.text).toContain("急ぎの定義");

    await talk({ body: `${t.identifier} が許可を待っています`, refs: [t.identifier] }, env);
    await store.comment(t.id, "台帳が動いても", { kind: "human", name: "you" });
    await inbox.sync();

    const card = lastPost(slack);
    expect(card.text).toContain("掃除");
    expect(actionIds(card.blocks)).toContain("sb_go");
    expect(actionIds(slack.latest(first.ts)!.blocks)).toEqual([]);
  });

  it("takes the latest reply's task when several lines arrive at once", async () => {
    const env = await setup();
    const { inbox, slack, store, org, triage } = env;
    await triage("一件目", { priority: 1 });
    await triage("二件目", { priority: 2 });
    await triage("三件目", { priority: 3 });
    await inbox.sync();
    await inbox.handleMessage(said("三件目を見せて"));
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "二件目の話", refs: ["EX-2"] });
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "三件目はこれです", refs: ["EX-3"] });

    await inbox.sync();

    expect(lastPost(slack).text).toMatch(/^EX-3 三件目/);
  });
});
