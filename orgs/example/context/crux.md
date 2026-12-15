# crux review の前提(Example Org)

crux review の agent が最初に読むファイル。Org ごとに書き換える。

## 正とするもの

ここに挙げたものだけを正とする。戦略・方針・前回の結論は、毎週事実で当て直す仮説として扱う。

- ビジョン: `goals/vision.md`
- 目標: この Org の Initiative(`sb initiatives list`)

## 今の仮説

- (例)問い合わせの一次回答を速くすれば、解約が減る。正本: `notes/strategy.md`

## 大きなタスクを持つ目標

指標が動いた状態を成果にした大きなタスク(ラベル `kr-task`)を、常に 1 件持たせる目標のキー。この節を消すと、その確認はしない。

- `sb crux facts IN-1 IN-2`

## 読む事実の場所

| 何 | どこ |
|---|---|
| 目標ごとの進捗の記録 | `notes/progress/` の直近 7 日 |
| 会議の記録 | `notes/meetings/` の直近 7 日 |
| 決定の記録 | `notes/decisions/` |

## 定点の指標

| 指標 | 出し方 |
|---|---|
| 目標に付いたタスクの割合 | 未完了のタスクのうち Initiative があるものの割合 |
| 直近 7 日の Done のうち Initiative 付きの割合 | `sb crux facts` |
| Done のうち run が 2 回以上の割合 | `sb crux facts` |
| In Review の件数と 72 時間超の件数 | `sb crux facts` |
| 前週の提案が進んだ数 | ラベル `crux-proposal` のうち、状態が進んだもの |
