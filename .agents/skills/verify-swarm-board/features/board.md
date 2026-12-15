# Board

Board は、Org のタスクを状態ごとのレーン(Draft・Todo・In Progress・In Review・Done・On Hold・Archived)に並べる。カードの追加、状態の変更(ボタンかドラッグ)、peek での中身の確認ができ、CLI や runner による変化も再読み込みなしで映る。List 表示に切り替えても同じタスクが出る。

## Sub-features

- `board-add`: Draft レーンの + から題と根拠の URL でタスクを足す。台帳では Triage になる。
- `board-move-button`: カードの状態ボタン(ラベルが今の状態、状態のアイコン付き)のメニューから別の状態へ動かす。
- `board-move-drag`: カードを別のレーンへドラッグする。
- `board-undo`: 動かした直後の `z` で戻す。
- `board-peek`: カードを押すと右に peek(`detail`)が開き、URL に `?task=VFY-1` が付く。
- `board-list`: `layout-list` で List 表示にする。行は `row`。
- `board-live`: `sb` で状態を変えると、画面のカードがレーンを移る。

## How to get to it (user POV)

- 左のナビの `Board`(`nav-board`)。URL は `/<org>/board`。
- タスクを直接開く URL: `/<org>/board?task=VFY-1`。
- Inbox のカードの「経緯を開く」からも peek に来る。

## Driving it with drive.ts and sb

Preconditions:

- Org `VFY` と、タスクが 1 件以上ある(Inbox の Preconditions の定義の下書きで足りる)。

- **追加(スクリプトあり)。** `node $D $R board-add`。Draft レーン(`lane[data-col="define"]`)の `add` を押し、`add-form` に題と URL を入れて `add-ok`。同じレーンに題のカードが 1 枚出る。`sbv sb $R tasks list --all --brief` に `Triage` の行が増える。証明済み(2026-12-09)。
- **状態ボタン(スクリプトあり)。** `node $D $R board-move VFY-1`。カードの状態ボタンを押し、メニューの `On Hold` を選ぶ。カードが `lane[data-col="backlog"]` に移り、`tasks get VFY-1` が `state: Backlog` になる。証明済み(2026-12-09)。
- **ドラッグ。** `card[data-key="VFY-1"]` を `lane[data-col="backlog"]` へ `dragTo`。台帳の結果は状態ボタンと同じ。
- **peek。** カードを押すと `detail` が開く。URL に `?task=VFY-1` が付き、再読み込みしても開いたまま。
- **外からの変化。** 画面を開いたまま `sbv sb $R tasks move VFY-2 Backlog`。再読み込みなしで、カードが On Hold のレーンに移る。
- **証拠。** `board-add-before.png`・`-after.png`、`board-move-before.png`・`-after.png` と、`tasks get` の状態の行。

## Gotchas

- 台帳の状態の名前と、画面のレーンの名前は違う。Triage は `Draft`(`define`)、Backlog は `On Hold`(`backlog`)。台帳を確かめる時は台帳の名前で読む。
- Done・On Hold・Archived のレーンは新しい順に 10 件までしか出さない。11 件目以降のカードは、展開するまで見つからない。
- Archived(と Canceled)は件数に畳まれる。
- 1440px の幅では、On Hold と Archived のレーンは右の画面外にある。撮る前に `scrollIntoViewIfNeeded()` で写す。写っていない after の画像は証拠にならない。
- 定義の無いタスクを In Progress へ動かすと、agent は起動しない(runner も無い)。「In Progress に置いたのに動かない」は、この instance では正常。
- カードを押すと peek が開く。状態ボタンを押す時は、ボタンそのものを掴む(カードの中央を押さない)。
