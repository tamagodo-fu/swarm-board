# 判断の規則の雛形

このフォルダは、triage と Chief of Staff の判断(ルーティング・定義の下書き・優先度と Initiative・大きさ・モデルと effort・Chief of Staff の並べ順と振り分け・週次の更新の下書き)の規則の雛形です。規則の文はこのフォルダだけに置きます。runner は呼び出しのたびにプロンプトへ入れます。定義と優先度は、単独で呼べる skill(`.agents/skills/swarm-board-define`・`swarm-board-prioritize`)も `sb judgment rules <名前>…` で同じ文を読みます(Org の上書きがあればそちら)。Org ごとの規則は `orgs/<key>/judgment/` にあり、同じ名前のファイルがあればそちらを使います。雛形は書き換えません。runner は呼び出しのたびに、その呼び出しに要るファイルだけを読みます(Chief of Staff は `secretary.md` だけ、定義を書かない triage は `definition.md` を読まない)。ファイルを直すと次の判定から効きます。

| ファイル | 判断 | 読む呼び出し |
|---|---|---|
| `triage.md` | triage の役割 | triage |
| `initiative.md` | Initiative | triage の 1 番 |
| `size.md` | 大きさ(batch / single / split) | triage の 2 番 |
| `definition.md` | 定義の下書き | triage の 3 番(定義を書く時だけ)・`swarm-board-define` |
| `priority.md` | 優先度 | triage の 4 番・`swarm-board-prioritize` |
| `model-effort.md` | pane のモデルと effort | triage の 5 番 |
| `routing.md` | just-do / define | triage の 6 番 |
| `secretary.md` | 並べ順と振り分け | Chief of Staff |
| `weekly-report.md` | Initiative の週次の更新(健康度と本文) | 日曜の下書き |

## 判断を単独の skill に分ける時

`.agents/skills/swarm-board-<名前>/SKILL.md` を足し、`sb judgment rules <名前>` で本文を読ませます。skill に規則の文を写さず、読み方(根拠の集め方と `sb` での書き方)だけを書きます。runner と週次の改善は直さずに済みます。

## 書き方の決まり

- 規則だけを if-then の短い箇条書きで、英語で書く。背景・言い換え・長い例は書かない(例は 1〜2 語句まで)。
- 1 ファイルの本文(`---` の部分を除く)は 1,500 字まで。超えると試験が落ち、改善案も出ない。
- 本人の判断ルールと過去の判断は、規則のファイルに書き足さない。triage は `sb rules search` で関係するものだけを差し込む。
- 返す JSON の項目名と安全の決まりはコード(`packages/runner/src/triage-prompt.ts`・`secretary-prompt.ts`)にある。項目を足す時はコードの parse も直す。
- 改善は毎週水曜、DB の正解データ(triage・Chief of Staff・週次の更新)で採点して点が上がった案(または点を下げずに短くした案)だけが Triage に出る。go すると `sb judgment apply` が `orgs/<key>/judgment/` に書く(初回は雛形を写してから。commit はしない)。`sb judgment scores` で点数の推移が見られる。
