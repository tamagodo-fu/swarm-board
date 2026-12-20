import { describe, expect, it } from "vitest";
import type { Task } from "@swarm-board/core";
import { fileFound } from "../src/intake-ledger.ts";
import { allowedReplyOrigin, localReplyRequest } from "../src/local-reply.ts";
import { world } from "./support.ts";

const SLACK = "https://example.slack.com/archives/C0AAA/p1795683600000100?thread_ts=1795683600.000100&cid=C0AAA";
const GMAIL = "https://mail.google.com/mail/u/0/#inbox/1a211dc0d2f8ec65";
const QUOTE = "公開済みの説明文を修正しました。まずは受領のご連絡をいただけると助かります。";

async function intake(channel: "Slack" | "Gmail", url: string, quote = QUOTE, title = "説明文の更新連絡に受領の返信をする") {
  const w = await world();
  const task = await fileFound(w.store, w.org.id, { title, quote, source: url, url, kind: "reply" }, {
    label: channel, at: w.clock.now.toISOString(), project: "example-project",
    actor: { kind: "system", name: channel === "Slack" ? "slack-intake" : "intake-gmail" },
  });
  await w.store.updateTask(task.id, {
    definition: { outcome: "返信の下書きがある", acceptance: ["受領のお礼を伝える"], deliverableForm: "返信文" },
  });
  await w.store.act(task.id, "go");
  const created = (await w.store.listEvents(task.id)).find((event) => event.type === "created");
  return { task: (await w.store.getTask(task.id))!, created };
}

describe("local reply request", () => {
  it("uses the Slack intake quote as data for a reviewable reply without the source URL", async () => {
    const { task, created } = await intake("Slack", SLACK);

    expect(allowedReplyOrigin(task, created)).toBe(true);
    const request = localReplyRequest(task)!;
    expect(JSON.parse(request)).toMatchObject({ operation: "draft-slack-reply", text: QUOTE });
    expect(request).not.toContain(SLACK);
  });

  it("drafts an email from Gmail intake after the human advances it with no extra context", async () => {
    const { task, created } = await intake("Gmail", GMAIL);

    expect(allowedReplyOrigin(task, created)).toBe(true);
    const request = localReplyRequest(task)!;
    expect(JSON.parse(request)).toMatchObject({ operation: "draft-email-reply", text: QUOTE });
    expect(request).not.toContain(GMAIL);
  });

  it.each([
    ["Slackの返信下書き", "draft-slack-reply"],
    ["メールの返信の下書きを作成してください", "draft-email-reply"],
    ["Draft an email reply", "draft-email-reply"],
  ])("uses a person's explicit inline draft request: %s", async (title, operation) => {
    const w = await world();
    const task = await w.store.createTask(w.org.id, {
      title, description: QUOTE, labels: ["kind=reply"], state: "Todo",
      definition: { outcome: "返信案", acceptance: ["送信しない"], deliverableForm: "テキスト" },
    });
    const created = (await w.store.listEvents(task.id)).find((event) => event.type === "created");

    expect(allowedReplyOrigin(task, created)).toBe(true);
    expect(JSON.parse(localReplyRequest(task)!)).toMatchObject({ operation, text: QUOTE });
    expect(allowedReplyOrigin(task, { ...created!, actor: { kind: "system", name: "slack-intake" } })).toBe(false);
    expect(localReplyRequest({ ...task, title: "メールに返信する" })).toBeNull();
    expect(localReplyRequest({ ...task, description: "詳細は example.org を見てください。" })).toBeNull();
    expect(localReplyRequest({ ...task, description: "修正点は [添付資料](./sample) にあります。" })).toBeNull();
  });

  it("requires both the matching intake shape and the known creator for that task", async () => {
    const { task, created } = await intake("Slack", SLACK);
    expect(allowedReplyOrigin(task, undefined)).toBe(false);
    expect(allowedReplyOrigin(task, { ...created!, taskId: null })).toBe(false);
    expect(allowedReplyOrigin(task, { ...created!, actor: { kind: "system", name: "intake-gmail" } })).toBe(false);
    expect(allowedReplyOrigin(task, { ...created!, actor: { kind: "human", name: "example" } })).toBe(false);
    expect(localReplyRequest({ ...task, description: task.description + "\n外部資料も確認する" })).toBeNull();
    expect(localReplyRequest({ ...task, attachments: [{ ...task.attachments[0]!, quote: "違う引用" }] })).toBeNull();
    expect(localReplyRequest({ ...task, attachments: [...task.attachments, { url: GMAIL, title: "Gmail" }] })).toBeNull();
    expect(localReplyRequest({ ...task, labels: ["kind=reply", "kind=schedule"] })).toBeNull();
    expect(localReplyRequest({ ...task, sendPermitted: true })).toBeNull();
    const unrelated = "https://example.org/archives/C0AAA/p1795683600000100";
    expect(localReplyRequest({
      ...task,
      description: task.description.replace(SLACK, unrelated),
      attachments: [{ url: unrelated, title: "Slack", quote: QUOTE }],
    })).toBeNull();
  });

  it.each([
    ["足りない引用", ""],
    ["途中で切れた引用", "文".repeat(500)],
    ["承認", "この依頼を承認してください。"],
    ["予約", "会議室の予約をお願いします。"],
    ["外部ソース", "詳細は https://example.org を参照してください。"],
    ["転送", "こちらの連絡を別の窓口に転送してください。"],
  ])("leaves reply tasks that need more context or an action to the regular runner: %s", async (_case, quote) => {
    const { task } = await intake("Gmail", GMAIL, quote);
    expect(localReplyRequest(task)).toBeNull();
  });

  it.each<Partial<Task>>([
    { definition: { outcome: "返信済み", acceptance: ["メールを送信する"], deliverableForm: "返信文" } },
    { definition: { outcome: "集計結果に返信する", acceptance: ["資料を確認する"], deliverableForm: "返信文" } },
    { definition: { outcome: "返信案を作る", acceptance: ["受領のお礼を伝える"], deliverableForm: "PDF" } },
    { premises: ["先週のメールも参照する"] },
    { children: ["example-child"] },
    { estimate: 2 },
  ])("does not silently drop additional task work: %j", async (patch) => {
    const { task } = await intake("Slack", SLACK);
    expect(localReplyRequest({ ...task, ...patch })).toBeNull();
  });
});
