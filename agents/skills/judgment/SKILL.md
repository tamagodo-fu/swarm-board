---
name: judgment
description: triage と秘書の判断(ルーティング・定義の下書き・優先度と Goal・大きさ・モデルと effort・秘書の並べ順と振り分け)の規則。runner が呼び出しのたびに、要るファイルだけを読んで prompt に入れる。
---

# 判断の skill

このフォルダは、判断の規則の雛形です。Org ごとの規則は `orgs/<key>/judgment/` にあり、同じ名前のファイルがあればそちらを使います。雛形は書き換えません。runner は呼び出しのたびに、その呼び出しに要るファイルだけを読みます(秘書は `secretary.md` だけ、定義を書かない triage は `definition.md` を読まない)。ファイルを直すと次の判定から効きます。

| ファイル | 判断 | 読む呼び出し |
|---|---|---|
| `triage.md` | triage の役割 | triage |
| `goal.md` | Goal | triage の 1 番 |
| `size.md` | 大きさ(batch / single / split) | triage の 2 番 |
| `definition.md` | 定義の下書き | triage の 3 番(定義を書く時だけ) |
| `priority.md` | 優先度 | triage の 4 番 |
| `model-effort.md` | pane のモデルと effort | triage の 5 番 |
| `routing.md` | just-do / define | triage の 6 番 |
| `secretary.md` | 並べ順と振り分け | 秘書 |

## 書き方の決まり

- 規則だけを if-then の短い箇条書きで、英語で書く。背景・言い換え・長い例は書かない(例は 1〜2 語句まで)。
- 1 ファイルの本文(`---` の部分を除く)は 1,500 字まで。超えると試験が落ち、改善案も出ない。
- 本人の判断ルールと過去の判断は、規則のファイルに書き足さない。triage は `sb rules search` で関係するものだけを差し込む。
- 返す JSON の項目名と安全の決まりはコード(`packages/runner/src/triage-prompt.ts`・`secretary-prompt.ts`)にある。項目を足す時はコードの parse も直す。
- 改善は毎週水曜、台帳の正解データ(triage と秘書の両方)で採点して点が上がった案(または点を下げずに短くした案)だけが Triage に出る。go すると `sb judgment apply` が `orgs/<key>/judgment/` に書く(初回は雛形を写してから。commit はしない)。`sb judgment scores` で点数の推移が見られる。
