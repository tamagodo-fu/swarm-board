---
name: swarm-board-setup
description: swarm-board を clone した後の導入を最後まで手伝う。前提の確認、最初の Org の作成(sb init)、sb を PATH に通す、server と runner の起動と動作確認、agent 用の skill の配置、Codex・Grok・Cursor の hook、常駐(launchd・systemd)までを順に進める。「セットアップして」「インストールして」「動かない」「起動できない」と言われた時に使う。
---

# swarm-board のセットアップ

このリポジトリを clone した人が、最初のタスクを agent に渡せるところまでを一緒に進める。各段階で結果を確かめてから次に進む。

## 守ること

- シェルの設定ファイル(`~/.zshrc` など)、`~/.claude`、`~/.agents`、`~/.codex`、`~/.grok`、`~/.cursor`、`~/.copilot`、`~/Library/LaunchAgents` に書く前に、書く内容を見せて本人の了承を取る。
- `ANTHROPIC_API_KEY` を設定させない。Claude Code はサブスクリプションのログインで使う。キーがあると runner は agent を起動しない。
- 値(Org のキー、社内ドメイン、置き場所)は本人に聞く。推測で埋めない。
- 以下で `<repo>` はこのリポジトリの絶対パス(`git rev-parse --show-toplevel`)。

## 1. 前提を確かめる

```bash
node --version          # v22.18 以上
pnpm --version
herdr --version
claude --version
printenv ANTHROPIC_API_KEY   # 何も出ないこと
command -v codex cursor-agent gh     # 任意
```

足りないものは、導入の方法を示して本人に入れてもらう。

| 道具 | 例 |
|---|---|
| Node 22.18 以上 | `mise use -g node@22` |
| pnpm | `corepack enable` |
| herdr | `brew install herdr` または `mise use -g herdr` |
| Claude Code | 公式の手順で入れ、`claude` を一度起動してログインする |

runner は agent を herdr の tab に起動する。以降の server と runner は、herdr の中のシェルで動かす。

## 2. 依存を入れて、最初の Org を作る

```bash
cd <repo> && pnpm install
```

本人に次の 5 つを聞き、`sb init` に渡す。

1. Org のキー(英大文字で始まる 10 文字まで。タスクの番号は `KEY-1` の形になる)
2. 表示名
3. 使う agent(手順 1 で見つかった `claude-code`・`codex`・`grok`・`cursor-carbon`・`cursor-neon`・`copilot-carbon`・`copilot-neon` から)
4. 社内のメールドメイン(agent が「社外の人が関わるか」を判断するのに使う。空なら本人のメールのドメイン)
5. リポジトリを置くフォルダ(タスクの project と同じ名前のフォルダを、ここから探す。既定 `~/src`)

```bash
node packages/cli/src/bin.ts init --yes --key ACME --name "Acme Inc" \
  --agent claude-code --internal-domain example.com --project-root ~/src
```

最後に表示される `export` の 3 行を控える。既に `orgs/<key>/` がある時は止まるので、上書きしてよいか本人に聞いてから `--force` を付ける。

## 3. 環境変数と `sb` を用意する

server・runner・`sb`・agent が同じ DB を見るように、3 つの環境変数を本人のシェルの設定ファイルに足す(了承を取ってから)。

```bash
export SWARM_BOARD_DB="$HOME/.local/state/swarm-board/board.db"
export SWARM_BOARD_ORGS_DIR="<repo>/orgs"
export SWARM_BOARD_AGENT_GUIDE="<repo>/.agents/skills/swarm-board-work/SKILL.md"
```

agent は `sb` コマンドで DB を読み書きする。PATH の通ったフォルダにラッパーを置く(了承を取ってから)。

```bash
mkdir -p ~/.local/bin
cat > ~/.local/bin/sb <<EOF
#!/bin/sh
exec "$(command -v node)" "<repo>/packages/cli/src/bin.ts" "\$@"
EOF
chmod +x ~/.local/bin/sb
sb orgs list   # 作った Org が出ること
```

`~/.local/bin` が PATH に無ければ、それも設定ファイルに足す。

### agent 用の skill を張る

agent はタスクごとの別のリポジトリで動くので、`swarm-board-work` の skill(agent の手順書)をユーザー単位の場所に symlink で張る(了承を取ってから)。正本は `<repo>/.agents/skills/swarm-board-work` の 1 つで、コピーは作らない。

| 使う agent | 張る場所 | 指す先 |
|---|---|---|
| Claude Code | `~/.claude/skills/swarm-board-work` | `<repo>/.agents/skills/swarm-board-work` |
| Codex | `~/.agents/skills/swarm-board-work` | `<repo>/.agents/skills/swarm-board-work` |

先に、張る場所に何があるかを確かめる。

```bash
ls -ld ~/.claude/skills/swarm-board-work ~/.agents/skills/swarm-board-work
```

- 同じ名前のフォルダ・ファイル・別の場所を指す symlink が既にある時は、上書きも削除もせず、中身を見せて本人に聞く。
- 既に指す先が同じ symlink なら、何もしない。
- 何も無い場所にだけ張る(使わない agent の分は飛ばす)。

```bash
# Claude Code
mkdir -p ~/.claude/skills && ln -s "<repo>/.agents/skills/swarm-board-work" ~/.claude/skills/swarm-board-work
# Codex
mkdir -p ~/.agents/skills && ln -s "<repo>/.agents/skills/swarm-board-work" ~/.agents/skills/swarm-board-work
```

張ったら、`ls -l ~/.claude/skills/swarm-board-work/SKILL.md`(Codex は `~/.agents/` の方)で読めることを確かめる。

定義の下書きと優先度付けを、他のフォルダのセッションでも頼みたい人には、`swarm-board-define` と `swarm-board-prioritize` も同じ場所に張る(了承を取ってから)。この 2 つは `sb` が Org の規則を読むので、対話シェルにも `SWARM_BOARD_ORGS_DIR` を設定する。

## 4. 起動して確かめる

herdr の中で、2 つの pane を使う。

```bash
# pane 1: 画面と API
pnpm --filter @swarm-board/web build
node packages/server/src/main.ts
# 別のシェルで: curl -s http://127.0.0.1:4517/api/orgs が Org を返すこと

# pane 2: runner
node packages/runner/bin/sb-runner.ts --org ACME
```

動作確認として、試しのタスクを 1 件流す。

1. `--project-root` の下に試し用のフォルダを作る(例 `~/src/sb-trial`。git init だけでよい)。
2. タスクを Triage に起票する。project はここで初めて作られる。根拠(元のメール・Issue・議事録などの URL)は任意で、付けると定義の下書きが正確になる。
   ```bash
   sb tasks create --org ACME --title "README.md に 1 行の説明を書く" --project sb-trial \
     --attachment "file://$HOME/src/sb-trial"
   ```
3. http://127.0.0.1:4517 の Inbox に定義の下書きが届いたら、進める。runner が herdr に新しい tab を開き、Claude Code が作業を始めることを確かめる。
4. output が Inbox に届いたら、承認か FB を返す。

## 5. 使う人だけ: Codex・Cursor(Grok を含む)・Copilot の hook

Codex・Cursor・Grok・Copilot を agent に使う時は、外への書き込みを止める guard の hook を登録する。Claude Code は runner が自動で登録するので要らない。

- `agents/codex/hooks.json`・`agents/grok/hooks.json`・`agents/cursor/hooks.json`・`agents/copilot/hooks.json` の `__NODE__` を `command -v node` の絶対パスに、`__SWARM_BOARD_REPO__` を `<repo>` に置き換える。
- Codex: 置き換えた内容を `~/.codex/hooks.json` の `hooks` に足す(既存の hook は消さない)。
- 手で `grok` の CLI を使う人だけ: 置き換えた `agents/grok/hooks.json` を `~/.grok/hooks/swarm-board.json` に置く。runner は `grok` の CLI を起動しない。
- Cursor: 置き換えた内容を `~/.cursor/hooks.json` の `hooks` に足す(`version` は 1、既存の hook は消さない)。この hook が無い間、runner は Cursor の実行先を起動しない。
- Copilot: 置き換えたファイルを `~/.copilot/hooks/swarm-board.json` に置く。runner は次のどれかに当たると Copilot の実行先を起動しない: この hook が無いか `timeoutSec` が 3600 未満、`~/.copilot/settings.json` か作業 folder の repo の設定(`.github/copilot/settings*.json`・`.claude/settings*.json`)が `disableAllHooks` か `disabledHooks` で hook を止めている、これらが読めない。

Cursor の CLI(`cursor-agent`)で動く実行先は `grok`・`cursor-carbon`・`cursor-neon` の 3 つで、使うモデルは `packages/cli/src/launch.ts` の `CURSOR_MODELS` にある。

- 事前に `cursor-agent login` を済ませ、`cursor-agent models` にモデルが出ることを確かめる。所属する組織がそのモデルを認めているかは、本人が確かめる。
- `cursor-carbon` と `cursor-neon` を起動するのは、タスクの担当(delegate)に名前を指定した時と、`tools.json` の `runner.agents` に足した時だけ。`grok` は既定の順番と、利用上限の代役にも入る。
- Cursor の CLI には X(Twitter)を検索するツールが無い。`WebFetch` と `WebSearch` は hook を通らず、Cursor の許可設定だけが判定する。
- 新しい folder(タスクごとの worktree を含む)では、pane に「この workspace を信頼するか」の確認が出るので、本人が答える。
- runner は `--force` を付けない。shell や MCP の実行は、hook とは別に Cursor の許可設定が判定し、許可に無いものは pane で本人に尋ねる。
- 前の回の session は再開せず、毎回新しい session で始める。

Copilot の CLI(`copilot`)で動く実行先は `copilot-carbon` と `copilot-neon` の 2 つで、使うモデルは `packages/cli/src/launch.ts` の `COPILOT_MODELS` にある。

- 事前に `copilot login` で使うアカウントにサインインする。pane では token の環境変数と `COPILOT_HOME` を外し、保存されたサインインと `~/.copilot` を使う。所属する組織がそのモデルと使い方を認めているか、利用量の扱い(AI クレジット)は、本人が確かめる。
- 起動するのは、タスクの担当(delegate)に名前を指定した時と、`tools.json` の `runner.agents` に足した時だけ。
- 新しい folder(タスクごとの worktree を含む)では、pane に folder を信頼するかの確認が出るので、本人が答える。
- runner は `--allow-all` を付けない。shell・ファイルの変更・MCP の実行は、hook とは別に Copilot の許可が判定し、許可に無いものは pane で本人に尋ねる。
- Copilot の CLI は、hook が時間切れになると、また hook の出力が JSON でないと、呼び出しを実行する。guard は時間切れの前に自分から止める。`timeoutSec` は変えない。
- guard が中身を調べられない組み込みツール(動いている shell への入力、workflow、schedule など)は拒否する。
- hook の挙動は CLI の版で変わりうるので、runner は `--no-auto-update` を付ける。版を上げた時は、拒否した呼び出しが実行されないことを確かめ直す。

## 6. 使う人だけ: 常駐させる(macOS)

`agents/launchd/` の plist は雛形。`__NODE__`(node の絶対パス)・`__SWARM_BOARD_REPO__`・`__HOME__`・`__PATH__`(herdr・claude・sb が見つかる PATH)を置き換えてから、本人の了承を取って登録する。

```bash
# server・runner・(使うなら)Slack bot の 3 つ。置き換えた後のファイルを登録する
for s in server runner slack; do
  cp com.swarm-board.$s.plist ~/Library/LaunchAgents/
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.swarm-board.$s.plist
done
```

plist に `ANTHROPIC_API_KEY` を足さない。

## 6b. 使う人だけ: 常駐させる(Linux)

`agents/systemd/` の unit は雛形。Linux では herdr を画面なしの server(`herdr server`)として常駐させ、runner はその中に agent の tab を開く。`__USER__`・`__HOME__`・`__NODE__`・`__HERDR__`・`__SWARM_BOARD_REPO__`・`__PATH__`(herdr・claude・sb が見つかる PATH)・`__ORG__` を置き換えてから、本人の了承を取って登録する。ユーザー単位の unit ではなく、`User=` を付けたシステムの unit にしてある。ログインしていない間も動き、lingering が使えない環境(OS Login など)でも動く。

登録の前に、本人のユーザーで次の 2 つを済ませる。

- ログのファイルを先に作る。無いと systemd が root の持ち物で作り、本人が消せなくなる。
- Claude Code を、`projectRoots` と状態フォルダを含むフォルダ(ホームなど)で一度開いてログインし、フォルダの信頼に答える。信頼の確認は hook を通らないので Inbox に届かず、答えないと runner が開いた tab がそこで止まる。

```bash
mkdir -p ~/.local/state/swarm-board && touch ~/.local/state/swarm-board/{server,runner,slack}.log
# server・runner・(使うなら)Slack bot と、agent の tab を置く herdr の 4 つ。置き換えた後のファイルを登録する
sudo cp swarm-board-*.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now swarm-board-herdr swarm-board-server swarm-board-runner swarm-board-slack
```

ログは macOS と同じく `~/.local/state/swarm-board/` の `server.log`・`runner.log`・`slack.log` に出る。unit に `ANTHROPIC_API_KEY` を足さない。

別のマシン(VM など)で常駐させた時は、手元からは SSH で使う。

- 画面: `ssh -L 4517:127.0.0.1:4517 <host>` でつなぎ、手元のブラウザで http://127.0.0.1:4517 を開く。
- agent の pane: `ssh -t <host> herdr` で、その herdr に入る。
- `sb`: `ssh <host> sb tasks list --org <key>` のように、そのマシンの `sb` を呼ぶ。

取り込みや定期の処理を回す runner は、Org ごとに台帳のマシンの 1 台だけにする。ブラウザや、手元にしか無い repo が要るタスクは、手元のマシンの runner に回せる。

1. 台帳のマシンの `tools.json` の `runner.elsewhere` に、回す担当名(例 `claude-code-mac`)か project を足す。runner はそのタスクを起動せず Todo に残し、その pane を見張らない。
2. 手元のマシンで `SWARM_BOARD_DB=ssh://<host>` にする(`~/.ssh/config` にその `Host` と鍵を書く)。`sb orgs list` が台帳のマシンの Org を返すことを確かめる。
3. 手元のマシンの `tools.json` に、同じ名前を `runner.only` に書き、`runner.agents` に手元で使う agent を書く。手元で runner を常駐させると、そのタスクだけを起動し、成果物を台帳のマシンに送り、添付を取ってくる。取り込みや Chief of Staff は動かさない。
4. 複数の Org のうち 1 つだけを別のマシンに置くなら、`SWARM_BOARD_DB` は変えず、`ledgers.json` でその Org を `ssh://<host>` にする(手順は `docs/org-ledgers.md`)。
5. 台帳のマシンで `sb restore` する前は、手元の runner も止める(つながっている間は断られる)。

手元の agent の pane では、guard が台帳のホストへの ssh・scp・rsync・git などを断る。ただし guard は 1 行ずつ照らす多重防御の 1 段で、スクリプトのファイルを書いて動かす形は通る。固くするなら、台帳の接続にだけ使う ssh の鍵を作り、台帳のマシンの `authorized_keys` でその鍵に `command=` を付けて `sb ledger-serve` と成果物の rsync だけを許す。本人がマシンの管理に使う鍵は、agent が読めない場所に置く。

手元の画面や Chief of Staff で、台帳のマシンで動くタスクに話しかけると、言葉は経緯に残り、そのマシンの runner が次の確認で pane に打ち込む。「止める」も、そのマシンの runner が tab を閉じる。逆向き(台帳のマシンの画面や Slack の DM から、手元のマシンの runner に回したタスクへ)は pane に届かず、経緯にだけ残る。

全 Org の Chief of Staff を手元に残し、1 つの Org だけを台帳のマシンに置いた時は、そのマシンの `tools.json` に `"chiefOfStaff": { "elsewhere": true }` を書く。書かないと、そのマシンの runner も自分の Chief of Staff の tab を開き、Inbox を並べる。

## 7. 使う人だけ: 機能を足す

`orgs/<key>/tools.json` にキーを足すと、その Org で有効になる。

- 取り込み(Gmail・GitHub・Calendar・Drive・Apple Notes・Gemini のメモ、Slack): `docs/intake-sources.md`
- Slack で Inbox を回す bot: `docs/slack-app-setup.md`
- 自動クローズ・判断の規則の見直しなど: `packages/runner/src/org-config.ts` の `OrgConfig`

## 困った時

| 症状 | 確かめること |
|---|---|
| runner が agent を起動しない | `ANTHROPIC_API_KEY` が設定されていないか。runner を herdr の中で起動したか |
| タスクが Todo のまま動かない | タスクの project と同じ名前のフォルダが `projectRoots` の下にあるか。同時実行の上限(既定 4)に達していないか |
| 画面にタスクが出ない | server と `sb` の `SWARM_BOARD_DB` が同じ値か |
| agent が `sb: command not found` で止まる | `~/.local/bin/sb` があり、herdr の中のシェルの PATH に入っているか |
| Initiative が出ない | 画面か `sb initiatives create` で作ったか。取り込む場合は `tools.json` の `initiatives.import.command` を設定したか(`orgs/example/` を参照) |
