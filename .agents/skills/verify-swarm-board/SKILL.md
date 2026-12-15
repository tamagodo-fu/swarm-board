---
name: verify-swarm-board
description: swarm-board の変更が本物の画面と台帳で動くことを確かめる。使い捨ての server(別の SQLite・state フォルダ・OS が選ぶポート)を起動し、`sb` で種を入れ、Web UI(Inbox・Board・Initiatives)をヘッドレス Chrome で操作して、スクリーンショットと台帳の変化を証拠に残す。web・server・core・cli を直した後に「画面で確かめて」「実際に動くか見て」と言われた時、または自分の修正を納品する前に使う。本人の常駐(server・runner・Slack bot)と DB には触れない。
---

# swarm-board の動作確認

このリポジトリの変更を、試験ではなく本物の server と画面で確かめる手順。手順はすべてリポジトリの根で実行する。`S=.agents/skills/verify-swarm-board/scripts/sbv`、`D=.agents/skills/verify-swarm-board/scripts/drive.ts` と置いて読む。

## 守ること

- 本人の常駐の server(既定 4517)・runner・Slack bot と、`~/.local/state/swarm-board/board.db` には触れない。`sbv` が立てた instance だけを操作する。止める時も `sbv stop` で、自分が起動した PID だけを止める。プロセス名で kill しない。
- runner は起動しない。runner は herdr に本物の Claude Code の pane を開き、外部に書き込みうる。agent の動きを確かめたい時は、`sb claim` / `sb submit` で agent の側を手で演じる。
- 証拠は「操作の前後のスクリーンショット」と「`sb` で読んだ台帳の変化」の 2 つをそろえる。画面だけ、台帳だけでは証明にしない。
- 種の入れ方は、利用者の入口(`sb` の CLI か画面)に限る。DB の SQL を直接書かない。

## Launch: 使い捨ての instance を立てる

```bash
$S launch            # web の src が dist より新しい時は警告が出る。画面の変更を見るなら --build
# RUN=<repo>/.claude/tmp/verify-swarm-board/<時刻>-<pid>
# URL=http://127.0.0.1:<port>
R=<RUN の値>
```

`launch` は次を行い、全部が通った時だけ `RUN=` を出す。

- `<run>/state/` に新しい SQLite の台帳を作る。migration は server が開く時に流れる。
- `SWARM_BOARD_PORT=0` で server を起動する。ポートは OS が選ぶので、並べて複数立てられる。
- ログの `swarm-board: http://127.0.0.1:<port> (db: <run>/state/board.db)` を待つ。
- `GET /api/orgs` が答え、`/` が画面(`<div id="root"`)を返すまで確かめる。

親の環境の `SWARM_BOARD_DATABASE_URL`・`SWARM_BOARD_AGENT_PORT`・`SWARM_BOARD_TASK` などは外して起動する。本人の台帳を指したままにならない。

空の台帳には Org が無いので、続けて種を入れる。

```bash
$S sb $R orgs create --key VFY --name Verify
```

各機能に要る種は `features/` の Preconditions に書いてある。

## Doctor: この instance を操作してよいか

何かおかしい時は、まずこれを実行する。読むだけで何も変えない。

```bash
$S doctor $R
```

`ok` が 4 行(PID が server・ポートをその PID が持つ・台帳が `<run>` の下・`GET /api/orgs`)そろえば操作してよい。`warn packages/web/dist is older than src` は、画面が最新の変更を映していないという意味なので、画面の変更を確かめる時は `$S stop $R` してから `$S launch --build` でやり直す。

## Drive: 画面と CLI の操作

画面は `drive.ts` で操作する。playwright-core(`packages/web` の依存)で、インストール済みの Google Chrome をヘッドレスで使う。

```bash
node $D $R look                    # Inbox を開いてスクリーンショット 1 枚(疎通の確認)
node $D $R inbox-approve VFY-1     # Inbox の先頭の定義の下書きを「進める」で承認
node $D $R board-add               # Board の Draft レーンの + からタスクを追加(SBV_TITLE で題を変えられる)
node $D $R board-move VFY-1        # カードの状態ボタンから On Hold へ
node $D $R initiative-add          # Initiatives で目標を作り、そのページで更新を書く
```

各ジャーニーは、要素が見つからない時、ページのエラーや console の error が出た時に `FAIL` と `<journey>-failed.png` を残して exit 1 で終わる。Org は既定で `vfy`、別の Org は `SBV_ORG=<key>` で渡す。

新しい操作を足す時は、`drive.ts` の `switch` に 1 つ足す。要素は `data-testid`(`current`・`ref`・`go`・`card[data-key]`・`lane[data-col]`・`add`・`add-form`・`add-ok`・`nav-<view>` など)と、ロールと日本語のラベル(`getByRole("textbox", { name: "タイトル" })`)で掴む。座標や並び順に頼らない。testid の一覧は `packages/web/test/e2e.test.ts` の使い方が一番正確。

台帳の側は `sb` で読む。`$S sb $R <sb の引数>` は、その instance の台帳に向けた `sb` になる。

```bash
$S sb $R tasks get VFY-1 --history       # 状態と、誰が何をしたか
$S sb $R tasks list --all --brief
$S sb $R inbox next
```

HTTP の API を直接読む時は `curl "$($S url $R)/api/orgs/VFY/tasks"` のようにする。ただし証明の操作は画面か `sb` で行い、API を叩いて状態を作らない。

## Evidence: 何を残すか

- 置き場所は `<run>/evidence/`。`drive.ts` は `<journey>-before.png` と `<journey>-after.png` をそこに書く。
- 台帳の変化は、操作の前後で `sb tasks get <id> --history` を `tee $R/evidence/<journey>-ledger-{before,after}.txt` で残す。状態の名前(`Triage` → `Todo` など)と、history に増えた行(`approved_definition	you` など)が証拠になる。
- 画面に出たことと、台帳に入ったことの両方を報告に書く。片方しか取れなかった時はそう書く。
- 利用者の道筋で操作する。store の関数や試験用の入口で状態を作って「動いた」とは言わない。種入れ(`orgs create`・`tasks create`・`tasks define`)は前提づくりで、確かめる操作そのものは画面か `sb` で行う。
- 外への送信(Slack・メール・GitHub)は、runner が起こす agent が行う。この手順は runner を起動しないので、承認しても送信は台帳に「送る予定」として残るだけになる。送信を伴う承認を確かめる時は、`sb tasks get --history` の行と server のログを見て、何が起きて何が起きなかったかを書く。
- server は、pane を持つタスクへの指示と「止める」を herdr で pane に届ける。種入れで `sb claim --pane` に本物の pane の ID を渡さない。本人の作業中の pane に文字が届く。

## Cleanup: 片付け

```bash
$S stop $R
```

`stop` は、この run が起動した PID が server である時だけ止め、`<run>/state/`(台帳・添付)を消す。`<run>/evidence/` と `<run>/server.log` は残る。証拠を消す時は、人に確かめてから `<run>` ごと消す。

失敗したやり直しのたびにも `stop` を実行して、ポートと台帳を残さない。`<run>` が分からなくなった時は `ls .claude/tmp/verify-swarm-board/*/server.pid` で、止め忘れの run が分かる。

## 機能の地図

`features/README.md` が索引。どの画面の何を確かめるかと、そのための種・操作・証拠を機能ごとに書いてある。直した機能の入口が地図に複数ある時は、1 つの入口だけで「確かめた」としない。地図と画面が合わなくなったら、地図を直す。
