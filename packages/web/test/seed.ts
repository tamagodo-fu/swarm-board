// A ledger with the mock's material, written through the core Store (temp DB only).
import type { ImportedInitiative, Store } from "@swarm-board/core";

const INITIATIVES: ImportedInitiative[] = [
  { key: "example-company/O1", name: "顧客の依頼が、届いたその日のうちに片付く" },
  { key: "example-company/KR1-1", name: "主要な業務の流れが、顧客に届ける速さの目標値に達している", parentKey: "example-company/O1", owner: "佐藤", targetDate: "2027-03-31", description: "主要な流れのうち3つ以上で目標値。" },
  { key: "example-company/KR1-2", name: "業務の完了に必要な顧客データがすべて検索できる", parentKey: "example-company/O1", targetDate: "2027-03-31" },
  { key: "example-company/O2", name: "費用が減り、空いた時間が新しい仕事に使われている" },
  { key: "example-company/KR2-1", name: "定型作業にかかる時間を 30% 減らす", parentKey: "example-company/O2" },
  { key: "example-support/KR1-1", name: "サポートの 3 つの流れが、顧客に返す速さの目標値に達している", parentKey: "example-company/KR1-1" },
];

const DEF = (outcome: string, acc: string, form: string) => ({ outcome, acceptance: [acc], deliverableForm: form });
const slack = (title: string, quote?: string) => [{ url: "https://example.slack.com/archives/C001/p1", title, ...(quote ? { quote } : {}) }];

export interface Seeded {
  orgId: string;
  /** identifiers by role */
  def1: string;
  def2: string;
  ask: string;
  review: string;
}

export async function seed(store: Store): Promise<Seeded> {
  const ex = await store.createOrg({ key: "EX", name: "Example" });
  await store.createOrg({ key: "PER", name: "Personal" });
  await store.importInitiatives(ex.id, INITIATIVES);
  for (const p of ["example-hub", "legal-app"]) await store.ensureProject(ex.id, p);

  const def1 = await store.createTask(ex.id, {
    title: "契約書の確認支援: 最初のチームの担当者との初回打ち合わせを設定する",
    description: "法務の A さんから、チームごとの確認支援を頼まれている。",
    project: "legal-app", initiative: "example-company/KR1-1", delegate: "codex", priority: 2,
    attachments: slack("Slack #legal · A さんの投稿", "各チームの契約書の確認を手伝ってほしいです"),
    definition: DEF("初回打ち合わせが予定に入っている状態", "カレンダーに予定がある", "スレッド返信 1 通 + 招待 1 件"),
    premises: ["最初のチームは営業とした"],
  });
  const def2 = await store.createTask(ex.id, {
    title: "グループ名の 64 文字制限: 該当するチームの一覧を作る",
    description: "権限のグループ名が長すぎて作れないチームがある。",
    project: "example-hub", initiative: "example-company/KR1-2", delegate: "codex", priority: 3,
    attachments: slack("Slack #permissions · 11/19 の報告"),
    definition: DEF("該当チームの一覧と短縮名の案", "全チームを確認済み", "スプレッドシート"),
  });
  await store.createTask(ex.id, {
    title: "顧客データの権限方針の案を、11/25 の定例の資料にする",
    description: "担当替えの相談の中で、顧客データを誰がどこまで見られるかを決める必要が出た。",
    project: "example-hub", initiative: "example-company/KR1-2", delegate: "claude-code", priority: 1,
    attachments: slack("Google Docs · 11/18 定例の議事録 §3"),
  });

  const ask = await store.createTask(ex.id, {
    title: "導入事例集(7 件)を 1 本の資料にする",
    description: "利用者の定例(11/24)で配る。", project: "example-hub",
    initiative: "example-company/KR1-1", delegate: "claude-code", priority: 1, state: "Todo",
    attachments: slack("Slack #ops · 11/12 の依頼", "定例で配れる形の事例集がほしいです"),
    definition: DEF("7 件の事例を 1 枚 1 件でまとめたスライド", "7 件すべてに効果がある", "Google スライド 1 本"),
  });
  await store.claimTask(ask.id, { agent: "claude-code" });
  await store.openAsk(ask.id, {
    agent: "claude-code", kind: "question",
    payload: {
      header: "効果の数字", question: "7 件のうち 3 件は、効果の数字が見つかりませんでした。どう扱いますか?",
      options: [{ label: "「未計測」と書いて載せる", description: "7 件そろう" }, { label: "3 件は外して 4 件にする", description: "効果があるものだけ" }],
    },
  });

  const review = await store.createTask(ex.id, {
    title: "担当者リストの更新版を、運用チームのスレッドに送る",
    description: "11/12 に送った一覧は 10 月の開始時点のもの。", project: "example-hub",
    initiative: "example-company/KR1-1", delegate: "claude-code", priority: 2, state: "Todo",
    attachments: slack("Slack #ops · 11/12 に送った一覧のスレッド"),
    definition: DEF("更新版の一覧がスレッドに共有されている", "一覧が最新の体制と一致する", "スレッド返信 1 通"),
  });
  await store.claimTask(review.id, { agent: "claude-code" });
  await store.submitForReview(review.id, "claude-code", {
    output: { to: "#ops の 11/12 のスレッドに返信", body: "お待たせしました。担当者リストの更新版です。" },
    premises: ["管理部門は機能別に 3 名とした"],
    noSlackDraft: "デモ用のデータ",
  });

  const todo = await store.createTask(ex.id, {
    title: "3 チームの試行の結果をまとめ、展開の案にする",
    description: "3 チームの返事がそろうまで動かさない。", project: "example-hub",
    initiative: "example-company/KR2-1", state: "Backlog", attachments: slack("Slack #ops · 試行の開始"),
  });
  void todo;

  // Two completed tasks: one approved first time, one after a FB.
  const finish = async (title: string, fb: boolean) => {
    const x = await store.createTask(ex.id, {
      title, project: "example-hub", initiative: "example-company/KR1-1", delegate: "codex", state: "Todo",
      attachments: slack("Slack #ops"), definition: DEF("済", "済", "Markdown 1 枚"),
    });
    await store.claimTask(x.id, { agent: "codex" });
    await store.submitForReview(x.id, "codex", { output: { body: "v1" } });
    if (fb) {
      await store.act(x.id, "go", { comment: "表を 3 列にして" });
      await store.claimTask(x.id, { agent: "codex" });
      await store.submitForReview(x.id, "codex", { output: { body: "v2" } });
    }
    await store.act(x.id, "go");
  };
  await finish("追加要件を 3 案で比べる", true);
  await finish("週次の議事録を共有する", false);
  return { orgId: ex.id, def1: def1.identifier, def2: def2.identifier, ask: ask.identifier, review: review.identifier };
}
