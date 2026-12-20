# 入力元の一覧: 本人の ToDo は 9 つの経路から Triage に入る

Triage に載るタスクの入口を、この 1 か所にまとめます。経路は「本人が書く」2 つと「runner が拾う」7 つです。runner が拾う経路は、どれも `claude -p` で読み、本人がやるべき未着手の用件だけを `🔍 検知元` / `🔗 source` / `💬 根拠` の形で起票します。同じ用件は、全タスク(完了・アーカイブ済みを含む)の source の URL と照らして 2 度起票しません。

## 本人が書く経路

| 経路 | 流れ | 設定 |
|---|---|---|
| Inbox のチャット | 画面の入力欄 → Chief of Staff → 既存タスクへのコメント、または新しい Triage タスク | 常に有効 |
| Slack の bot との DM | DM の文 → Chief of Staff(出ている項目は文脈) → Triage か既存のタスク | Slack app が動いていれば有効 |

Chief of Staff は、作業が要る依頼だけを新しいタスクにします。質問には返事だけを返します(`packages/runner/src/chief-of-staff-prompt.ts`)。

## runner が拾う経路

設定は `orgs/<org>/tools.json` です。Slack は `slackIntake`、それ以外は `intake.sources.<名前>` に書いた入力元だけが動きます。頻度は `everyMs`、モデルは `model` で入力元ごとに変えられます。

| 入力元 | 設定の名前 | 既定の頻度 | 何を拾うか |
|---|---|---|---|
| Slack | `slackIntake` | 15 分 | 本人へのメンション・DM、本人の「〜します」の約束 |
| Gmail | `gmail` | 1 時間 | 未読の受信箱で、本人の返事や対応が要るスレッド |
| GitHub | `github` | 1 時間 | 本人に割り当てられた open issue |
| Gemini のメモ | `gemini` | 1 時間 | Google Meet の「Gemini によるメモ」の Doc にある、本人が担当・引き受けたアクションアイテム |
| Apple Notes | `appleNotes` | 1 日 | 更新されたノートにある未完了の本人の作業 |
| Drive | `drive` | 1 日 | 本人に共有され更新されたファイルで、本人への依頼があるもの |
| Calendar | `calendar` | 1 日 | 今後 7 日の予定のうち、本人の準備が要るもの(予定そのものは拾わない) |

### 起票するかの規則は `intake.md`

起票するか・既に片付いているかの規則は、どの入力元も `agents/judgment/intake.md` を読みます。Org の規則(`orgs/<key>/judgment/intake.md`)があれば、そちらを使います。起票したタスクを本人がアーカイブ・取り消ししたか、着手前に完了にしたか、そのまま進めたかを採点の材料にします。採点と改善提案の条件は `agents/judgment/README.md` を参照してください。

### Slack の決まり

- 読めるだけの発言は起票しません。依頼の宛先を、本人(`person`)・他の人(`other`)・分からない(`unclear`)の 3 つに分けて返させ、runner は `person` だけを起票します。迷う件は起票しません。
- 他の人の名前で呼びかけた発言と、他の人の発言への返事は `other` です。グループ DM とチャンネルでは、直前の発言も読んで宛先を決めます。
- 本人の呼ばれ方は `intake.person` から作ります。設定が無いと、名前での見分けは弱くなります。

### Gemini のメモの決まり

- Drive で名前に「Gemini によるメモ」「Notes by Gemini」を含み、前回以降に更新された Doc を読みます。
- 1 つの Doc の中の行ごとに 1 タスクを起票します。出典は Doc の URL と該当の行です。
- runner は、返事のうち次の 2 つを満たす行だけを起票します。
  - 行(`quote`)に本人の呼ばれ方が入っている。呼ばれ方は `intake.person` の `aliases`・名前・括弧内の ID・メールアドレスの各部分から作ります(空白と大文字小文字は無視)。
  - 本人がその会議に出ていた(`attended: true`)。
- 読んだ Doc の ID は覚えておき、次の回からは数えません。
- 同じメモのメールは Gmail の取り込みでは拾いません。Drive の取り込みも、このメモの Doc を読みません。

### 外した入力元

- **Notion**: 対応していません。`intake.sources.notion` が残っていても動かず、起動時の警告に出ます。

## 記録の置き場所

- 状態: `<状態フォルダ>/intake/<org>.<入力元>.json`(読み始めの時刻と処理済みの ID)
- 1 回ごとの記録: `<状態フォルダ>/intake/<org>.runs.jsonl`(Slack は `slack-intake/` の下)
- 集計: `sb intake usage`(日と入力元ごとの回数・起票数・トークン)、`sb kinds`(入力元ごとの起票と誤起票の目安)
