# sb でのタスク操作

`sb` は、人と agent が端末から台帳を読み書きする CLI。起票・定義の下書き・承認・状態の操作は画面と同じ台帳に入り、画面に再読み込みなしで映る。agent の側の操作(claim・submit・ask)も `sb` で行うので、runner を起動せずに agent を演じられる。

## Sub-features

- `cli-create`: `tasks create` で起票する。agent の Todo には定義(`--outcome`・`--acceptance`・`--form`)が要る。
- `cli-define`: `tasks define` で定義の下書きを書く。Inbox に「定義」が出る。
- `cli-go-reject`: `tasks go` / `tasks reject` で、Inbox の先頭の判断に答える。
- `cli-move`: `tasks move <id> <state>`、`tasks done`、`tasks archive`、`tasks undo`。
- `cli-agent`: `claim` → `submit` で In Review にする。`ask` で質問を開く。
- `cli-read`: `tasks get [--history] [--json]`、`tasks list`、`inbox next`。

## How to get to it (user POV)

- 端末で `sb <サブコマンド>`。使い方は `sb --help`。
- 確かめる時は、instance の台帳に向けた `sbv sb <run> <サブコマンド>` で呼ぶ。

## Driving it with drive.ts and sb

Preconditions:

- Org `VFY` がある。

- **起票。** `sbv sb $R tasks create --title "検証: 起票" --state Triage`。終了コード 0 と `VFY-n	Triage	検証: 起票` の 1 行。
- **定義の下書きから承認。** `tasks define VFY-n --outcome o --acceptance c --form f` のあと `tasks go VFY-n`。`tasks get VFY-n` が `state: Todo` になる。
- **agent を演じる。** `claim VFY-n --agent claude-code` で `In Progress` と lease の行、`submit VFY-n --agent claude-code --body "成果"` で `In Review`。`tasks list --all --brief` の flags に `output` が出る。
- **質問。** `ask VFY-n "どちらにしますか?" --option A --option B --agent claude-code --timeout 2`。exit 124 と `stays open` の行。`inbox next` の先頭が `ask	VFY-n` になる。
- **状態の操作。** `tasks move VFY-n Backlog`、直後に `tasks undo` で元の状態に戻る。
- **画面との一致。** 上の操作の後、`node $D $R look` で Inbox を撮り、同じタスクが出ていることを確かめる。
- **証拠。** コマンド・標準出力・終了コードを `<run>/evidence/cli-*.txt` に残す。

## Gotchas

- `ask` は答えが来るまで待つ。`--timeout` を付けないと、端末が戻らない。
- `claim` の lease には期限がある(既定の TTL)。長く止めた後に `submit` すると、claim が切れていて断られる。その時は `heartbeat` か、`claim` をやり直す。
- `submit` の `--commit` と `--file` は中身が確かめられる。存在しない commit やファイルを渡すと断られる。
- 本人の端末の `sb` は本人の台帳を指す。必ず `sbv sb <run>` を通す。素の `sb` で種を入れると、本人の Inbox にタスクが増える。
