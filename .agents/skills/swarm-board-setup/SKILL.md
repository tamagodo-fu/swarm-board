---
name: swarm-board-setup
description: swarm-board を clone した後の導入を最後まで手伝う。前提の確認、最初の Org の作成(sb init)、sb を PATH に通す、server と runner の起動と動作確認、agent 用の skill の配置、Codex・Grok の hook、常駐(launchd)までを順に進める。「セットアップして」「インストールして」「動かない」「起動できない」と言われた時に使う。
---

# swarm-board のセットアップ

このリポジトリを clone した人が、最初のタスクを agent に渡せるところまでを一緒に進める。各段階で結果を確かめてから次に進む。

## 守ること

- シェルの設定ファイル(`~/.zshrc` など)、`~/.claude`、`~/.agents`、`~/.codex`、`~/.grok`、`~/Library/LaunchAgents` に書く前に、書く内容を見せて本人の了承を取る。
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
command -v codex grok gh     # 任意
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
3. 使う agent(手順 1 で見つかった `claude-code`・`codex`・`grok` から)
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

## 5. 使う人だけ: Codex と Grok の hook

Codex や Grok を agent に使う時は、外への書き込みを止める guard の hook を登録する。Claude Code は runner が自動で登録するので要らない。

- `agents/codex/hooks.json` と `agents/grok/hooks.json` の `__NODE__` を `command -v node` の絶対パスに、`__SWARM_BOARD_REPO__` を `<repo>` に置き換える。
- Codex: 置き換えた内容を `~/.codex/hooks.json` の `hooks` に足す(既存の hook は消さない)。
- Grok: 置き換えたファイルを `~/.grok/hooks/swarm-board.json` に置く。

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

## 7. 使う人だけ: 機能を足す

`orgs/<key>/tools.json` にキーを足すと、その Org で有効になる。

- 取り込み(Gmail・GitHub・Calendar・Drive・Apple Notes・Gemini のメモ、Slack): `docs/intake-sources.md`
- Slack で Inbox を回す bot: `docs/slack-app-setup.md`
- 自動クローズ・週次の見直しなど: `packages/runner/src/org-config.ts` の `OrgConfig`

## 困った時

| 症状 | 確かめること |
|---|---|
| runner が agent を起動しない | `ANTHROPIC_API_KEY` が設定されていないか。runner を herdr の中で起動したか |
| タスクが Todo のまま動かない | タスクの project と同じ名前のフォルダが `projectRoots` の下にあるか。同時実行の上限(既定 4)に達していないか |
| 画面にタスクが出ない | server と `sb` の `SWARM_BOARD_DB` が同じ値か |
| agent が `sb: command not found` で止まる | `~/.local/bin/sb` があり、herdr の中のシェルの PATH に入っているか |
| Initiative が出ない | 画面か `sb initiatives create` で作ったか。取り込む場合は `tools.json` の `initiatives.import.command` を設定したか(`orgs/example/` を参照) |
