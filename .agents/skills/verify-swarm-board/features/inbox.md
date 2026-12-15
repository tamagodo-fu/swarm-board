# Inbox

Inbox は、本人の判断を待つもの(定義の下書き・成果物のレビュー・agent の質問・送信の許可)を 1 件ずつ中央のカードに出し、右に残りの一覧を出す。カードのボタンかキーで答えると、台帳のタスクが動き、次の 1 件が出る。

## Sub-features

- `inbox-definition-go`: 定義の下書きを「進める」で承認すると、タスクが Triage から Todo になる。
- `inbox-review-go`: 成果物を「進める」で承認すると、In Review から先へ進む。コメントを付けると差し戻し(In Progress)になり、コメントが history に残る。
- `inbox-question`: agent の質問に選択肢で答える。`a` キーで最初の選択肢。
- `inbox-reject` / `inbox-done` / `inbox-archive` / `inbox-later`: 棄却(R)・完了済み(D)・アーカイブ(X)・後回し(L)。
- `inbox-undo`: `z` で直前の判断を戻す。
- `inbox-pick`: 右の一覧の行(`inbox-row`)を押して、その 1 件を中央に出す。

## How to get to it (user POV)

- 左のナビの `Inbox`(`nav-queue`)。URL は `/<org>/inbox`。
- 起動直後の画面(Org を開くと Inbox が出る)。
- キー: ⌘↵ 進める、R 棄却、D 完了済み、X アーカイブ、L 後回し、z 戻す。

## Driving it with drive.ts and sb

Preconditions:

- 空の台帳に Org `VFY` を作ってある。
- 定義の下書き: `sbv sb $R tasks create --title "検証: 議事録の要点を3行にまとめる" --state Triage --attachment https://example.com/minutes` のあと `sbv sb $R tasks define VFY-1 --outcome "要点3行のメモ" --acceptance "3行ちょうど" --form "テキスト"`。
- 成果物のレビュー: `tasks create --title … --state Todo --outcome … --acceptance … --form …`、`claim <id> --agent claude-code`、`submit <id> --agent claude-code --body "検証の成果物です"`。タスクは In Review になる。
- 質問: Todo のタスクを `claim` してから `ask <id> "どちらにしますか?" --option A --option B --agent claude-code --timeout 2`。exit 124 で戻るが、質問は開いたまま残る。

- **定義の承認(スクリプトあり)。** `node $D $R inbox-approve VFY-1`。中央のカードの `ref` が `VFY-1` で、`go` を押すと `done-line` が出る。`sbv sb $R tasks get VFY-1 --history` で `state: Todo` と `approved_definition	you` の行が増える。証明済み(2026-12-09)。
- **次の 1 件。** 承認の後、中央のカードは次の待ちに替わる。`sbv sb $R inbox next` の先頭と、画面の `current` の `ref` が一致する。
- **成果物の差し戻し。** `current` の `getByRole("textbox", { name: "コメント" })` に書いて `go` を押す。台帳で `In Progress` になり、history に `feedback` の行とコメントが残る。
- **質問への回答。** 質問のカードが出た状態で `a` キーを押す。`sbv sb $R tasks get <id> --history` に回答が残り、`inbox next` から消える。
- **戻す。** 判断の直後に `z`。台帳の状態が元に戻る(定義なら Triage)。
- **証拠。** `<run>/evidence/inbox-approve-before.png` に「定義」のバッジとタスクの題が、`-after.png` に処理済みの行が写る。

## Gotchas

- Inbox の並びは優先度と期限で決まる。種を複数入れると、確かめたい 1 件が先頭に来ないことがある。`inbox-approve` は先頭が指定のタスクでなければ FAIL する。先頭を `inbox next` で確かめるか、他を `L`(後回し)で送る。
- 回答の欄(メッセージ)にフォーカスがある時は、キー操作は文字の入力になる。キーで判断する前に `page.mouse.click` などで欄の外を押す。
- 成果物の承認は、送信が残っている時に `tools.json` の `delivery` に従う。この instance の Org には `tools.json` が無い。送信の振る舞いを確かめる時は、`<run>/state/orgs/VFY/tools.json` を置いてから launch し直し、何が送られなかったかを台帳で確かめる。
- 中央の下の入力欄は Chief of Staff への指示になる。runner が無いので返事は来ない。返事が来ないことを不具合として報告しない。
