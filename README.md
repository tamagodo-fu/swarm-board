# swarm-board

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![version](https://img.shields.io/badge/version-0.7.1-informational.svg)](CHANGELOG.md)

**Claude Code や Codex を何十体並べても、人が見る場所は Inbox の 1 つで済みます。** swarm-board は、手元の Mac で動く agent 用の DB と Inbox です。agent は判断が要る時だけ Inbox に来ます。あなたの答え方は記録され、次から同じことを聞かずに済む規則に育ちます。

[はじめかた](#はじめかた) · [画面](#画面) · [育つ仕組み](#育つ仕組み-あなたの答え方が次の判断になる) · [全体の構成](#全体の構成) · [バックアップ](#バックアップ-db-と添付成果物を-1-回で退避して戻す) · [いまの制約](#いまの制約) · [変更履歴](CHANGELOG.md)

![Chief of Staff に「担当者リストの件を優先して」と頼むと、優先度を上げて、その判断のカードを会話の中に出す](docs/images/chief-of-staff-chat.png)

## できること

- **Inbox**: agent が判断を待っているもの(定義の承認・作業中の質問・納品前レビュー)が 1 件ずつ並びます。進める・棄却・完了・アーカイブ・後回しを、ボタンかキーボードで選びます。
- **Chief of Staff**: Inbox のチャットか Slack の DM で話しかけます。「この件を先に」「EX-5 承認して」と言えば、Chief of Staff が DB を書き換え、判断のカードを会話に出します。Slack の DM に書いた文は、カードが出ている時もまず Chief of Staff に渡ります(出ているカードは文脈として伝えます)。Chief of Staff の返事が DM に届くと、返事の下にカードを出し直します(返事が触れた本人待ちのタスクがあればそのカード、無ければ出ていたカード)。Chief of Staff が自分の判断でタスクを決めることはありません。`slackIntake` を有効にした Org では、Slack の検索と読み取りもできます(投稿・下書きはしません)。
- **Board と List**: Linear に近い見た目で、全タスクを状態ごとに見られます。状態は手でどこへでも動かせます。
- **runner**: あなたが承認したタスクを、空きを見て herdr の tab で agent に渡します。心拍が途切れた agent のタスクは自動で戻します。
- **guard**: agent があなたの名前でメール・投稿・公開をしようとすると、送る中身と宛先を Inbox に出し、あなたが許可した中身だけを実行させます。Slack の投稿は許可カードを出さず、下書きを納品前レビューに出して、「承認して送る」を押した本文だけを送らせます(`slack.autoSend` の Org を除く)。
- **育つ判断**: あなたの承認・FB・回答から、agent と Chief of Staff の判断の規則が毎日・毎週育ちます([育つ仕組み](#育つ仕組み-あなたの答え方が次の判断になる))。

## 画面

画像は、同梱のデモ用の DB(`packages/web/scripts/screenshots.ts`)で撮ったものです。

| Inbox: 判断待ちを 1 件ずつ片付ける | Board: 全タスクを状態ごとに見る |
|---|---|
| ![Inbox](docs/images/inbox.png) | ![Board](docs/images/board.png) |
| **タスクの詳細: output を見て承認する** | **Initiatives: タスクを目標にひも付ける** |
| ![タスクの詳細](docs/images/detail.png) | ![Initiatives](docs/images/initiatives.png) |
| **Pulse: 週次の報告と健康度を読む** | |
| ![Pulse](docs/images/pulse.png) | |

## なぜ作ったか: 人が律速になる前に、判断の入口を 1 つにする

Claude Code の作者の Boris Cherny は、手元の 5 セッションに web の 5〜10 セッションを足して、並列で Claude を回していると語っています([InfoQ](https://www.infoq.com/news/2026/01/claude-code-creator-workflow))。1 人の orchestrator が 10 体前後を見る運用です。

これを 100 体の規模に広げると、詰まるのは agent ではなく人です。どの pane が何を待っているか、どれを承認したか、何を前に言ったかを、人の頭では追い切れません。swarm-board は、人と最先端の AI の得手不得手を次のように分け、その境目を DB とプロトコルにしました。

| | 人が得意で、責任を持つこと | AI が得意なこと |
|---|---|---|
| 何を作るか | output の定義(何ができたら終わりか)を決める | 定義の下書きを作り、足りない前提を質問にする |
| 進め方 | — | 調べる・作る・自分で確かめる(受け入れ基準のうち「agent が確かめる」行) |
| 良し悪し | 出てきた output に FB を返す | FB をそのまま次の指示として読み、直して出し直す |
| 外への影響 | 送信・投稿・公開を承認する | 送る時は中身と宛先を示して許可を待つ。許可が無ければ下書きにして出す(guard の hook が確かめる) |
| 記憶 | — | 人の過去の判断を「判断ルール」として検索し、同じ質問を繰り返さない |

[Vercel Board](https://vercel.com/blog/introducing-vercel-board) と同じく、agent がタスクを取り・進め・報告する DB を持ちます。swarm-board はそれを手元の SQLite 1 ファイルで動かし、人の承認を流れの真ん中に置きます。

> Vercel とは関係のない個人の OSS です。考え方は参考にしていますが、コードと名前は流用していません。

## 全体の構成

```mermaid
flowchart TB
  human(("人"))

  subgraph ui["人の入口"]
    web["Web UI<br/>Inbox・Board<br/>Initiatives・Pulse"]
    slack["Slack bot<br/>(任意)"]
  end

  subgraph local["手元の Mac"]
    server["server<br/>API・配信"]
    store[("DB<br/>SQLite<br/>Postgres")]
    runner["runner<br/>(常駐)"]
    subgraph herdr["herdr"]
      cc["Claude Code"]
      cx["Codex<br/>(任意)"]
      gk["Grok<br/>(任意)"]
    end
    orgs["orgs/KEY/<br/>tools.json"]
    skills["同梱の skill<br/>.agents/skills/"]
  end

  sources["取り込み元<br/>(任意)"]

  human --> web & slack
  web <--> server
  slack <--> store
  server <--> store
  runner <--> store
  runner -- "tab で起動" --> herdr
  orgs -. "設定" .-> runner
  cc & cx & gk -- "sb / MCP" --> store
  sources -. "起票" .-> runner
  skills -. "work: 起動時に読む" .-> cc & cx & gk
  human -. "setup・ops<br/>define・prioritize<br/>を頼む" .-> skills
```

- **DB(store)** が唯一の正本です。タスク・経緯・質問・承認・判断ルールを全部ここに持ちます。
- **runner** は常駐して、承認されたタスクを herdr の tab に起動し、心拍が途切れたタスクを戻し、Inbox の変化を Chief of Staff に伝えます。
- **agent** は `sb` CLI(または同じ操作の MCP サーバー)で DB を読み書きします。agent の種類が違っても、手順は同じです。
- **skill** は agent 向けの手順書です。runner が起動した agent は `swarm-board-work` を読んでタスクを進め、人は導入・運用・定義・優先度を Claude Code や Codex に頼む時に残りの 4 つを使います([同梱の skill](#同梱の-skill-導入から納品までの-5-つの手順書))。
- **Org** は世界を分ける単位です。指示・コンテキスト・外部ツールを `orgs/<org>/` のファイルで持ち、Org をまたいで情報を混ぜません。台帳のファイルも Org ごとに分けられ、1 つの Org だけを別のマシンへ移せます([Org ごとの台帳と、Org の引っ越し](docs/org-ledgers.md))。Inbox と Chief of Staff は、全 Org をまとめて 1 つです。

## タスクの一生: 人が入るのは 3 か所だけ

下の図はふつうのルートです。人が入る必要があるのは ①〜③ だけで、例外の時は[状態を手でどこへでも動かせます](#例外-人はどの状態へも手で動かせる)。

```mermaid
stateDiagram-v2
  direction TB
  [*] --> Triage: 起票
  Triage --> Todo: ① 定義を承認
  Triage --> Backlog: 後回し
  Backlog --> Todo
  Todo --> InProgress: runner が起動
  InProgress --> InProgress: ② 質問に答える
  InProgress --> InReview: output を提出
  InReview --> InProgress: FB で差し戻し
  InReview --> Done: ③ 承認
  Done --> [*]
```

画面では、Triage を **Draft**(定義の承認待ち)、Backlog を **On Hold**(今はやらないと決めて置いてある。agent は動かず、Inbox にも出ない)と表示します。`sb` と DB の状態名は図のとおりです。On Hold には「Todo に戻す日」を付けられ、その日になると runner が同じタスクを Todo に戻して、経緯に理由を残します。日は画面のタスクの詳細、または `--until YYYY-MM-DD` で付けます(`--until none` で取り消し)。agent が日を付けられるのは担当のタスクと、誰も持っていない On Hold で本人の言葉を `--said` に引いた時だけです。日も先行も無い On Hold は、人が動かすまで置いたままです。

タスクには「先行」(終わるまで着手しないタスク)を、状態と関係なく付けられます。先行が終わるまで runner はそのタスクを起動せず、一覧には「EX-7 待ち」と出ます。画面のタスクの詳細か、本人なら `sb tasks link EX-8 --after EX-7`(外すのは `unlink`)、agent なら `sb tasks block EX-8 --by EX-7`(外すのは `unblock`)で付けます。On Hold に `--after EX-7` を付けると(画面では「終わったら Todo に戻す」)、先行がすべて終わった時に Todo に戻ります。`--until` もあれば両方が揃ってからです。先行がアーカイブされた時は終わった扱いで進み、待っていたタスクにコメントが残ります。agent が先行を付けるのは担当のタスクだけで、外せるのは自分が付けたものです。本人が付けたものは、付けた後の本人の言葉を `--said` に引いた時に外せます。Todo に入ったタスクは、runner が空きを見て agent を起動します。

- ① **定義の承認**: 何ができたら終わりかを、agent が書いた下書きで確かめます。
- ② **質問**: agent が自分で決められない時だけ届きます。先に判断ルールを検索してから聞く決まりです。
- ③ **納品前レビュー**: output を見て、承認するか FB を返します。swarm-board 自体は外へ何も送りません。「承認すると送る中身」がある output だけは、設定と選び方に応じて、承認の後に agent が送るか、本人が自分で送ります。ほかの送信は、納品を待たずに作業の途中で扱います([外への送信](#外への送信-許可した中身だけを-agent-が送る))。

### pane で直接話したことも、タスクの経緯に残る

タスクの pane で agent に直接打ち込んだ言葉と、その回の agent の最後の返答は、runner がタスクのコメント(「pane での発言」「pane での返答」)に写します。runner の次の確認(既定 15 秒ごと)で載り、返答は agent の番が終わってから載ります。Claude Code の会話の記録を読むので、Codex と Grok の pane は対象外です。pane で `/clear` した後の会話も載りません。対象は直近 24 時間の発言で、起動の指示や runner の声かけ、画面から送った指示(既にコメントにあるもの)は写しません。pane に貼った内容もそのまま残るので、共有の DB を使う時は注意してください。

### 外への送信: 許可した中身だけを agent が送る

agent がメールの送信・返信・転送、Slack の予約送信、購入、公開、本番への deploy、main への push をしようとすると、guard が止めて Inbox に許可の依頼を出します。依頼には、ツール名・宛先・本文(コマンドなら実行するフォルダも)がそのまま載ります。

- 許可すると、agent がそのまま実行します。許可は中身に結び付き、本文や宛先が変わると依頼し直します。guard は実行の直前に、その許可がまだ有効かを確かめます。許可の直後にタスクを Done・アーカイブにしたり `z` で戻したりした時は、実行しません。
- Claude Code では、同じ依頼が agent の pane の許可ダイアログ、Inbox、Board のタスクに出ます。どこで答えても先の答えで確定します。pane で許可した時は、その呼び出し 1 回だけが実行されます(画面で台帳が閉じるのは、呼び出しが終わった時です)。pane で「No」を選ぶと agent の作業はそこで中断します。runner は、ダイアログが出ている pane に文を打ち込みません(Inbox に出した確認の答えだけを、下の形で打ち込みます)。agent が pane にキーを送るコマンド(`herdr pane send-keys` など)は guard が拒否します。
- フォルダの信頼や MCP サーバーの承認のように hook に届かない確認で pane が止まると、30 秒後の runner の確認で Inbox に質問のカードが出ます。画面の選択肢がそのまま並び、選ぶと runner が矢印キーと Enter で打ち込みます(「棄却」は Esc)。pane で答えた時は、カードを取り消します。選択肢の形で読めない画面と、サインインや秘密らしい値がある画面は、中身を載せず、Esc だけを選べるカードを出します。見るのはタスクの agent の pane だけで、`sb helper` の pane と Chief of Staff の tab は対象外です。
- `permission_mode` が `default`・`acceptEdits`・`auto` 以外の pane、Codex、Grok、Cursor、Copilot では pane にダイアログは出ず、hook が Inbox と Board の答えを待ちます。
- 拒否すると、agent は下書きを残して納品前レビューに回し、本人が自分で送ります。
- GitHub のレビューのように、見てから送りたいものは、agent が「承認すると送る中身」を付けて納品前レビューに出します。送る設定なら、承認(か「完了」)で agent がもう一度起き、その中身だけを送り、届いたことを確かめてから Done にします。swarm-board 自体は何も送りません。
- 承認の後に送るかは、Org の `tools.json` の `delivery` で決めます(下)。画面のカードには「承認して送る」と「承認だけ(自分で送る)」の 2 つのボタンが出て、設定の方が主ボタンです。`sb tasks go` / `done` / `move` は `--send` / `--no-send` で上書きできます。Chief of Staff は「送らないで承認」だけを扱い、Slack と MCP は設定に従います。
- 送らずに承認したタスクは Done になり、送る中身と送り先がタスクに残ります。自分で送ってください。
- 送っている途中に本人がコメントする、許可の依頼を断る、止める、移すと、送る許可を取り消します。agent は送らずに、もう一度レビューに出します。
- 送る設定の納品前レビューは、自動で閉じる処理(`autoClose`)の対象にしません。
- Slack の投稿は許可の依頼を出しません。agent は下書きを保存して納品前レビューに出します。承認の前の送信は guard が断り、「承認して送る」を押すと、その本文を同じ宛先へ 1 回だけ送れます。
- 保存済みの下書きを ID で送る操作は、依頼に中身が載らないので止めます。本人が自分で送ります。
- `tools.json` の `slack.autoSend: true` の Org では、社内の Slack は許可なしで送れます。文頭の `prefix` が無い送信は止めます。Slack Connect と、本人が引き取った会話は、許可が要ります。

Codex・Grok・Cursor・Copilot では、上の操作に限らず、外への書き込みすべてが許可の依頼になります(`slack.autoSend` でない Org の Slack は例外で、下書きの保存は聞かずに通し、投稿はレビューの承認に従います)。

agent が自分の依頼を自分で承認できないように、guard は pane からの次の操作を依頼なしで止めます。手元の server への書き込み、本人だけが使う `sb` のコマンド、DB のファイルへの直接の読み書きです。guard はコマンドの文字列を調べるだけなので、sandbox の代わりにはなりません。

### 例外: 人はどの状態へも手で動かせる

画面(状態のボタンかドラッグ)と `sb tasks move` では、どの状態からどの状態へも動かせます。状態のボタンは、ふつうの次の状態を区切りの上に、それ以外を下に並べます。定義が無いタスクも Todo にでき、agent は題と説明から始めます。DB の整合のために、次のことが一緒に起きます。

| 動かし方 | 起きること |
|---|---|
| 作業中のタスクを In Progress 以外へ | 確保を解き、開いている質問を取り消す。runner が agent の tab を閉じる(画面からなら、すぐに割り込む)。Todo へ動かした場合は、空きができ次第 agent を起こし直す |
| レビュー以外から In Progress へ(下の行の Done からの差し戻しを除く) | 「人が作業中と決めた」として置く。runner は agent を起こさず、Todo にも戻さない。agent に任せるには Todo へ動かす |
| In Review から In Progress へ | 差し戻し。runner が agent を起こす。コメントを付けると直し方が伝わる |
| Done から In Progress へ、コメントを付けて | 差し戻し。runner がコメントを渡して agent を起こす。Chief of Staff 経由の移動は本人の発言がコメントになるので、いつも差し戻しになる |
| In Review 以外から In Review へ | output の無いレビュー待ちになる。進めると Done、コメントを付けて進めると差し戻し |
| どこからでも Done・Canceled へ | 確保・質問・まだ送っていない外への送信を閉じる |

理由はコメントで経緯に残せます(`--comment`)。直前の操作は `z`(`sb tasks undo`)で戻せます。ただし、止めた agent の tab を runner が閉じた後は、戻しても pane は復活しません。許可の依頼への「許可」は、agent がその許可で実行した後は戻せません(実行したものは取り消せないため)。

### 本人を待つものの並び順

基本の順番は、後回しを最後にして、72 時間を超えて待つ納品前レビュー(古い順)→ 期限が近いもの → Urgent → agent が止まっている質問・許可 → 定義の承認 → 納品前レビューです。同じ段の中は priority、待っている時間の順です。定義の承認がないと agent は始められないので、レビューより先に出します。

72 時間を超えた納品前レビューは在庫として扱い、Chief of Staff が並べる時も先頭に出します。カードと Slack の DM の選択肢は「進める」(承認)と「止める」(アーカイブ)の 2 つになります。画面ではコメントを書くと「修正」になり、差し戻せます。後回しにしたものは含みません。

`tools.json` の `"chiefOfStaff": { "arrangeInbox": true }` を足すと(試験的な機能。runner の再起動が要ります)、画面と Slack の DM は Chief of Staff の順番で出します。Chief of Staff は、どこで流れが詰まっているか(agent の空き、Todo の数、待っている種類ごとの件数)、期限、タスク同士の関連を見て並べます。並べ方は `agents/judgment/chief-of-staff.md`(Org の上書きは `orgs/<key>/judgment/`)の文で変えられ、直すと次の runner の確認から並べ直します。いま見ているカードは先頭のままです。Chief of Staff が答えられない時は、基本の順番に戻ります。`sb inbox next` は常に基本の順番です。

Chief of Staff(Slack の DM と Inbox のチャット)も、本人の発言が頼んだ時は、定義の承認、レビューの承認と差し戻し、完了、アーカイブ、後回し、agent の質問への回答まで行います(許可・送信・削除は本人だけです)。簡単な質問には、Chief of Staff より先に軽いモデル(Haiku 5.5)が台帳を読むだけで数秒で答えます(速答。[案と計測](docs/quick-answer-routing.md))。頼みごとや判断を求める発言、ファイル付きの発言、入力欄でモデルを選んだ発言は Chief of Staff が答えます。Chief of Staff は Claude Code でだけ動きます。Codex は実行できるコマンドを絞れないため、`tools.json` の `chiefOfStaff` に `codex` を指定しても claude が答えます。本人の名前での書き込みは、本人の発言の言葉を引用できる時だけ通り、Chief of Staff が自分の判断で決めることはありません。引用なしで書けるのはタスクへのコメントだけで、Chief of Staff の名前で残り、本人の指示としては扱われません。発言にタスクの番号が無くても、直前に話していたタスクや成果物、タイトルの言い回しで 1 件に決まる時は、Chief of Staff がそのタスクを操作し、番号の指定が無かったことをタスクのコメントに残します。決まらない時だけ聞き返します。引用した発言が別のタスクの番号だけを含む操作は通りません。runner が行える移動は、図のルートのままです。

agent は、誰も作業していないタスクを、本人の言葉なしでアーカイブできます。担当の無いタスクに自分の仕事を置いている場合は、Org の `tools.json` に `"agentArchive": { "unassignedNeedsWords": true }` を足すと、担当の無いタスクのアーカイブに本人の言葉の引用が要るようになります(下の表)。

### 担当の agent も状態を動かす

agent は担当のタスクを `sb tasks state <EX-8> <state> --reason …`(MCP の `tasks_state`)で動かします。On Hold・Draft・Todo・In Progress・In Review へは理由だけで動きます。人の判断を兼ねる移動(Done・Archived、閉じたタスクの再開、定義の承認になる Draft からの移動、人が動かしたタスクを戻すこと)は、前の提出より後のコメントか回答にある本人の言葉を `--said` に引いた時だけ通ります。誰がなぜ動かしたかはタスクの経緯に残り、人はいつでも動かし直せます。この移動は何も送りません。`sb tasks move` などの人のコマンドは、agent からは今までどおり断ります。

別のタスクに知らせることがある時は、agent が `sb comment <EX-9> --body …`(MCP の `comment`)で、同じ Org のどのタスクにもコメントできます。経緯には「claude-code (EX-8)」のように書いた側のタスクの番号が付き、相手の agent は次に起動した時に、本人の指示ではない連絡として読みます。別の Org のタスクへは書けません。

## Initiatives と Pulse: タスクが何に効いているかを週に 1 回読む

Initiative は、Linear の [Initiatives](https://linear.app/docs/initiatives) にならった目標の単位です。名前・説明・Owner(1 人)・状態・目標日・親を持ち、親子は一覧で入れ子の木になります。Project を付けると、その Project のタスクが自動でひも付きます。タスクごとに別の Initiative を指定した時は、タスクの指定が優先です。進捗は、その Initiative にひも付くタスクの完了の割合です。

画面のほか、`sb initiatives` と MCP からも作成・編集できます。他の場所で管理している目標は、`tools.json` の `initiatives.import.command` に「JSON を出力するコマンド」を書くと取り込めます。形は `orgs/example/initiatives.json` を見てください。取り込んだものは読み取り専用で、取り込み元へは何も書きません。

毎週日曜の 18 時(日本時間)に Chief of Staff が、その週(月曜からの)タスクの進み方から、各 Initiative の更新(健康度と本文)を下書きします。時刻は `tools.json` の `initiatives.updates.hour` で変えられ、`initiatives.updates.enabled` を `false` にすると下書きを作りません(目標の達成がチームの成果で決まり、本人のタスクからは健康度を言えない Org 向け)。日曜の夜に Mac が眠っていた時は、月曜のうちに作ります。下書きは Inbox に「今週の weekly report」として 1 件にまとまり、まとめて承認するか、1 つずつ直す・棄却します。承認した更新は毎週積み上がり、Pulse の画面で新しい順に読めます。承認・直し・棄却の結果は、下書きの規則(`agents/judgment/weekly-report.md`)の改善に使います。

## crux review: 依頼で埋まる週に、目標に効く仕事を差し込む

取り込みが拾うのは、メール・チャット・会議で頼まれた仕事です。誰も頼んでこないが目標に効く仕事は、board に並びません。`cruxReview` を有効にすると、runner が毎週月曜の朝(日本時間)に「今週の crux review」のタスクを Todo で立てます。

agent は Org の `context/crux.md` に書いた「正とするもの」(ビジョンと目標)と事実の場所を読み、Rumelt の言う crux(最も重要で、手を付けられる難所)を 1 つに絞って診断します。どの目標にも効かない仕事は「やめる」候補に挙げ、今週しっかり取り組むタスクを 3 件まで Triage に提案します。レビューでは、組織全体の活動と本人の仕事の履歴(直近 4 週の Done)の現状、方針を保つか直すか、解くべき課題の一覧と今週の crux を示します。Initiative の更新の下書きを止めていても動きます。

KR や Initiative の達成そのものを題や成果にしたタスクは起票しません。タスクは目標を動かす具体的な 1 つの仕事にします。定点の指標(直近 7 日の Done のうち Initiative 付き・run が 2 回以上の割合、In Review の在庫)は `sb crux facts` で数えます。

提案は Triage に置かれるので、あなたが Inbox で進めるまで動きません。棄却やアーカイブに添えたコメントは判断ルールになり、次の週の提案に効きます。手順は skill `.agents/skills/swarm-board-crux/`、`crux.md` の雛形は `orgs/example/context/crux.md` です。

## 育つ仕組み: あなたの答え方が次の判断になる

swarm-board は、あなたが Inbox や Chief of Staff との会話で答えた記録を捨てずに、agent と Chief of Staff の判断の材料にします。育つものは 2 つです。どちらも、ふだんの操作のほかに追加の作業は要りません。

```mermaid
flowchart TB
  you(("人"))
  log[("DB の経緯")]
  rules["判断ルール"]
  key["正解データ"]
  guides["agent の skill と<br/>プロンプト"]
  draft["改善案<br/>(採点済み)"]
  skill["判断の skill<br/>(Org ごと)"]
  agents["agent・triage<br/>Chief of Staff"]

  you -- "承認・FB・回答<br/>付け替え・言い直し" --> log
  log -- "毎日" --> rules
  log --> key
  key -- "事例に変化があれば採点<br/>Org ごとに24時間に1回まで" --> draft
  draft -- "提案の条件を<br/>満たせば Inbox へ" --> you
  you -- "go" --> skill
  you -. "棄却の<br/>コメント" .-> draft
  rules -- "聞く前に検索" --> agents
  skill --> agents
  log -- "2件以上のタスクに指摘<br/>改善タスクが開いていなければ起票" --> guides
  guides -- "直して許可を取る" --> you
  guides --> agents
  agents -- "判断待ちだけ" --> you
```

### 判断ルール(毎日): 一度答えたことは、二度聞かない

runner は 1 日 1 回、project ごとに、あなたの判断のうち言葉が付いたもの(承認や棄却に添えたコメント、レビューの FB、質問への答え、アーカイブの理由)を読み、短い規則にまとめて DB に足します。どの規則も元になった判断を指しているので、根拠を辿れます。

agent と triage は、あなたに質問する前に `sb rules search` で規則を探す決まりです。例えば、事例集の資料作りで「効果の数字が無い事例は外す」と一度答えたとします。次に似た資料を作る agent はこの規則を見つけて従うので、同じ質問は Inbox に来ません。

### 同じ種類の質問が 3 件たまると、判断ルールの案が届く

runner は 1 日 1 回、直近 14 日の質問と答えを読み、「〜の時は〜する」の 1 行があれば聞かずに済んだ質問をまとめます。3 件以上で 2 タスク以上にまたがる集まりがあれば、Chief of Staff が判断ルールの案を Triage に 1 件置きます。許可の依頼(送信・公開・削除など)は数えません。案は、あなたが「進める」を押すまでルールになりません。agent は `sb rules adopt <案の id>` で足し、コメントで外した番号は足しません。棄却やアーカイブした案は繰り返しません。止める時は `tools.json` に `"ruleProposals": { "enabled": false }` を書きます。

### 判断の規則は事例が変わった時に採点する

Chief of Staff と triage がどう判断するかは、`agents/judgment/` の規則ファイルに書いてあります。週次の更新の下書き(`weekly-report.md`)の規則も同じ場所にあり、あなたが直して承認した健康度と本文を正解に、同じ手順で直します。Chief of Staff の規則は `chief-of-staff.md` で、発言をどのタスクに振り分けるかと、判断待ちをどの順に並べるかを決めます。triage の規則は、ルーティング・定義の下書き・優先度・Initiative・大きさ・モデルと effort を決めます。モデルは Sonnet か Opus で、explore のタスク(ラベル `kind=explore`)の agent だけは Fable で起こします。定義と優先度は、Claude Code に「EX-12 の定義を書いて」「優先度を付けて」と頼んで単独でも使えます(skill `swarm-board-define`・`swarm-board-prioritize`)。skill は triage と同じ規則の文を読み、定義は下書きとして書くので、承認するのはあなたです。

取り込みで起票するか(`intake.md`)、自動クローズで終わったとみなすか(`auto-close.md`)、decisions の候補に選ぶか(`decisions.md`)の規則も同じ場所にあり、同じ手順で直します。

`tools.json` の `shapingReview.enabled` を `true` にすると、runner は5分間隔で確認します。初回は過去28日間に採点対象の事例があれば実行します。次からは事例の追加や変更があった時に、前回正常に終わった採点から Org ごとに24時間以上空けて実行します。失敗した時は1時間後に再試行できます。`shapingReview.hour` は無視します。

標準の採点は次の手順で進みます。

1. 過去 4 週の判断ごとに、あなたの扱いを正解とします。Chief of Staff の場合は、作ったタスクをあなたがアーカイブした、着手前に完了にした、同じことを言い直した、Chief of Staff の並べ順と違う順に片付けた、といった扱いが正解の材料です。「違う」という訂正も材料になります。取り込み・自動クローズ・decisions の候補は、次を正解にします。
   - 取り込み: 起票されたタスクをあなたがアーカイブ・取り消し(Canceled へ移動)したか、着手前(Triage・Backlog)に完了にしたら起票しすぎ、進めたら正しい起票です。進めた後の完了は正しい起票のままです。棄却は起票の正解に数えません(取り込みと Chief of Staff の両方)。拾い漏れは採点しません。
   - 自動クローズ: あなたが取り消した(`z` か、Done から戻した)ら間違い、2 日以上 Done のままなら正しい判定です。
   - decisions の候補: 承認の後に agent がページを書いた候補は残したもの、外した候補とアーカイブした提案は外したものです。
   - この 3 つは、正解が合わせて 5 件以上、両側に 2 件以上たまるまで採点せず「件数不足」と出します。件数不足の規則ファイルは書き換えません。
2. 今の規則で同じ場面を判断し直し、採点します。
3. model が、外した場面を読んで規則を書き換え(足す・まとめる・消す)、同じ場面で採点し直します。
4. 採点できたファイルのまとまりごとに合否を決め、通過した変更を1件のタスクとして Inbox に出します。下げ幅は0.04点と1件分のうち大きい方まで許容し、採点時の丸めも考慮します。この範囲内で本文が短くなるか、いずれかの判断の上げ幅が基準に達すれば通過します。上げ幅の基準は0.04点と2件分のうち大きい方で、上限は0.5点です。
5. あなたが go すると、`sb judgment apply` が `orgs/<key>/judgment/` に書き、次の呼び出しから効きます。棄却した時のコメントは、次の改善案に渡ります。

採点の推移は `sb judgment scores` で確認できます。`shapingReview.evolution: true` を追加すると、未使用の事例で複数の改善案を比較し、採用後も採点します。詳しくは[採用条件と採用後の検証](docs/learning-loop.md)を参照してください。

### 2件以上のタスクに指摘が付くと改善タスクを立てる

`shapingReview.enabled` が `true` の時、runner は agent の仕事に付いた本人の指摘を5分間隔で確認します。判断の規則の採点とは独立しており、前回の採点から24時間経っているかにかかわらず起票できます。

1. 前回の改善タスクを起票した後、2件以上のタスクにそれぞれ指摘が付き、既存の改善タスクがすべて Done または Canceled なら、runner が Todo に1件起票します。初回は直近14日間の指摘が対象です。
2. agent が指摘ごとの原因を調べ、skill・プロンプト・コードを worktree で直します。この Org だけの決まりは `orgs/<key>/instructions.md` に、差分への許可を得てから書きます。
3. main へのマージは、あなたの許可の後です。直す箇所がなければ、agent がその根拠を提出します。

改善タスクの手順は skill `.agents/skills/swarm-board-improve/` にあります。

### Chief of Staff への要望は、その場で直させる

Chief of Staff との会話で swarm-board 自身への要望や不具合を話すと、Chief of Staff はそれを `systemProject` のタスクにします。要望がはっきりしていれば、定義の承認を待たずに agent が起き、直した結果は納品前レビューとして Inbox に来ます。棄却やアーカイブのコメントに書いた指示も、同じようにタスクになります。

### Chief of Staff ができない操作は、worker に任せる

Chief of Staff のシェルは、DB を調べる操作とあなたの判断を書く操作に限っています。ファイルを開く、localhost で表示するといった頼みは、Chief of Staff が `代行` のラベルのタスクにし、runner が Claude Code の worker を pane に起こして実行します。あなたが待っているので、同時実行の上限を超えていても起きます。localhost のサーバーは、タブを閉じた後も残る形で起動し、URL と止め方が Inbox のレビューに届きます。

## パッケージ

| パッケージ | 役割 |
|---|---|
| `core` | DB。SQLite(既定)と Postgres(共有)で同じ API |
| `server` | HTTP API と、Web UI への変化の配信 |
| `web` | Inbox・Board・Initiatives・Pulse の画面(React) |
| `cli` | `sb` コマンド。人も agent も使う |
| `mcp` | `sb` と同じ操作を MCP のツールとして出す |
| `runner` | 常駐の実行役。起動・回収・Chief of Staff・定義の下書き・取り込み |
| `slack` | Inbox を Slack の DM で 1 件ずつ回す bot(任意) |
| `guard` | agent の hook(Claude Code・Codex・Grok・Cursor・Copilot で共通)。外へ書き込むツール呼び出しを、人が許可した中身だけ通す(Claude Code は送信・公開などの本人の名前で出るもの、Codex・Grok・Cursor・Copilot は MCP の書き込みを含むすべて)。Claude Code には runner が起動のたびに `--settings` で渡すので、手で登録する必要はない |
| `handoff` | 人の判断を「判断ルール」に蒸留する |

## 必要なもの

最小構成は、Node・pnpm・herdr・Claude Code の 4 つです。

| 道具 | 版 | 用途 |
|---|---|---|
| Node.js | 22.18 以上 | `.ts` をそのまま実行する |
| pnpm | 11 | 依存の導入 |
| [herdr](https://github.com/ogulcancelik/herdr) | 0.8 で確認 | runner が agent を tab と pane に起動する |
| Claude Code | 2.1 で確認 | agent、Chief of Staff、定義の下書き、取り込み |

Claude Code は、サブスクリプションのログインで使います。`ANTHROPIC_API_KEY` が設定されていると、runner は agent を起動しません。

次のものは任意です。

| 道具・設定 | 使う場面 |
|---|---|
| Codex・Cursor・Copilot の CLI | その agent も並べたい時(`grok` の実行先も Cursor の CLI で動きます) |
| Slack アプリ | Inbox を Slack の DM で回したい時(`docs/slack-app-setup.md`) |
| claude.ai のコネクタ・`gh` | Gmail・GitHub・Calendar などから起票したい時 |
| Postgres | DB をチームで共有したい時 |
| launchd(macOS)・systemd(Linux) | server・runner・Slack bot を常駐させたい時 |

## はじめかた

clone したフォルダで Claude Code か Codex を開き、「セットアップして」と頼むのが一番簡単です。同梱の skill(`.agents/skills/swarm-board-setup/`)が、前提の確認から、試しのタスクを 1 件流すところまでを一緒に進めます。手で進める時は、次の手順のとおりです。

### 1. 最初の Org を用意する

```bash
git clone https://github.com/tamagodo-fu/swarm-board.git
cd swarm-board
pnpm install
node packages/cli/src/bin.ts init
```

`sb init` は、前提の確認、`orgs/<key>/` の作成(`instructions.md`・`context/`・`tools.json`)、DB への Org の登録を 1 回で行います。聞かれるのは、Org のキー・表示名・使う agent・社内のメールドメイン・リポジトリを置くフォルダの 5 つです。社内のメールドメインは、agent が「社外の人が関わるか」を判断する時に使います。空のままなら、本人のメールのドメインが使われます。

質問なしで流す時は、フラグで渡します。

```bash
node packages/cli/src/bin.ts init --yes --key ACME --name "Acme Inc" \
  --internal-domain example.com --project-root ~/src
```

| フラグ | 意味 | 省いた時 |
|---|---|---|
| `--key` | Org のキー(英大文字で始まる 10 文字まで)。タスクの番号は `ACME-1` の形になる | 必須 |
| `--name` | 表示名 | キーと同じ |
| `--agent` | `claude-code`・`codex`・`grok`・`cursor-carbon`・`cursor-neon`・`copilot-carbon`・`copilot-neon`(複数可) | `claude-code` |
| `--internal-domain` | 社内のメールドメイン(複数可) | 本人のメールのドメイン |
| `--project-root` | タスクの project と同じ名前のリポジトリを探すフォルダ(複数可) | `~/src` |
| `--force` | 既にある `instructions.md` と `tools.json` を上書きする | 既にあれば止まる |

### 2. 起動する

`sb init` が最後に、使う環境変数と起動のコマンドを表示します。流れは次のとおりです。

```bash
export SWARM_BOARD_DB="$HOME/.local/state/swarm-board/board.db"
export SWARM_BOARD_ORGS_DIR="$PWD/orgs"
export SWARM_BOARD_AGENT_GUIDE="$PWD/.agents/skills/swarm-board-work/SKILL.md"

pnpm --filter @swarm-board/web build
node packages/server/src/main.ts            # http://127.0.0.1:4517

# 別の端末で(herdr の中で、同じ環境変数を設定して)
node packages/runner/bin/sb-runner.ts --org ACME
```

server・runner・CLI・guard・Slack の bot は、同じ規則で DB を選びます。`SWARM_BOARD_DATABASE_URL`(Postgres。スキーマは `SWARM_BOARD_PG_SCHEMA`)があればそれを、無ければ `SWARM_BOARD_DB`(省くと `~/.local/state/swarm-board/board.db`)を使います。環境変数は、すべてのプロセスで同じ値にしてください。`SWARM_BOARD_DB` の隣に `ledgers.json` があると、そこに書いた Org ごとの台帳を開きます([Org ごとの台帳と、Org の引っ越し](docs/org-ledgers.md))。

台帳を別のマシン(VM など)に置いた時は、手元のマシンで `SWARM_BOARD_DB=ssh://<host>` にします。手元の `sb`・guard・MCP・runner は、store の呼び出しを 1 回ずつ ssh でそのマシンの `sb ledger-serve` に送ります(取引と時計は台帳のマシンに残ります)。ssh は聞き返さない設定で 1 本の接続を共有するので、鍵は `~/.ssh/config` の `Host` に書いておきます。そのマシンの ssh で `sb` が PATH に無い時は、`SWARM_BOARD_LEDGER_COMMAND` に `ledger-serve` で終わるコマンドを書きます。両方のマシンは同じ版にします(違うと断ります)。手元の agent の pane では、guard がそのホストへの ssh・scp・rsync を断ります。

画面からタスクに送った指示と「止める」(作業中のタスクを別の状態へ動かした時を含む)は、server が `herdr` で agent の pane に届けます。server も、`herdr` が見える `PATH` と runner と同じ `SWARM_BOARD_STATE_DIR` で起動してください。

### 3. 仕事を足す

Web UI でタスクを作るか、`sb tasks create` で起票します。根拠(元のメール・Issue・議事録などの URL)を `--attachment` で付けると、定義の下書きが正確になります。project は agent が作業するリポジトリのフォルダ名です。空の時は triage か起動直前の runner が内容から判定し、どれにも属さない雑務は専用の空フォルダ(`<--project-root の最初>/swarm-board-work/<識別子>`)で起動します。project に書いた名前のフォルダが `--project-root` の下に無いタスクは起動しません。

### 機能を足す

`orgs/<key>/tools.json` にキーを足すと、その Org で機能が有効になります。

| キー | 機能 | 詳しくは |
|---|---|---|
| `intake.sources` | Gmail・GitHub・Calendar・Drive・Apple Notes・Gemini のメモから起票 | `docs/intake-sources.md` |
| `slackIntake` | Slack のメンションと DM から起票。有効な Org の Chief of Staff は、Claude Code の claude.ai の Slack コネクタで Slack を検索して読める(読み取りだけ) | `docs/intake-sources.md` |
| `autoClose` | 1 日 2 回、誰も作業していないタスクの成果物を読み、終わったもの(URL の根拠つき)を Done にする。取り消せる | `packages/runner/src/org-config.ts` |
| `shapingReview.enabled` | `true` で5分間隔の確認を有効にします。判断事例が変わると Org ごとに24時間に1回まで採点します。条件を満たす指摘があれば、採点とは独立して agent の改善タスクを立てます。 | [判断の規則と agent の改善](docs/learning-loop.md) |
| `intake.person` | 本人の名前・メール・別名。取り込みと Slack の返信の判定で、本人を見分けるのに使う | 同上 |
| `delivery.afterApproval`・`delivery.byKind` | 承認の後に agent が送る(`send`)か、送らずに Done にして本人が送る(`draft`)か。`byKind` は送り先の種類ごとの上書きで、種類は `slack-internal`・`slack-external`・`email-internal`・`email-external`・`github`・`other`(agent が `sb submit --send-kind` で付けます。省くと `other`)。送る中身と送り先に `internalDomains` の外のメールアドレスや Slack Connect のチャンネル ID があれば社外にも数え、チャンネル ID の無い `slack-internal` も社外に数えます。数えた種類がすべて `send` の時だけ送ります。`delivery` が無ければ `send`、`sb init` で作る Org は `draft`、読めない値は `draft` | `packages/cli/src/delivery.ts` |
| `agentArchive.unassignedNeedsWords` | `true` にすると、agent は担当の無いタスクを、そのタスクに残る本人の言葉を `--said` に引いた時だけアーカイブできます。引けるのは、本人がそのタスクを最後に動かした時より後の言葉です。担当のあるタスクと、本人の操作は変わりません。agent が取得した Todo は担当が付くので、対象は本人が置いた On Hold と Draft、まだ誰も取っていないタスクです。agent の誤った片付けを防ぐ設定で、環境変数を書き換える agent までは防ぎません。省くか `false` なら、誰も作業していないタスクは言葉なしでアーカイブできます。`tools.json` やこの設定が読めない形の時は、言葉を求めます。台帳を開くマシンの `tools.json` を読みます | `packages/cli/src/agent-archive.ts` |
| `slack.autoSend`・`slack.prefix` | agent が社内の Slack に許可なしで送れるようにする(省くと送信のたびに許可を取る)。送る時は `prefix` の文を文頭に付ける(既定「AIアシスタントによる代理の連絡です」) | `packages/runner/src/org-config.ts` |
| `initiatives.import` | `command` が出力する JSON を Initiative として取り込む(起動時と 1 時間ごと) | `orgs/example/` |
| `initiatives.updates` | 週次の更新の下書き(既定で有効。`enabled: false` で止める) | `packages/runner/src/org-config.ts` |
| `cruxReview` | 毎週月曜の朝、目標に照らした crux review のタスクを立てる。agent が事実で診断し、今週のタスクを Triage に 3 件まで 提案する(下の「crux review」) | `.agents/skills/swarm-board-crux/` |
| `systemProject` | 判断の規則の改善案、システムへの FB、Chief of Staff に話した swarm-board への要望を起票する project。要望がはっきりしていれば定義の承認を待たずに Todo になり、runner の次の確認で agent が起きる(あいまいなら聞き返すか Triage)。既定はこのリポジトリのフォルダ名。このフォルダが `projectRoots` の下に無いと、そのタスクは起動しない | `packages/runner/src/org-config.ts` |
| `projects.<project>.worktree` | `true` の project は、runner がタスクごとに git worktree(checkout の隣の `<checkout>.wt/<識別子の小文字>`、ブランチ `wk/<同じ名前>`、`main` から)を作り、agent をそこで起こす。同じタスクの次の起動は同じ worktree を使う。Done になり変更が残っていなければ worktree を外す(ブランチは残る)。`systemProject` は既定で `true`。`true` でない project でも、agent は repo の本体を直すタスクでは `swarm-board-work` の手順で自分で worktree を作るかを判断する(agent が作った worktree は runner が消さない) | `packages/runner/src/worktree.ts` |
| `runner.agents` | その Org で担当の決まっていないタスクを起動する agent(例 `["codex"]`)。swarm-board が自分で起票するタスク(Chief of Staff の雑務、skill の改善、判断ルールの案、crux review、decisions 候補)は Claude Code が担当し、ここに `claude-code` が無い Org では先頭の agent が担当します。担当を指定したタスクは指定が優先します | `packages/cli/src/default-delegate.ts` |
| `runner.claudeOnCodexLimit` | `true` にすると、Codex が利用上限の間は、Codex が担当のタスクを Claude Code で起こします。担当は Codex のままで、上限が解けると止めて Codex で起こし直します。Claude も上限の間は待ちます | `packages/runner/src/runner.ts` |
| `runner.codexOnClaudeLimit` | `true` にすると、Sonnet と Opus の両方が利用上限の間は、通常のタスクを Codex に引き継ぎます。Codex も上限の間は、タスクを Grok に引き継ぎます(Cursor の CLI の Grok モデル。Cursor の guard の hook が無い間は引き継がず待ちます)。Chief of Staff は Grok に切り替えません。Claude Code の上限が解けると Claude Code に戻し、Codex だけが先に解けると Grok を止めて Codex に戻します。Chief of Staff の会話タブは、その会話で上限を検知すると Codex に切り替わります。ChatGPT にログイン済みの Codex CLI が必要です | `packages/runner/src/runner.ts` |
| `runner.elsewhere` | 別のマシンの runner に回す担当名か project(例 `["claude-code-mac", "my-repo"]`)。そのタスクを runner は起動せず Todo のまま残し、その pane を見張らず、同時実行の枠にも数えない。開始待ちの理由には「別のマシンの runner に回っている」と出る。ブラウザが要るタスクや、手元にしか無い repo のタスクを手元のマシンに回す時に使う | `packages/runner/src/runner.ts` |
| `runner.localTextModel` | 本文だけで済む短い要約・翻訳・箇条書き・敬語への書き換えを、Pi SDK 経由でインストール済みの Ollama モデルに任せます。省略時は無効です。 | [設定と対象条件](docs/local-text.md) |
| `runner.localReplyDrafts`・`runner.localBrowserUrls` | ローカルで返信の下書きや許可したページの読み取りを行います。 | [設定と対象条件](docs/learning-loop.md) |
| `shapingReview.evolution` | `enabled: true` に加えて `evolution: true` を指定すると、初稿の差し戻しを集計し、未使用の事例で複数の改善案を比較します。 | [採用条件と採用後の検証](docs/learning-loop.md) |
| `runner.only` | 台帳を別のマシンに置いた手元のマシン(`SWARM_BOARD_DB=ssh://<host>`)の tools.json に書く。ここに並べた担当名か project のタスクだけを、`runner.agents` の agent で起動する。取り込み・Chief of Staff・判断の改善は動かさない(台帳のマシンの runner の仕事)。確認のたびに、agent の成果物を台帳のマシンに送り、タスクの添付を取ってくる(rsync。消すことはしない)。台帳が別のマシンにある時、`runner.only` の無い Org は動かさない(二重に動かないため) | `packages/runner/src/runner.ts` |
| `accounts` | Org のサインインがどのアカウントかを名前で書く(token は書かない)。`github` を書くと、agent はそのアカウントで `gh` を実行する。Org を移す時に、作り直すサインインの一覧に出る | [Org ごとの台帳](docs/org-ledgers.md) |
| `browser.profile`・`browser.session`・`browser.playwrightProfile` | 本人が 1 回ログインした agent-browser のプロファイルを、agent の pane に渡す(取り込みが起票したタスクと、閉じ込めた pane には渡さない)。agent は社内のシングルサインオンの奥のアプリも本人としてブラウザで操作できる。`session` の既定は `swarm-board`。`playwrightProfile` を足すと、録画や本人が見ながらの作業に playwright-cli も使える | `docs/browser.md` |
| `sandbox.intakeTasks`・`sandbox.allowedDomains` | 既定は無効。`true` にすると、取り込み(Slack・Gmail など)が起票したタスクの Claude Code の pane を閉じ込める(下の「取り込み由来のタスクを閉じ込める」)。`allowedDomains` は、その pane のシェルのコマンドが追加でつなげるホスト名 | `packages/runner/src/sandbox.ts` |

タスクが Codex または Grok に切り替わると、作業フォルダとボードの履歴を引き継ぎます。隔離されたタスクは Claude Code の空きを待ちます。Chief of Staff は上限で止まった依頼の照会から再開します。Codex で応答する間はボードの照会と一部の操作を使えます。

#### 取り込み由来のタスクを閉じ込める

取り込みが起票したタスクには、他の人が書いた文(メール、Slack の投稿など)が入ります。`sandbox.intakeTasks: true` にすると、そのタスクの Claude Code の pane は次の形で起きます。任せる先の指定が無いタスクは、Claude Code が受け持ちます。

- 本人の user 設定・hook・plugin・MCP サーバーを読まず、web を読むツールもありません。ファイルを読むツールは作業フォルダの中に限ります。
- シェルのコマンドは Claude Code の sandbox の中で動きます。DB、状態フォルダ、`orgs/`、swarm-board のコード、ホームフォルダは読めません。ネットワークは server の agent 用の口と `allowedDomains` だけです。
- `sb` は `tasks get`・`claim`・`heartbeat`・`comment`・`ask`・`submit` だけで、そのタスクにしか届きません。本人の操作はできません。添付は URL だけです。
- commit、依存の追加、送信、公開はできません。agent は下書きを output に残します。

準備:

1. server と runner の両方の環境に `SWARM_BOARD_AGENT_PORT`(`SWARM_BOARD_PORT` と別の番号、例 4518)を足します。
2. `orgs/<key>/tools.json` に `"sandbox": { "intakeTasks": true }` を足します。
3. server と runner を再起動します。

macOS と Claude Code でだけ働きます(確かめた版は 2.1.332)。準備が足りない時は、そのタスクは起動せず、runner の alert に理由が出ます。Codex など他の agent に任せたタスクは閉じ込めません。agent が作業フォルダに書いたファイルは、後で本人や他の agent が実行する前に中身を見てください。

判断の規則(定義の下書きや重要度の付け方)の雛形は `agents/judgment/` にあります。Org ごとに育った規則は `orgs/<key>/judgment/` に書かれ、雛形は書き換わりません。

Slack の bot を使う時は `docs/slack-app-setup.md`、常駐させる時は `agents/launchd/`(macOS)か `agents/systemd/`(Linux)のテンプレートを見てください。

## バックアップ: DB と添付・成果物を 1 回で退避して、戻す

タスクの経緯は DB に、添付と成果物は状態フォルダにあります。DB はファイルを名前で指すので、片方だけを戻すと参照が切れます。`sb backup` は両方を 1 つのフォルダに退避します。

```bash
node packages/cli/src/bin.ts backup ~/swarm-board-backups   # フォルダを省くと <状態フォルダ>/backups
# → ~/swarm-board-backups/swarm-board-backup-20261130-061500-123/  (時刻は UTC)
```

- 中身は `board.db`、`artifacts/`(agent の成果物)、`files/`(タスクの添付)、`chat-files/`(Chief of Staff に渡したファイル)です。
- server と runner を動かしたまま取れます。
- **`cp board.db` で写さないでください。** SQLite は WAL モードで動いているので、動作中に写したファイルは直近の書き込みが欠けたり、壊れたりすることがあります。
- `orgs/`(設定・コンテキスト・育った判断の規則)、Slack の token などの環境変数、状態フォルダのほかのフォルダ(取り込みの処理済みの記録、判断の改善の途中経過など)は入りません。`orgs/` と環境変数は別に控えてください。
- 古いバックアップは自動では消えません。ディスクの故障に備えるなら、別のディスクや同期フォルダを指定します。中身は DB と同じ機密として扱ってください。
- `backup` と `restore` は本人の操作です。agent の pane からは実行できません。

### 戻す: 常駐を止めてから `sb restore`

```bash
# 1. 常駐を止める(launchd は kill しても起こし直すので bootout する。手で起動した場合は Ctrl-C)
launchctl bootout gui/$(id -u)/com.swarm-board.runner
launchctl bootout gui/$(id -u)/com.swarm-board.server
launchctl bootout gui/$(id -u)/com.swarm-board.slack     # 使っている場合

# 2. 戻す
node packages/cli/src/bin.ts restore ~/swarm-board-backups/swarm-board-backup-20261130-061500-123

# 3. まず server だけを起こして Inbox を確かめ、それから runner を起こす
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.swarm-board.server.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.swarm-board.runner.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.swarm-board.slack.plist    # 使っている場合
```

- server・runner・Slack bot が動いている時や、DB をどこかが開いている時は、何も書き換えずに理由を出して止まります。
- 今の DB とファイルは消さずに、`*.before-restore-<時刻>` に名前を変えて隣に残します。
- 戻す先は `SWARM_BOARD_DB` と `SWARM_BOARD_STATE_DIR` で決まります。別の場所に戻して中身を確かめる時は、**両方**を指定してください(片方だけを普段と違う場所にすると、止まります)。
- 戻した DB は、退避した時点の状態です。その後に終わった作業や済んだ送信は、DB の上では未了に戻っています。runner は作業中だったタスクの agent を起こし直すので、起こす前に Inbox を確かめてください。取り込みの処理済みの記録は戻らないので、退避の後に取り込んだものは、もう一度は取り込まれません。必要なら、残った `*.before-restore-*` の DB で確かめてください。

### 定期的に取る: cron か launchd

毎日 3 時に取る cron の例です(`crontab -e`)。cron は shell の設定を読まないので、パスは絶対パスで書き、DB の場所を変えている場合は環境変数もこの行に書きます。

```cron
0 3 * * * /usr/local/bin/node /path/to/swarm-board/packages/cli/src/bin.ts backup /path/to/backups >> /path/to/backups/backup.log 2>&1
```

macOS の launchd なら、`~/Library/LaunchAgents/com.swarm-board.backup.plist` に次を置いて `launchctl bootstrap gui/$(id -u) <plist>` で登録します。3 時に Mac が眠っていた場合は、起きた時に実行されます。DB や状態フォルダの場所を変えている場合は、`EnvironmentVariables` に `SWARM_BOARD_DB` と `SWARM_BOARD_STATE_DIR` を足してください。

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.swarm-board.backup</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/swarm-board/packages/cli/src/bin.ts</string>
    <string>backup</string>
    <string>/path/to/backups</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardErrorPath</key><string>/path/to/backups/backup.log</string>
</dict>
</plist>
```

### 版を上げる時: migration の前の控えは自動

DB の形を変える版を起動すると、変える直前の DB を `board.db.bak-before-<番号>-<時刻>` として隣に残します(SQLite のみ。DB だけで、ファイルは含みません)。控えが取れない時は、migration を実行せずに止まります。控えは自動では消えないので、不要になったら消してください。

### Postgres の場合: `pg_dump` を使う

`sb backup` と `sb restore` は SQLite 専用です。Postgres では `pg_dump` / `pg_restore` で DB を退避し、状態フォルダの `artifacts/`・`files/` と、その隣の `<状態フォルダ>-chat-files/` を写してください。migration の前の控えも自動では取りません。

チームで 1 つの board を使うなら、Postgres を推奨します。DB のバックアップと復元を、データベース側の仕組みに任せられます。ただし添付と成果物は、今も各プロセスの状態フォルダに置かれます。

## 同梱の skill: 導入から納品までの 7 つの手順書

`.agents/skills/` に 7 つの skill があります。人が Claude Code や Codex に頼む時に使う skill が 5 つ、runner が起動した agent だけが読む skill が 2 つです。`kind=crux-review`・`kind=schedule` のようなタスクの種類の手順も skill に置き、runner がその本文を最初のプロンプトに入れます。runner と Chief of Staff の判断(triage・並べ順など)は skill ではなく、`agents/judgment/` の規則ファイルで行います。各 skill の手順とコマンドは [docs/skills.md](docs/skills.md) にまとめています。

Org ごとに育てたい手順(本人の好み、社内の資料の場所、固有名詞)は、同梱の skill を書き換えずに `orgs/<key>/skills/<skill の名前>/SKILL.md` に追記として書きます。判断の規則の雛形(`agents/judgment/`)と Org の規則(`orgs/<key>/judgment/`)の関係と同じで、`orgs/` は公開の repo に入りません。追記は同梱の手順の後に読まれ、食い違う時は追記が勝ちます。Claude Code と Codex は同じ名前の skill を合成しないので、swarm-board が自分で組み合わせます。runner は起動する agent の最初のプロンプトに入れ(`swarm-board-work` は追記のパスを、`kind=…` の手順は本文を)、人が頼む skill は `sb skills extra <skill の名前>` で読みます。改善タスク(`kind=improve-agents`)で見つかった Org だけの手順も、ここに書きます。

| skill | 呼ばれる時 | 使う人 | 中身 |
|---|---|---|---|
| `swarm-board-setup` | clone した直後に「セットアップして」 | 導入する人 | 前提の確認から、試しのタスクを 1 件流すまで |
| `swarm-board-ops` | 「タスクを足して」「何が詰まってる?」「再起動して」 | 運用する人 | 起票、Inbox の片付け、機能の追加、判断の規則を育てる、ログと再起動、止まった時の切り分け |
| `swarm-board-define` | 「EX-12 の定義を書いて」 | 本人と agent | タスクの定義(成果・受け入れ基準・形)の下書き。承認は本人 |
| `swarm-board-prioritize` | 「EX-12 の優先度を付けて」 | 本人と agent | タスクの優先度付けと、その理由の記録 |
| `swarm-board-crux` | 「crux review して」、毎週月曜の `kind=crux-review` のタスク | 本人と agent | 目標に照らした診断と、今週のタスクの提案(Triage に 3 件まで)  |
| `swarm-board-work` | runner がタスクで agent を起動した時 | タスクを進める agent | DB の読み方、確保(lease)と心拍、人への質問、外への送信、output の提出 |
| `swarm-board-schedule` | runner が `kind=schedule` のタスクで agent を起動した時 | タスクを進める agent | 本人の代理での日程調整 |
| `swarm-board-chore` | runner が雑務(`chore:<種類>`)のタスクで agent を起動した時 | タスクを進める agent | 済んでいるかの確認と、範囲の中の雑務の実行。範囲の外は最後の一手だけを本人に聞く |

### いつ呼ばれるか: タスクの一生の中の位置

```mermaid
flowchart LR
  clone(["clone"]) -- "「セットアップして」" --> setup["swarm-board-setup"]
  setup --> running(["常駐して動く"])

  subgraph life["タスクの一生"]
    direction LR
    triage["Draft<br/>(Triage)"] -- "① 定義を承認" --> todo["Todo"]
    todo -- "runner が起動" --> doing["In Progress"]
    doing -- "提出" --> review["In Review"]
    review -- "FB" --> doing
    review -- "③ 承認" --> done["Done"]
  end

  running --> life
  ops["swarm-board-ops"] -- "起票・移動" --> triage
  ops -. "いつでも<br/>(状態の確認・再起動・切り分け)" .- running
  auto["runner の triage<br/>(規則ファイル)"] -- "定義と優先度を自動で" --> triage
  define["swarm-board-define"] -. "本人が頼んだ時<br/>(同じ規則を読む)" .-> triage
  prio["swarm-board-prioritize"] -. "本人が頼んだ時" .-> life
  work["swarm-board-work"] == "agent が最初に読む<br/>(FB の後も)" ==> doing
```

- **導入**: `swarm-board-setup` が、前提の確認・`sb init`・環境変数・symlink・server と runner の起動までを、段階ごとに確かめながら進めます。設定ファイルや `~/Library/LaunchAgents` に書く前に了承を取ります。
- **起票から Draft まで**: ふだんは runner の triage が定義と優先度を自動で書きます。自分で頼み直したい時は `swarm-board-define`・`swarm-board-prioritize` を使います。どちらも triage と同じ規則の文(`sb judgment rules definition|priority`)を読むので、基準はそろいます。定義は下書きとして書かれ、承認するのは本人です。
- **Todo から In Review まで**: runner が起動した agent は `swarm-board-work` を読み、タスクを読む → 判断ルールを引く → lease を保つ → 決められないことだけ聞く → 提出する、の順に進めます。FB で差し戻されると、同じ手順書で FB から読み始めます。同じタスクがもう一度動く時、前の run の会話が残っていれば(同じ agent・同じフォルダ。Claude Code は今ログインしているアカウントの会話だけ)、runner はそれを resume で開き直して前回からの差分だけを渡します。開き直せない時は、新しいセッションにコメントの要約を渡して始めます。
- **いつでも**: 運用の相談は `swarm-board-ops` が受けます。状態は推測せず `sb` で読んでから答え、人の判断(承認・FB・送信の許可)は本人の言葉が無い限り代わりに下しません。

Codex は `.agents/skills/` を読み、Claude Code は `.claude/skills`(同じフォルダへの symlink)から読みます。agent はタスクごとの別のリポジトリで動くので、`swarm-board-work` は `~/.claude/skills/` と `~/.agents/skills/` にも symlink で張ります(`swarm-board-setup` が手伝います)。張らなくても、runner が最初のプロンプトで手順書の場所を渡します。`swarm-board-define` と `swarm-board-prioritize` を他のフォルダの Claude Code でも使う時は、同じように張り、`SWARM_BOARD_ORGS_DIR` をシェルにも設定します。

## いまの制約

- UI と agent への指示は日本語です。
- 定期ジョブの時刻(週次レビューなど)は日本時間で決め打ちしていて、祝日は扱いません。
- 取り込みを有効にすると、Gmail と GitHub の読んだものに `read-by-claude` ラベルを付けます。Slack には何も付けません。
- 常駐には macOS の launchd か Linux の systemd を使います(テンプレートは `agents/launchd/` と `agents/systemd/`)。Apple Notes の取り込みは macOS 専用です。
- agent はすべて herdr の pane で動きます。herdr を使わずに起動する経路はありません。

## ライセンス

MIT
