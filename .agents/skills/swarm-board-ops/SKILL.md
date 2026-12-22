---
name: swarm-board-ops
description: 導入済みの swarm-board を日々運用する人を手伝う。起票、Inbox の片付け、タスクの状態の確認と操作、tools.json での機能の追加、判断の規則を育てる、ログの確認と再起動、止まった時の原因の切り分け。「タスクを足して」「何が詰まってる?」「runner が動かない」「この機能を有効にしたい」「再起動して」と言われた時に使う。導入がまだなら swarm-board-setup を使う。
---

# swarm-board の運用

導入が済んだ swarm-board を、本人と一緒に回す。DB が正本なので、状態は推測せず `sb` で読んでから答える。

この Org の追記: 始める前に `sb skills extra swarm-board-ops` を実行する。本文が返ったら、この手順と一緒に従い、食い違う時は追記に従う。

## 守ること

- 人の判断(定義の承認・FB・output の承認・外への送信の許可)は、本人の言葉が無い限り代わりに下さない。`sb tasks go` / `reject` / `archive` は、本人がそう言った時だけ使う。
- `tools.json` を書き換える前と、常駐プロセスを再起動する前に、何をするかを見せて了承を取る。
- `sb` は `SWARM_BOARD_DATABASE_URL`(Postgres)、無ければ `SWARM_BOARD_DB` の DB を見る。server も runner も同じ規則なので、これらの値が server と同じか先に確かめる(違うと別の DB を見る)。Org は `--org KEY` か `SWARM_BOARD_ORG` で決める。隣に `ledgers.json` があれば、台帳は Org ごとのファイルか別のマシンにある(`docs/org-ledgers.md`)。Org を分ける・移す・消す `sb org …` は本人が実行するので、コマンドを渡す。

## 1. 仕事を足す

```bash
sb tasks create --title "競合 3 社の料金表を集める" --project <project>
sb tasks create --title "..." --description "..." --due 2026-12-05 --attachment https://... --project <project>
```

- 起票の前に `sb tasks list` を見る。開いているタスクが同じ仕事を含むなら、起票せず、そのタスクを本人に伝える。
- 既定は Triage。runner が定義の下書きを作り、本人の Inbox に届ける。
- `--project` は、agent が作業するフォルダの名前。起票する人が、内容から判断して付ける(本人に聞かない)。書いてあるファイルやフォルダがあるリポジトリ、同じ Initiative のタスクが使っているリポジトリが手がかりになる。
- どのリポジトリにも属さない雑務は `--project` を付けない。runner が起動の直前に内容から判定し直し、それでも無ければ専用の空フォルダ(`<projectRoots の最初>/swarm-board-work/<識別子>`)で起動する。
- 起票済みのタスクには `sb tasks project EX-8 <フォルダ名>` で付ける(agent が書けるのは空の時だけ)。
- `--project` に書いた名前のフォルダが `tools.json` の `projectRoots` の下に無いと、agent は起動しない。
- 根拠(元のメール・Issue・議事録)の URL は `--attachment` で付ける。定義が正確になる。
- 画面では、Board の Triage と Backlog の列の「+」からも起票できる(既にある project だけ選べる)。

## 2. Inbox を片付ける

本人が判断するのは、Inbox に 1 件ずつ並ぶ次の 3 種類だけ。

| 種類 | 本人がすること |
|---|---|
| 定義 | 何ができたら終わりか(成果・受け入れ基準・形)を見て、進めるか直す |
| 質問 | agent が決められなかったことに答える |
| 納品前レビュー | output を見て承認するか、FB を書いて差し戻す。送る中身がある output は「承認して送る」(agent が起き直し、届いたことを確かめてから Done)か「承認だけ」(Done になり、本人が送る)を選ぶ。主ボタンと「完了」は `tools.json` の `delivery` に従う。送っている途中のコメントや「止める」で送る許可は取り消される。それ以外は承認しても何も送られない |

画面の操作は ↵ か ⌘↵(主ボタン: 進める・完了・修正など)・r(棄却)・x(アーカイブ)・Esc(Board で開いたタスクを閉じる)。コメントを付けて進めると、そのまま agent への次の指示になる。Slack の bot を入れていれば、同じ Inbox を DM で回せる。

本人に頼まれて状況を伝える時は、`sb inbox next --json` と `sb tasks list --json` を読んで、待っているものから順に短く伝える。

## 3. 状態を見る・タスクを動かす

```bash
sb tasks list [--state Todo] [--project P]       # 一覧
sb tasks get EX-8 --history                      # 経緯(依頼・定義・質問・FB・output)を古い順に
sb kinds                                         # 種類ごと・起票元ごとの件数(直近 7 日)
sb intake usage                                  # 取り込みの回数とトークン
sb judgment scores                               # 判断の規則の点数と推移
```

| したいこと | コマンド |
|---|---|
| 後回しにする(Inbox と起動順の最後尾へ。戻すのは `--clear`) | `sb tasks snooze EX-8` |
| 状態を変える(どの状態へも動かせる) | `sb tasks move EX-8 Backlog --comment "理由"` |
| 直前の操作を取り消す | `sb tasks undo` |
| 次の pane のモデル・effort | `sb tasks model EX-8 opus` / `sb tasks effort EX-8 high` |
| 終わったことにする | `sb tasks done EX-8 --comment "..."` |

タスクを担当している agent が自分のタスクを動かす時は `sb tasks state`(`swarm-board-work` の「担当タスクの状態を動かす」)。

`sb tasks move` は、ふつうのルート(README の図)に無い移動もできる。定義の無いタスクも Todo にできる。本人に伝える副作用は次のとおり。

- 作業中のタスクを In Progress 以外へ動かすと、agent は止まる(確保と質問が取り消される)。Todo へ動かすと、起こし直される。
- In Review からと、コメントを付けた Done から In Progress へ動かすと、差し戻しになり agent が起きる。それ以外から In Progress へ動かすと agent は起きない。起こすには Todo へ動かす。
- 手で In Review にしたタスクは output が無い。`sb tasks go` で Done、`--comment` を付けると差し戻しになる。

## 4. 機能を足す

`orgs/<key>/tools.json` にキーを足すと、その Org で有効になる。runner の再起動の後に効く。使えるキーと意味は README.md の「機能を足す」と、`packages/runner/src/org-config.ts` の `OrgConfig` が正本。足す前に、本人に値(Slack のユーザー ID、取り込む入力元、社内ドメインなど)を聞く。取り込みの詳細は `docs/intake-sources.md`。

`sandbox.intakeTasks`(取り込み由来のタスクの pane を閉じ込める)は、server と runner の両方に `SWARM_BOARD_AGENT_PORT` も要る。準備の手順は README.md の「取り込み由来のタスクを閉じ込める」。起動しない時は、runner の alert に理由が出る。

## 5. 判断の規則を育てる

定義の下書き・大きさ・重要度・振り分けの判断は、「判断の規則」に従う。雛形は `agents/judgment/`、Org ごとに育った規則は `orgs/<key>/judgment/`。

- `shapingReview.enabled: true` にすると、5分間隔で判断事例を確認する。初回は過去28日間に採点対象の事例があれば実行する。次からは事例の追加や変更があった時に、前回正常に終わった採点から Org ごとに24時間以上空けて実行する。失敗した時は1時間後に再試行できる。`shapingReview.hour` は無視する。
- 前回の改善タスクを起票した後、2件以上のタスクにそれぞれ指摘が付き、既存の改善タスクがすべて Done または Canceled なら、skill とプロンプトの改善タスク(`kind=improve-agents`)を Todo に立てる。初回は直近14日間の指摘が対象になる。規則の採点から24時間経っているかにかかわらず起票できる。
- `shapingReview.evolution: true` を追加すると、初稿の差し戻しの集計と、未使用の事例での改善案の比較が有効になる。詳しくは `docs/learning-loop.md` を読む。
- 採点の結果は `~/.local/state/swarm-board/shaping/reviews/<org>/` の日付ごとのファイルと `sb judgment scores` で確かめる。次の採点時期の判定に使う状態は同じフォルダの `activity-state.json` にある。
- 本人が改善案を進めると、agent が `sb judgment apply <proposal id>` で `orgs/<key>/judgment/` に書く。雛形は書き換わらない。
- 定義の下書きや優先度付けだけを頼まれたら、`swarm-board-define`・`swarm-board-prioritize` を使う。
- 規則を手で直したい時は、`orgs/<key>/judgment/` の同じ名前のファイルを直す。

skill も同じ考えで分ける。`.agents/skills/` は公開の手順で、この Org だけの手順(本人の好み、社内の資料の場所、固有名詞)は `orgs/<key>/skills/<skill の名前>/SKILL.md` に追記として書く。公開の手順は書き換えない。追記は公開の手順の後に読まれ、食い違う時は追記が勝つ。runner は起動する agent の最初のプロンプトに入れ、人が頼む skill は `sb skills extra <skill の名前>` で読む。`orgs/` は公開の repo に入らない。Org 全体の決まりは `orgs/<key>/instructions.md` に書く。

## 6. ログと再起動

| プロセス | ログ | launchd のラベル |
|---|---|---|
| runner | `~/.local/state/swarm-board/runner.log` | `com.swarm-board.runner` |
| server | `~/.local/state/swarm-board/server.log` | `com.swarm-board.server` |
| Slack bot | `~/.local/state/swarm-board/slack.log` | `com.swarm-board.slack` |

- runner のログは、1 周ごとに 1 行の JSON(`started` / `stalled` / `expired` / `closed` など)と、取り込み・triage・Chief of Staff の行が出る。起動の直後に `tools.json` の設定の問題が出ていないかを見る。
- 再起動(了承を取ってから): `launchctl kickstart -k gui/$(id -u)/com.swarm-board.runner`。手で起動している時は、その pane で止めて起動し直す。
- runner を再起動しても、動いている agent の pane は閉じない。Chief of Staff の chat の tab は、開き直すと新しい規則を読む。
- コードを更新した後は、`pnpm install` と `pnpm --filter @swarm-board/web build` の後に、3 つとも再起動する。
- バックアップと復元は README の「バックアップ」に従う。`sb backup` と `sb restore` は本人が実行する(agent の pane からは断られる)ので、本人にコマンドを渡す。

## 7. 止まった時の切り分け

| 症状 | 見るところ |
|---|---|
| Todo のまま始まらない | 画面の起動待ちの理由。`projectRoots` の下に project のフォルダがあるか、同時実行の上限(`runner.maxConcurrent`、既定 4)に達していないか |
| runner が agent を起動しない | `ANTHROPIC_API_KEY` が runner の環境にあると起動しない。runner が herdr の中、または herdr が見える PATH で動いているか |
| agent が途中で止まった | runner は、提出も質問もせずに止まった pane を一度促し、続けば止めて Todo に戻す。使用量の上限に当たった時は、そのモデルを解除まで使わない。ログの `stalled` / `nudged` を見る |
| agent の pane が確認で止まった | hook に届かない確認(Claude Code のフォルダの信頼など)は、runner が Inbox の質問のカードにする(ログの `blocked`)。カードで選ぶと pane に打ち込まれる。読めない画面(サインインなど)のカードは、herdr の tab で答える。`sb helper` の pane と Chief of Staff の tab は、その場で答える。フォルダの信頼なら、`projectRoots` と状態フォルダを含むフォルダ(ホームなど)で Claude Code を一度開いて信頼しておくと、もう出ない |
| 確保(lease)が切れて戻る | agent が `sb heartbeat` を出しているか。`sb: command not found` なら、PATH に `sb` が無い |
| 1 つの Org だけ画面に出ない | `ledgers.json` のその Org の置き場所。ログの `going on without the ledger at` の行。`ssh://` なら、そのマシンにつながるか |
| 画面と `sb` で中身が違う | `SWARM_BOARD_DATABASE_URL`・`SWARM_BOARD_DB`・`SWARM_BOARD_PG_SCHEMA` が server と `sb` で同じか |
| 取り込みが動かない | `tools.json` の `intake` と `intake.person`、使うコネクタ(Gmail など)と `gh` のログイン。ログの `ALERT` 行 |
| 外への送信が止まる | guard の hook が、許可の無い送信を止めて Inbox に許可の依頼を出している。中身と宛先を読んで、許可か拒否を答える。拒否した時と下書きの指定の時は、納品前レビューの下書きを本人が送る |
