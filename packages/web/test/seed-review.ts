// Long material for the decision cards: a definition with a long background and a raw mail URL, a review whose
// task came from intake (detected / source / quote) with a long Markdown output, and a permission ask.
import type { Store } from "@swarm-board/core";

export const MAIL_URL = "https://mail.google.com/mail/u/0/#inbox/FMfcgzQXKWbkLmNpRsTvWxYzBcDfGhJkLmNpQrStVwXzBcDfGhJk";
export const SLACK_URL = "https://example.slack.com/archives/C0123456789/p1764312345678900?thread_ts=1764312000.000100&cid=C0123456789";

const REQUEST = "来月の利用者向け説明会に向けて、申し込みから当日の案内までの流れを見直してほしいという依頼が届いた。";
export const BACKGROUND = [
  REQUEST,
  "今の流れは、申し込みのフォーム、確認のメール、前日の案内の 3 つに分かれていて、それぞれ別の担当が手で送っている。前回は確認のメールが 2 日遅れ、当日の会場の案内が届かなかった人が 6 人いた。",
  "元のタスクの全文: 説明会の運営を引き継ぐにあたり、申し込みの受け付け、定員の管理、確認の返信、前日の案内、当日の受付名簿の作成までを 1 つの手順にまとめ、誰が見ても同じように進められる状態にする。定員を超えた場合の断り方と、キャンセル待ちの扱いも決める。",
  "締め切りは説明会の 2 週間前。それより遅れると、案内の文面を直す時間が取れない。",
].join("\n\n");

export const DETECTED = [
  "🔍 検知元: Slack / 2026-11-28T06:12:45.000Z",
  `🔗 source: ${SLACK_URL}`,
  "💬 根拠: 「申し込みの確認が遅れている件、次の回までに手順を直せますか。できれば今週中に案をください」という依頼がスレッドに投稿された",
].join("\n");

export const OUTPUT = [
  "# 提案: 申し込みの確認を自動の返信にする",
  "",
  "確認の返信を申し込みと同時に自動で送り、前日の案内は予約送信にします。手で送る作業は定員を超えた時の連絡だけになります。",
  "",
  "> 申し込みの確認が遅れている件、次の回までに手順を直せますか。",
  "",
  "## いまの流れと困りごと",
  "",
  "- 確認の返信を担当が 1 件ずつ送っている",
  "- 担当が休むと返信が止まる",
  "- 前日の案内の宛先を手で写している",
  "",
  "## 変えること",
  "",
  "| 段階 | いま | これから |",
  "|---|---|---|",
  "| 受け付け | フォーム | フォーム(変えない) |",
  "| 確認 | 手で返信 | 自動の返信 |",
  "| 前日の案内 | 手で送信 | 予約送信 |",
  "",
  "## 進め方",
  "",
  "1. 返信の文面を決める",
  "2. 自動の返信を試す",
  "3. 次の回の申し込みから切り替える",
  "",
  "## 残る心配",
  "",
  "定員を超えた申し込みにも確認の返信が届くため、文面に「受け付けは先着順」と入れます。",
].join("\n");

const org = async (store: Store) => (await store.getOrg("EX")) ?? (await store.createOrg({ key: "EX", name: "Example" }));

/** A definition waiting for approval; its checks repeat the background, as drafts often do. */
export async function seedDefinition(store: Store) {
  return store.createTask((await org(store)).id, {
    title: "説明会の申し込みから当日の案内までを 1 つの手順にまとめる",
    description: BACKGROUND,
    delegate: "claude-code",
    priority: 2,
    attachments: [{ url: MAIL_URL, title: MAIL_URL }],
    definition: {
      outcome: "申し込みから当日の案内までの手順が 1 枚にまとまり、担当が替わっても同じように進められる状態",
      acceptance: [REQUEST, "今の流れは、申し込みのフォーム、確認のメール、前日の案内の 3 つに分かれていて、それぞれ別の担当が手で送っている。定員を超えた場合の断り方と、キャンセル待ちの扱いも決まっている。"],
      deliverableForm: "手順書の Markdown 1 枚と、返信の文面の案 3 通",
    },
  });
}

/** An output waiting for review. */
export async function seedReview(store: Store, body: string = OUTPUT) {
  const t = await store.createTask((await org(store)).id, {
    title: "申し込みの確認が遅れる件の対策案を返す",
    description: DETECTED,
    delegate: "claude-code",
    priority: 1,
    state: "Todo",
    attachments: [{ url: SLACK_URL, title: "Slack" }],
    definition: { outcome: "対策の案がスレッドに返っている", acceptance: ["手順の変更点がある"], deliverableForm: "スレッド返信 1 通" },
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  await store.submitForReview(t.id, "claude-code", { output: { to: "依頼のスレッドに返信", body }, premises: ["フォームは今のものを使い続ける"], noSlackDraft: "デモ用のデータ" });
  return t;
}

export const MESSAGE = Array.from({ length: 14 }, (_, i) => `${i + 1} 行目: 申し込みの確認の返信を自動にする案をまとめました。`).join("\n");

/** An agent waiting for permission to send: where to and the whole text matter. */
export async function seedPermission(store: Store) {
  const t = await store.createTask((await org(store)).id, {
    title: "対策案を依頼のスレッドに送る",
    description: BACKGROUND,
    delegate: "claude-code",
    priority: 1,
    state: "Todo",
    attachments: [{ url: SLACK_URL, title: "Slack" }],
    definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" },
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  await store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "slack_send_message", tool_input: { channel_id: "C0123456789", message: MESSAGE } } });
  return t;
}
