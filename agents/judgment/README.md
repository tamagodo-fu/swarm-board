# 判断の規則の雛形

このフォルダは、runner の判断(triage のルーティング・定義の下書き・優先度と Initiative・大きさ・モデルと effort、Chief of Staff の並べ順と振り分け、週次の更新の下書き、取り込み、自動クローズ、decisions の候補)の規則の雛形です。規則の文はこのフォルダだけに置きます。runner は呼び出しのたびにプロンプトへ入れます。定義と優先度は、単独で呼べる skill(`.agents/skills/swarm-board-define`・`swarm-board-prioritize`)も `sb judgment rules <名前>…` で同じ文を読みます(Org の上書きがあればそちら)。Org ごとの規則は `orgs/<key>/judgment/` にあり、同じ名前のファイルがあればそちらを使います。雛形は書き換えません。runner は呼び出しのたびに、その呼び出しに要るファイルだけを読みます(Chief of Staff は `chief-of-staff.md` だけ、定義を書かない triage は `definition.md` を読まない)。ファイルを直すと次の判定から効きます。

| ファイル | 判断 | 読む呼び出し |
|---|---|---|
| `triage.md` | triage の役割 | triage |
| `initiative.md` | Initiative | triage の 1 番 |
| `size.md` | 大きさ(batch / single) | triage の 2 番 |
| `definition.md` | 定義の下書き | triage の 3 番(定義を書く時だけ)・`swarm-board-define` |
| `priority.md` | 優先度 | triage の 4 番・`swarm-board-prioritize` |
| `model-effort.md` | pane のモデルと effort | triage の 5 番 |
| `routing.md` | just-do / define | triage の 6 番 |
| `project.md` | project(作業するリポジトリ) | triage の 7 番・runner が project の無いタスクを起動する前 |
| `chief-of-staff.md` | 並べ順と振り分け | Chief of Staff |
| `weekly-report.md` | Initiative の週次の更新(健康度と本文) | 日曜の下書き |
| `intake.md` | 起票するか・既に片付いているか | Slack と各入力元の取り込み |
| `auto-close.md` | 外で終わっているか | 自動クローズ |
| `decisions.md` | gbrain の decisions に残す候補 | 月曜の提案 |

## 判断を単独の skill に分ける時

`.agents/skills/swarm-board-<名前>/SKILL.md` を足し、`sb judgment rules <名前>` で本文を読ませます。skill に規則の文を写さず、読み方(根拠の集め方と `sb` での書き方)だけを書きます。runner と規則の採点処理は直さずに済みます。

## 書き方の決まり

- 規則だけを if-then の短い箇条書きで、日本語で書く。背景・言い換え・長い例は書かない(例は 1〜2 語句まで)。JSON の項目名と値、コマンド、パス、置き換え記号はそのまま残す。日本語にしているのは、本人が読んで直せるようにするためである。
- frontmatter の `description` と `used-by` の値は `"` で囲む(囲まないと `: ` を含む値で YAML が壊れる)。
- 1 ファイルの本文(`---` の部分を除く)は 1,500 字まで。超えると試験が落ち、改善案も出ない。
- 本人の判断ルールと過去の判断は、規則のファイルに書き足さない。triage は `sb rules search` で関係するものだけを差し込む。
- 返す JSON の項目名と安全の決まりはコード(`packages/runner/src/` の `triage-prompt.ts`・`chief-of-staff-prompt.ts`・`slack-intake.ts`・`intake-sources.ts`・`auto-close-prompt.ts`・`decisions-proposal.ts`)にある。項目を足す時はコードの parse も直す。
- `shapingReview.enabled: true` の時、runner は DB の判断事例を5分間隔で確認する。初回は過去28日間に採点対象の事例があれば実行する。次からは事例の追加や変更があった時に、前回正常に終わった採点から Org ごとに24時間以上空けて実行する。失敗した時は1時間後に再試行できる。事例の作り方は `packages/runner/src/` の `*-cases.ts` にある。
- 採点の条件を満たした案だけが Triage に出る。go すると `sb judgment apply` が `orgs/<key>/judgment/` に書く。初回は雛形を写してから書き、commit はしない。点数の推移は `sb judgment scores` で確認できる。
- 取り込み・自動クローズ・decisions は、正解が 5 件以上で両側に 2 件以上ある時だけ採点する(足りない時は「件数不足」と出し、その規則ファイルは書き換えない)。点は「残すべき側」と「外すべき側」の正答率の平均。
