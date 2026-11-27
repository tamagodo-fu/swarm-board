# swarm-board

人の判断を 1 か所に集めて、種類の違う coding agent を何十体も並べて回すための、ローカルで完結する board です。[Vercel Board](https://vercel.com/blog/introducing-vercel-board) と同じく、agent がタスクを取り・進め・報告する台帳を持ちます。swarm-board はそれを手元の SQLite 1 ファイルで動かし、人の承認を流れの真ん中に置きます。

> Vercel とは関係のない個人の OSS です。考え方は参考にしていますが、コードと名前は流用していません。

## なぜ作ったか: 人が律速になる前に、判断の入口を 1 つにする

Claude Code の作者の Boris Cherny は、手元の 5 セッションに web の 5〜10 セッションを足して、並列で Claude を回していると語っています([InfoQ](https://www.infoq.com/news/2026/01/claude-code-creator-workflow))。1 人の orchestrator が 10 体前後を見る運用です。

これを 100 体の規模に広げると、詰まるのは agent ではなく人です。どの pane が何を待っているか、どれを承認したか、何を前に言ったかを、人の頭では追い切れません。swarm-board は、人と最先端の AI の得手不得手を次のように分け、その境目を台帳とプロトコルにしました。

| | 人が得意で、責任を持つこと | AI が得意なこと |
|---|---|---|
| 何を作るか | output の定義(何ができたら終わりか)を決める | 定義の下書きを作り、足りない前提を質問にする |
| 進め方 | — | 調べる・作る・自分で確かめる(受け入れ基準のうち「agent が確かめる」行) |
| 良し悪し | 出てきた output に FB を返す | FB をそのまま次の指示として読み、直して出し直す |
| 外への影響 | 送信・投稿・公開を承認する | 送りたい内容を下書きとして出し、承認まで待つ(guard の hook が外への書き込みを止める) |
| 記憶 | — | 人の過去の判断を「判断ルール」として検索し、同じ質問を繰り返さない |

人の操作は、Inbox に 1 件ずつ並ぶ判断待ちに「進める・棄却・アーカイブ」で答えることだけです。agent が何体いても、人が見る場所は Inbox の 1 つで済みます。

## 全体の構成

```mermaid
flowchart LR
  human(("人"))

  subgraph ui["人の入口"]
    web["Web UI<br/>Inbox / Board / Goals"]
    slack["Slack bot<br/>(任意)"]
  end

  subgraph local["手元の Mac"]
    server["server<br/>(HTTP API・変化の配信)"]
    store[("台帳<br/>SQLite / Postgres")]
    runner["runner(常駐)<br/>起動・確保の回収・秘書・取り込み"]
    subgraph herdr["herdr"]
      cc["Claude Code"]
      cx["Codex(任意)"]
      gk["Grok(任意)"]
    end
    orgs["orgs/&lt;org&gt;/<br/>指示・コンテキスト・tools.json"]
  end

  sources["取り込み元(任意)<br/>Gmail・GitHub・Calendar など"]

  human --> web & slack
  web <--> server
  slack <--> store
  server <--> store
  runner <--> store
  runner -- "タスクごとに tab を開いて起動" --> herdr
  orgs -. "Org の作業環境を渡す" .-> runner
  cc & cx & gk -- "sb CLI / MCP<br/>claim・heartbeat・ask・submit" --> store
  sources -. "claude -p で読んで起票" .-> runner
```

- **台帳(store)** が唯一の正本です。タスク・経緯・質問・承認・判断ルールを全部ここに持ちます。
- **runner** は常駐して、承認されたタスクを herdr の tab に起動し、心拍が途切れたタスクを戻し、Inbox の変化を秘書に伝えます。
- **agent** は `sb` CLI(または同じ操作の MCP サーバー)で台帳を読み書きします。agent の種類が違っても、手順は同じです。
- **Org** は世界を分ける単位です。指示・コンテキスト・外部ツールを `orgs/<org>/` のファイルで持ち、Org をまたいで情報を混ぜません。

## タスクの一生: 人が入るのは 3 か所だけ

下の図はふつうのルートです。人が入る必要があるのは ①〜③ だけで、例外の時は[状態を手でどこへでも動かせます](#例外-人はどの状態へも手で動かせる)。

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Triage: 起票(人・秘書・取り込み)
  Triage --> Todo: ① 定義を承認
  Triage --> Backlog: 後回し
  Backlog --> Todo
  Todo --> InProgress: runner が起動(同時実行の空き枠を見て)
  InProgress --> InProgress: ② 質問に答える(ask)
  InProgress --> InReview: agent が output を submit
  InReview --> InProgress: FB つきで差し戻し
  InReview --> Done: ③ output を承認
  Done --> [*]
```

画面では、Triage を **Draft**(定義の承認待ち)、Backlog を **On Hold**(今はやらないと決めて置いてある。agent は動かず、Inbox にも出ない)と表示します。`sb` と台帳の状態名は図のとおりです。Todo に入ったタスクは、runner が空きを見て agent を起動します。

- ① **定義の承認**: 何ができたら終わりかを、agent が書いた下書きで確かめます。
- ② **質問**: agent が自分で決められない時だけ届きます。先に判断ルールを検索してから聞く決まりです。
- ③ **納品前レビュー**: output を見て、承認するか FB を返します。v0.1 の swarm-board は、承認しても外へは何も送りません。Slack への投稿などの外への書き込みは、agent が下書きに残して本人が送るか、`sb ask --kind permission` で許可を取ってから agent が自分で送ります。

### 例外: 人はどの状態へも手で動かせる

画面(状態のボタンかドラッグ)と `sb tasks move` では、どの状態からどの状態へも動かせます。状態のボタンは、ふつうの次の状態を区切りの上に、それ以外を下に並べます。定義が無いタスクも Todo にでき、agent は題と説明から始めます。台帳の整合のために、次のことが一緒に起きます。

| 動かし方 | 起きること |
|---|---|
| 作業中のタスクを In Progress 以外へ | 確保を解き、開いている質問を取り消す。runner が agent の tab を閉じる(画面からなら、すぐに割り込む)。Todo へ動かした場合は、空きができ次第 agent を起こし直す |
| レビュー以外から In Progress へ | 「人が作業中と決めた」として置く。runner は agent を起こさず、Todo にも戻さない。agent に任せるには Todo へ動かす |
| In Review から In Progress へ | 差し戻し。runner が agent を起こす。コメントを付けると直し方が伝わる |
| In Review 以外から In Review へ | output の無いレビュー待ちになる。進めると Done、コメントを付けて進めると差し戻し |
| どこからでも Done・Canceled へ | 確保・質問・まだ送っていない外への送信を閉じる |

理由はコメントで経緯に残せます(`--comment`)。直前の操作は `z`(`sb tasks undo`)で戻せます。ただし、止めた agent の tab を runner が閉じた後は、戻しても pane は復活しません。

秘書(Slack の DM と Inbox のチャット)も、本人の発言が頼んだ時は、定義の承認、レビューの承認と差し戻し、完了、アーカイブまで行います。秘書の書き込みは、本人の発言の言葉を引用できる時だけ通り、秘書が自分の判断で決めることはありません。判断にあたる操作は、タスクの番号を含む発言(例:「DEN-8 承認して」)が要ります。agent と runner が行える移動は、図のルートのままです。

## パッケージ

| パッケージ | 役割 |
|---|---|
| `core` | 台帳。SQLite(既定)と Postgres(共有)で同じ API |
| `server` | HTTP API と、Web UI への変化の配信 |
| `web` | Inbox・Board・Goals・Summary の画面(React) |
| `cli` | `sb` コマンド。人も agent も使う |
| `mcp` | `sb` と同じ操作を MCP のツールとして出す |
| `runner` | 常駐の実行役。起動・回収・秘書・定義の下書き・取り込み |
| `slack` | Inbox を Slack の DM で 1 件ずつ回す bot(任意) |
| `guard` | agent の hook(Claude Code・Codex・Grok で共通)。外へ書き込むツール呼び出し(メール・投稿・公開・MCP の書き込み)を止め、人への質問に変える。Claude Code には runner が起動のたびに `--settings` で渡すので、手で登録する必要はない |
| `handoff` | 人の判断を「判断ルール」に蒸留する |
| `goals` | Org の目標(OKR の yaml)を読み込む |

## 必要なもの

最小構成は、Node・pnpm・herdr・Claude Code の 4 つです。

| 道具 | 版 | 用途 |
|---|---|---|
| Node.js | 22.18 以上 | `.ts` をそのまま実行する |
| pnpm | 11 | 依存の導入 |
| [herdr](https://github.com/ogulcancelik/herdr) | 0.8 で確認 | runner が agent を tab と pane に起動する |
| Claude Code | 2.1 で確認 | agent、秘書、定義の下書き、取り込み |

Claude Code は、サブスクリプションのログインで使います。`ANTHROPIC_API_KEY` が設定されていると、runner は agent を起動しません。

次のものは任意です。

| 道具・設定 | 使う場面 |
|---|---|
| Codex・Grok | その agent も並べたい時 |
| Slack アプリ | Inbox を Slack の DM で回したい時(`docs/slack-app-setup.md`) |
| claude.ai のコネクタ・`gh` | Gmail・GitHub・Calendar などから起票したい時 |
| Postgres | 台帳をチームで共有したい時 |
| launchd(macOS) | server・runner・Slack bot を常駐させたい時 |

## はじめかた

clone したフォルダで Claude Code か Codex を開き、「セットアップして」と頼むのが一番簡単です。同梱の skill(`.agents/skills/swarm-board-setup/`)が、前提の確認から、試しのタスクを 1 件流すところまでを一緒に進めます。手で進める時は、次の手順のとおりです。

### 1. 最初の Org を用意する

```bash
git clone https://github.com/tamagodo-fu/swarm-board.git
cd swarm-board
pnpm install
node packages/cli/src/bin.ts init
```

`sb init` は、前提の確認、`orgs/<key>/` の作成(`instructions.md`・`context/`・`tools.json`)、台帳への Org の登録を 1 回で行います。聞かれるのは、Org のキー・表示名・使う agent・社内のメールドメイン・リポジトリを置くフォルダの 5 つです。社内のメールドメインは、agent が「社外の人が関わるか」を判断する時に使います。空のままなら、本人のメールのドメインが使われます。

質問なしで流す時は、フラグで渡します。

```bash
node packages/cli/src/bin.ts init --yes --key ACME --name "Acme Inc" \
  --internal-domain example.com --project-root ~/src
```

| フラグ | 意味 | 省いた時 |
|---|---|---|
| `--key` | Org のキー(英大文字で始まる 10 文字まで)。タスクの番号は `ACME-1` の形になる | 必須 |
| `--name` | 表示名 | キーと同じ |
| `--agent` | `claude-code`・`codex`・`grok`(複数可) | `claude-code` |
| `--internal-domain` | 社内のメールドメイン(複数可) | 本人のメールのドメイン |
| `--project-root` | タスクの project と同じ名前のリポジトリを探すフォルダ(複数可) | `~/src` |
| `--force` | 既にある `instructions.md` と `tools.json` を上書きする | 既にあれば止まる |

### 2. 起動する

`sb init` が最後に、使う環境変数と起動のコマンドを表示します。流れは次のとおりです。

```bash
export SWARM_BOARD_DB="$HOME/.local/state/swarm-board/board.db"
export SWARM_BOARD_ORGS_DIR="$PWD/orgs"
export SWARM_BOARD_AGENT_GUIDE="$PWD/.agents/skills/swarm-board/SKILL.md"

pnpm --filter @swarm-board/web build
node packages/server/src/main.ts            # http://127.0.0.1:4517

# 別の端末で(herdr の中で、同じ環境変数を設定して)
node packages/runner/bin/sb-runner.ts --org ACME
```

server・runner・CLI・guard・Slack の bot は、同じ規則で台帳を選びます。`SWARM_BOARD_DATABASE_URL`(Postgres。スキーマは `SWARM_BOARD_PG_SCHEMA`)があればそれを、無ければ `SWARM_BOARD_DB`(省くと `~/.local/state/swarm-board/board.db`)を使います。環境変数は、すべてのプロセスで同じ値にしてください。

画面からタスクに送った指示と「止める」(作業中のタスクを別の状態へ動かした時を含む)は、server が `herdr` で agent の pane に届けます。server も、`herdr` が見える `PATH` と runner と同じ `SWARM_BOARD_STATE_DIR` で起動してください。

### 3. 仕事を足す

Web UI でタスクを作るか、`sb tasks create` で起票します。根拠(元のメール・Issue・議事録などの URL)を `--attachment` で付けると、定義の下書きが正確になります。agent が着手するには、タスクの project と同じ名前のフォルダが `--project-root` の下に要ります。

### 機能を足す

`orgs/<key>/tools.json` にキーを足すと、その Org で機能が有効になります。

| キー | 機能 | 詳しくは |
|---|---|---|
| `intake.sources` | Gmail・GitHub・Calendar・Drive・Apple Notes・Gemini のメモから起票 | `docs/intake-sources.md` |
| `slackIntake` | Slack のメンションと DM から起票 | `docs/intake-sources.md` |
| `autoClose` | 1 日 2 回、誰も作業していないタスクの成果物を読み、終わったもの(URL の根拠つき)を Done にする。取り消せる | `packages/runner/src/org-config.ts` |
| `shapingReview` | 週に 1 回、その週の数字を数えて判断の規則を採点し、点が上がる改善案だけを Triage に出す | 同上 |
| `oneonone` | 平日 18 時に、翌営業日の 1on1 の準備のタスクを 1 件起票する | `docs/intake-sources.md` |
| `intake.person` | 本人の名前・メール・別名。取り込みと Slack の返信の判定で、本人を見分けるのに使う | 同上 |
| `slack.autoSend`・`slack.prefix` | agent が社内の Slack に自分で送れるようにする。送る時は `prefix` の文を文頭に付ける(既定「AIアシスタントによる代理の連絡です」) | `packages/runner/src/org-config.ts` |
| `goals` | OKR の yaml から Goal を読み込む | `orgs/example/` |
| `systemProject` | 判断の規則の改善案、システムへの FB、秘書に話した swarm-board への要望を起票する project。要望がはっきりしていれば定義の承認を待たずに Todo になり、runner の次の確認で agent が起きる(あいまいなら聞き返すか Triage)。既定はこのリポジトリのフォルダ名。このフォルダが `projectRoots` の下に無いと、そのタスクは起動しない | `packages/runner/src/org-config.ts` |

判断の規則(定義の下書きや重要度の付け方)の雛形は `agents/judgment/` にあります。Org ごとに育った規則は `orgs/<key>/judgment/` に書かれ、雛形は書き換わりません。

Slack の bot を使う時は `docs/slack-app-setup.md`、常駐させる時は `agents/launchd/` のテンプレートを見てください。

## 同梱の skill

`.agents/skills/` に 3 つの skill があります。Codex はここを読み、Claude Code は `.claude/skills`(同じフォルダへの symlink)から読みます。

| skill | 使う人 | 中身 |
|---|---|---|
| `swarm-board-setup` | 導入する人 | 前提の確認から、試しのタスクを 1 件流すまで |
| `swarm-board-ops` | 運用する人 | 起票、Inbox の片付け、機能の追加、判断の規則を育てる、ログと再起動、止まった時の切り分け |
| `swarm-board` | タスクを進める agent | 台帳の読み方、確保(lease)と心拍、人への質問、output の提出 |

agent はタスクごとの別のリポジトリで動くので、`swarm-board` の skill は `~/.claude/skills/` と `~/.agents/skills/` にも symlink で張ります(`swarm-board-setup` が手伝います)。張らなくても、runner が最初のプロンプトで手順書の場所を渡します。

## いまの制約

- UI と agent への指示は日本語です。
- 定期ジョブの時刻(週次レビューなど)は日本時間で決め打ちしていて、祝日は扱いません。
- 取り込みを有効にすると、読んだものに印を付けます。Gmail と GitHub には `read-by-claude` ラベル、Slack には `:atodemimasu:` のリアクションです。
- 常駐には macOS の launchd を使います(テンプレートは `agents/launchd/`)。Apple Notes の取り込みも macOS 専用です。
- agent はすべて herdr の pane で動きます。herdr を使わずに起動する経路はありません。

## ライセンス

MIT
