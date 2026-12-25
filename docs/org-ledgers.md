# Org ごとの台帳と、Org の引っ越し

複数の Org を 1 つの board で回す時は、Org ごとに SQLite のファイルを分けられます。分けておくと、1 つの Org だけを別のマシンへ移したり、消したりできます。Inbox と Chief of Staff は分けても 1 つのままで、全 Org の判断待ちとタスクをまとめて扱います。

## どの Org がどこにあるかは `ledgers.json` に書く

`SWARM_BOARD_DB` のファイルと同じフォルダに `ledgers.json` があると、server・runner・`sb`・MCP・Slack bot・guard は、それを読んで各 Org の台帳を開きます。無ければ、これまでどおり `SWARM_BOARD_DB` の 1 ファイルに全 Org が入ります。

```json
{
  "orgs": {
    "EX": "ledgers/ex.db",
    "FX": "ssh://board-host"
  },
  "entry": "ledgers/all.db"
}
```

| 書くもの | 意味 |
|---|---|
| `orgs.<KEY>` | その Org の台帳。ファイルのパス(`ledgers.json` のあるフォルダから)か、別のマシンの `ssh://<host>` |
| `entry` | 全 Org をまたぐ Chief of Staff の会話の台帳。全 Org を見る入口のマシンにだけ書く |

- 書き換えは次の読み書きから効きます。runner だけは、増えた Org を見るのに再起動が要ります。
- 台帳の 1 つが開けない時は、その Org を抜いて続け、ログに出します。
- 別のマシンの台帳からは、その Org の分だけを受け取ります。ほかの Org の番号や ID を名乗る行は使わず、ID の持ち主はこのマシンの台帳から先に探します。このマシンの台帳が 1 つでも開けない間は、別のマシンの Org のタスクを画面のボタンで操作できません。別のマシンを 2 つ以上つなぐ時、そのマシンどうしが互いの Org を名乗ることまでは防ぎません。
- `SWARM_BOARD_ONLY_ORG=EX` を付けたプロセスは、EX の台帳だけを開きます。Slack bot はいつもこの形で動くので、bot の DM にほかの Org の番号や題は出ません。

## 1 つのファイルを Org ごとに分ける: `sb org split`

共有のファイルを使ってきた board では、本人が 1 回だけ実行します。先にバックアップを取り、server・runner・Slack bot を止めてください。

```bash
sb backup ~/swarm-board-backups
sb org split
```

Org ごとのファイルと `ledgers.json` を作り、分ける前後の件数・最後の番号・各タスクの状態を突き合わせます。1 件でも違えば何も切り替えません。突き合わせの記録は `<状態フォルダ>/ledgers/split-<時刻>.json` に残ります。元のファイルは読めるまま残り、書き込みは断ります。元のファイルには全 Org の行があるので、要らなくなったら本人が消してください。

## Org を移す: 書き出す、読み込む、消す

どれも本人のコマンドで、agent の pane からは断られます。移す先の swarm-board は同じ版にします。

```bash
# 元のマシン: server・runner・Slack bot を止めてから
sb org export EX ~/ex-out

# 移す先: フォルダを運んで
sb org import ~/ex-out

# 元のマシン: ledgers.json の EX を ssh://<移す先> に書き換えてから
sb org remove EX --exported ~/ex-out
```

- **書き出し**は、台帳・成果物・添付・設定(`orgs/ex/`)をフォルダに入れます。Slack の token と cookie、gh の token、`tools.json` に直書きした認証の値は入れません。フォルダの `README.md` に、移す先で作り直すサインインの一覧と、そのままでは動かない Mac 専用の機能が並びます。`tools.json` の `accounts` にアカウントの名前を書いておくと、一覧にも出ます。
- **読み込み**は、書き出した時と件数・状態・ファイルの数が同じかを確かめてから `ledgers.json` に足します。違う時や、ほかの Org の行が混じっている時は、何も残さずに断ります。その Org の設定が動かすコマンドも表示するので、runner を起こす前に見てください。
- **消す**のは、今の台帳とファイルが、書き出したフォルダにそのまま入っている時だけです。次の時は何も消さずに断ります。
  - 書き出しの後に、台帳・成果物・設定のどれかが変わっていた。止めたまま書き出し直してください。
  - 台帳を開いているプロセスがある。swarm-board の MCP を使っている agent も含みます。
  - 1 つのファイルに、ほかの Org も入っている。
- 消す時は、書き出しに入らないリンクと秘密のファイルも、設定のフォルダと一緒に消えます。過去のバックアップのように、まだその Org が残りうる場所は表示します。
- `ledgers.json` で `ssh://` に向けた後に消す時は、台帳と、runner がその Org について覚えていることだけを消します。成果物・添付・設定は、このマシンの Inbox で見るために残ります。runner が覚えていることは移した先で続きが書かれるので、ここにある分は照らさずに消します。

全 Org をまとめて移す時は、各 Org と会話(`ALL`)を先にすべて書き出し、移す先ですべて読み込みます。消すのはその後で、`ALL`、各 Org の順にします。Org を先に消すと、その Org の話が出てくる回が会話から消え、移す分が減ります。

一部の Org だけを連れて行く時は、会話の書き出しに `--only` を付けます。ほかの Org の話が出てくる回は入りません。この書き出しでは、元の会話は消せません。

```bash
sb org export ALL ~/all-out --only FX --only GX
```

### 移した Org も、元のマシンの Inbox から見る

`ledgers.json` で `ssh://<host>` にした Org は、移した先の runner が動かします。元のマシンの runner は、その Org のタスクの成果物と起動待ちの列を取ってきて、画面で付けた添付を送ります。送り取りはその Org のタスクのフォルダだけです。ssh の設定は README の「起動する」と同じです。

元のマシンの画面で書いたコメントは、移した先の runner が、作業中の agent の pane に打ち込みます。「止める」も、移した先の runner が tab を閉じます。どちらも runner の次の確認(既定で 15 秒ごと)で届きます。

移した先の `tools.json` には `"chiefOfStaff": { "elsewhere": true }` を書きます。全 Org の Chief of Staff は元のマシンにあるので、移した先の runner は自分の Chief of Staff の tab を開かず、Inbox も並べません。その Org の Slack の DM にだけ答えます。

元のマシンでも一部のタスクを動かしたい時は、元のマシンの `tools.json` に `runner.only` を、移した先の `tools.json` に同じ名前で `runner.elsewhere` を書きます。

## 移せる状態を週に 1 回確かめる: `sb org practice`

`ledgers.json` がある board では、runner が週に 1 回、このマシンの各 Org と会話を一時フォルダに書き出し、読み込んで突き合わせ、消します。今の台帳は変わりません。結果は `<状態フォルダ>/org-practice/<KEY>.jsonl` に 1 行ずつ残ります。合わないものがあった時だけ、その Org の Inbox にカードが 1 枚出ます。すぐ試す時は本人が `sb org practice` を実行します。

## Chief of Staff は全 Org で 1 つ

- 画面のチャットと herdr の tab は、全 Org を見る 1 つの Chief of Staff につながります。操作は、そのタスクの Org の台帳にだけ書かれます。新しいタスクは、どの Org のものか決まった時だけ起票します。
- 設定は `orgs/all/` に、Org と同じ形で置きます。`tools.json` の `chiefOfStaff`(`arrangeInbox` など)、`runner.codexOnClaudeLimit`、`projectRoots` と、判断の規則 `judgment/chief-of-staff.md` を読みます。`projectRoots` と `runner.agents` は、省くと全 Org のものを合わせて使います。
- Org の Slack bot の DM は、その Org だけを見る Chief of Staff が答えます。DM のやり取りは、画面の会話にも Org の印付きで出ます。
- `runner.only` のように `--org` で runner を分けて動かす時は、`--org ALL` を付けた 1 つだけが全 Org の Chief of Staff を動かします。
- 判断の規則を本人の扱いから育てる仕組み([判断の規則と agent の改善](learning-loop.md))は Org ごとに動き、全 Org の会話はまだ材料にしません。`orgs/all/judgment/` は手で直します。

## GitHub のアカウントが Org ごとに違う時

`tools.json` に名前だけを書きます(token は書きません)。runner は agent に、`gh` をそのアカウントで実行する書き方を伝えます。ほかの pane のアカウントは切り替わりません。

```json
{ "accounts": { "github": "example-dev", "slackBot": "~/.config/swarm-board/slack.env" } }
```

本人が先に `gh auth login` でそのアカウントにサインインしておきます。
