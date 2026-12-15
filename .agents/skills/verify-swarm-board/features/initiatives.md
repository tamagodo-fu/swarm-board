# Initiatives と Pulse

Initiatives は、Org の目標(Objective・Key Result・自分の取り組み)を木で並べ、目標ごとのページで状態(On track・At risk・Off track)付きの更新を書く場所。Pulse は、週の数字と各目標の最新の状態、週次の報告を新しい順に読む場所。Chief of Staff が書いた更新の下書きは、Inbox に週次の報告として 1 件で届く。

## Sub-features

- `initiative-create`: 「追加」から名前を入れて目標を作る。
- `initiative-update`: 目標のページで更新を書いて保存する。
- `initiative-tree`: 一覧で親子を木で出し、別の親の下へ動かす。
- `board-filter-initiative`: Board を 1 つの目標で絞る。
- `pulse`: 週の数字と、目標ごとの最新の状態を出す。
- `weekly-report`: 下書きの更新を Inbox の 1 件(`report-row`)で読み、直す・断る・まとめて承認する。

## How to get to it (user POV)

- 左のナビの `Initiatives`(`nav-initiatives`)。URL は `/<org>/initiatives`、目標のページは `/<org>/initiatives/<key の / を残したまま>`。
- 左のナビの `Pulse`(`nav-pulse`)。URL は `/<org>/pulse`。
- 端末: `sb initiatives create|update|post|drafts|approve|reject`。

## Driving it with drive.ts and sb

Preconditions:

- Org `VFY` がある。目標は無くてよい。

- **作成と更新(スクリプトあり)。** `node $D $R initiative-add`。`initiative-add` を押し、`initiative-form` の `名前` に入れて `initiative-save`。一覧の行の名前を押してページを開き、`update-add`、`update-form` の textarea に書いて `update-save`。ページに更新が出る。`sbv sb $R initiatives list` に `IN-1	Planned	On track	検証の目標` が出る。証明済み(2026-12-09)。
- **CLI からの更新が画面に出る。** `sbv sb $R initiatives post IN-1 --health at-risk --body "遅れています"`。目標のページと Pulse に At risk が出る。
- **Pulse。** `nav-pulse` を押す。`update` の要素に、目標ごとの最新の更新が出る。
- **証拠。** `initiative-add-before.png`(入力した名前)・`-after.png`(ページの更新)と、`initiatives list` の出力。

## Gotchas

- 目標の key は自動で `IN-1` の形になる。`sb initiatives get` には、この key を渡す。
- 週次の報告(`weekly-report`)の下書きは Chief of Staff(runner)が書く。この instance には runner が無いので、画面の入口からは作れない。下書きを作る利用者向けのコマンドは無い。確かめる時は、確かめられなかったこととして報告する。
- 更新の保存の直後は、ページの `update` の要素が描き直される。最初の要素の文字を待ってから読む。
