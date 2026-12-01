# Slack アプリの作り方(スマホから Inbox を裁く)

この手順で、あなたのワークスペースに swarm-board の Slack アプリを作り、Mac の常駐 bot(`sb-slack`)とつなぐ。作業するのは本人で、所要は 15 分ほど。bot は Socket Mode で動く。Mac から Slack へ外向きの WebSocket を張るだけなので、Mac は外からの接続を受けない。

## 1. manifest からアプリを作る

1. https://api.slack.com/apps を開き、「Create New App」→「From a manifest」を選ぶ。
2. あなたのワークスペースを選ぶ。
3. 下の YAML を貼り、「Create」を押す。
4. アイコンを付ける。「Basic Information」→「Display Information」の「App icon」に `docs/images/app-icon.png`(1024×1024)を入れて保存する。manifest ではアイコンを指定できない。

```yaml
display_information:
  name: swarm-board
  description: swarm-board の Inbox を 1 件ずつ DM で裁く
features:
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: swarm-board
    always_online: false
oauth_config:
  scopes:
    bot:
      - chat:write
      - im:write
      - im:history
settings:
  event_subscriptions:
    bot_events:
      - message.im
  interactivity:
    is_enabled: true
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
```

scope は次の 3 つにした。

| scope | 使い道 |
|---|---|
| `chat:write` | 本人への DM に 1 件を出し、処理後に「済」へ書き換える |
| `im:write` | 本人との DM を開く(`conversations.open`) |
| `im:history` | bot との DM に本人が書いた文を受け取る(`message.im` のイベントに要る) |

DM の入力欄は書ける形にした(`messages_tab_read_only_enabled: false`)。本人が DM に書いた文は `message.im` のイベントで届く。bot が読むのは bot との DM だけで、チャンネルの文は読まない。ボタンとモーダルは interactivity で届き、scope は要らない。

すでにアプリを作ってある場合は、「App Manifest」で上の 3 か所(`messages_tab_read_only_enabled`・`im:history`・`event_subscriptions`)を直して保存し、「Install App」から入れ直す。scope が増えるので、入れ直すまで新しい設定は効かない。

## 2. トークンを 2 つ作る

1. 「Basic Information」→「App-Level Tokens」→「Generate Token and Scopes」を押す。名前は `socket`、scope は `connections:write` にする。出てきた `xapp-` で始まる値が **SLACK_APP_TOKEN** になる。
2. 「Install App」→「Install to Workspace」を押す。あなたのワークスペースが管理者の承認を求める設定なら、ここで申請になる。入った後の「Bot User OAuth Token」(`xoxb-` で始まる)が **SLACK_BOT_TOKEN** になる。

## 3. 自分の Slack user ID を調べる

Slack で自分のプロフィールを開き、「⋯」→「メンバー ID をコピー」を押す。`U` か `W`(Enterprise Grid の場合)で始まる値が **SWARM_BOARD_SLACK_USER** になる。DM に出す Org のキー(例: `EXAMPLE`)が **SWARM_BOARD_SLACK_ORG** になる。bot はこの 1 人の操作だけを受け付け、ほかの人のボタンは無視してログに残す。

## 4. Mac にトークンを置く

トークンは repo にも plist にも書かない。次の 1 ファイルにだけ置く。

```sh
mkdir -p ~/.config/swarm-board
cat > ~/.config/swarm-board/slack.env <<'EOF'
SLACK_APP_TOKEN=xapp-...
SLACK_BOT_TOKEN=xoxb-...
SWARM_BOARD_SLACK_USER=U...
SWARM_BOARD_SLACK_ORG=EXAMPLE
EOF
chmod 600 ~/.config/swarm-board/slack.env
```

## 5. 動かす

まず手元で 1 回動かして確かめる。

```sh
set -a; . ~/.config/swarm-board/slack.env; set +a
node packages/slack/bin/sb-slack.ts
```

`sb-slack: connected` と出れば、Inbox の先頭の 1 件が Slack の DM に届く。画面の Inbox の先頭が別の件に変わると、出ていたカードを閉じて新しい先頭を投稿する。止めるときは Ctrl-C を押す。

常駐させるときは `agents/launchd/com.swarm-board.slack.plist` の `__NODE__`・`__SWARM_BOARD_REPO__`・`__HOME__`・`__ORG__` を埋め、plist の冒頭に書いたコマンドで launchd に登録する。ログは `~/.local/state/swarm-board/slack.log` に出る。

## DM でできること

- 1 件ずつ届く。中身は画面の Inbox の 1 件と同じで、タスク ID・題名・何を待っているか・定義(または output か問い)・根拠のリンクが並ぶ。
- ボタンは「進める」「コメントして進める」「棄却」「理由をつけて棄却」「完了済み」「アーカイブ」「後回し」。問い合わせは選択肢がボタンになり、許可の依頼は「許可」「拒否」になる。
- 押すと、そのメッセージが「済: <操作>」に変わり、次の 1 件が届く。直前の操作は「元に戻す」で取り消せる。
- 本文が長いときは途中で切り、「画面で開く」のリンクを付ける。このリンクは Mac の上でだけ開ける。
- DM の入力欄に書いた文は、まず Chief of Staff に渡る。画面の Inbox のチャットと同じ会話に入り、runner の Chief of Staff が拾って返事をする。bot は「Chief of Staff に送りました」と返し、返事は「Chief of Staff: …」として DM に届く。
- DM に 1 件が出ている時は、その番号・題・種類(定義・レビュー・問い合わせ・許可)が文脈として一緒に渡る。新しい起票か、その 1 件への指示(承認・差し戻し・コメント・質問への回答・後回し)かは、Chief of Staff が文の中身で判断する。
- 許可の依頼は、Chief of Staff には許可も拒否もできない。「許可」「拒否」のボタンを押す。
- bot が受け取ったボタン・文・モーダルの送信は、成功したものも 1 行ずつログに残る(`received action …` / `received text …` / `received comment …`)。ほかの人の文とボタンは無視して、そのこともログに残す。

## 変えられる設定(環境変数)

| 変数 | 既定 | 中身 |
|---|---|---|
| `SWARM_BOARD_DB` / `SWARM_BOARD_DATABASE_URL` | `~/.local/state/swarm-board/board.db` | DB(runner と同じ) |
| `SWARM_BOARD_STATE_DIR` | `~/.local/state/swarm-board` | 表示中の 1 件の記録の置き場 |
| `SWARM_BOARD_WEB_URL` | `http://127.0.0.1:4517` | 「画面で開く」のリンク先 |
| `SWARM_BOARD_SLACK_INTERVAL_MS` | `3000` | DB の変化を見に行く間隔 |
