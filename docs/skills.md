# 同梱の skill: いつ、誰が、何のために使うか

swarm-board には、agent 向けの手順書が 8 つ skill として入っています(`.agents/skills/`)。人が Claude Code や Codex に頼む時に使う skill が 5 つ、runner が起動した agent だけが読む skill が 3 つです。タスクの種類(`kind=crux-review`・`kind=schedule`・雑務の `chore:<種類>`)の手順も skill に置き、runner がその本文(front matter を除く)を最初のプロンプトに入れます。runner と Chief of Staff は skill を名前で呼びません。triage や Chief of Staff の判断は、`agents/judgment/` の規則ファイルをプロンプトに入れて行います。規則ファイルは毎週採点して Org ごとに書き換える小さな判断の単位で、手順書とは育て方が違うためです(`agents/judgment/README.md`)。

Org だけの手順は、同梱の skill を書き換えずに `orgs/<key>/skills/<skill の名前>/SKILL.md` に追記として書きます。同梱の手順の後に読まれ、食い違う時は追記が勝ちます。skill の一部だけを Org の決まりにする時は、置き換える箇所を名指しして書きます(例: 「3. の空き時間を探す範囲は、平日 9:30〜19:00 にする」)。残りの手順は同梱のまま使われ、同梱の更新も届きます。runner は最初のプロンプトに入れ、人が頼む skill は `sb skills extra <skill の名前>` で読みます(README の「同梱の skill」)。

| skill | 呼ばれる時 | 使う人 | 書くもの |
|---|---|---|---|
| [`swarm-board-setup`](#swarm-board-setup-clone-した後の導入を最後まで進める) | clone した直後に「セットアップして」と頼んだ時 | 導入する人 | 環境変数・symlink・launchd・systemd(どれも了承を取ってから) |
| [`swarm-board-ops`](#swarm-board-ops-日々の運用を本人と一緒に回す) | 「タスクを足して」「何が詰まってる?」「再起動して」と頼んだ時 | 運用する人 | 起票、状態の移動、`tools.json`(了承を取ってから) |
| [`swarm-board-define`](#swarm-board-define-定義の下書きを書く) | 「EX-12 の定義を書いて」と頼んだ時 | 本人と agent | タスクの定義の下書き |
| [`swarm-board-prioritize`](#swarm-board-prioritize-優先度を理由と一緒に付ける) | 「EX-12 の優先度を付けて」と頼んだ時 | 本人と agent | タスクの優先度と理由 |
| [`swarm-board-crux`](#swarm-board-crux-目標に照らして今週のタスクを提案する) | 「crux review して」と頼んだ時、毎週月曜の `kind=crux-review` のタスク | 本人と agent | 診断と、Triage への提案(3 件までと、大きなタスクが無い目標の分) |
| [`swarm-board-work`](#swarm-board-work-起動された-agent-がタスクを進める) | runner がタスクで agent を起動した時 | タスクを進める agent | output の提出、質問、心拍 |
| [`swarm-board-schedule`](#swarm-board-schedule-本人の代理で日程を決める) | runner が `kind=schedule` のタスクで agent を起動した時 | タスクを進める agent | 予定の作成と、依頼への返信(どちらも手順の条件の中で) |
| [`swarm-board-chore`](#swarm-board-chore-雑務を最後まで済ませる) | runner が雑務(`chore:<種類>`)のタスクで agent を起動した時 | タスクを進める agent | 範囲の中の承認・共有の実行と、`sb submit --done` での完了 |

## いつ呼ばれるか: 人が頼む 5 つと、runner だけが渡す 3 つ

タスクの一生の中で各 skill が呼ばれる位置は、README の図([いつ呼ばれるか](../README.md#いつ呼ばれるか-タスクの一生の中の位置))にあります。要点は次のとおりです。

- 導入の時は `swarm-board-setup` だけを使う。
- 起票から Draft までは runner の triage が定義と優先度を自動で書き、頼み直したい時に `swarm-board-define`・`swarm-board-prioritize` を使う。
- Todo から In Review までは、runner が起動した agent が `swarm-board-work` を読んで進める。FB の後も同じ手順書で読み直す。
- 運用の相談は、いつでも `swarm-board-ops` が受ける。
- 毎週月曜は、runner が立てる `kind=crux-review` のタスクで `swarm-board-crux` が動く。手で頼む時も同じ手順を使う。
- 種類が決まったタスク(`kind=schedule` など)では、runner がその種類の skill の本文を最初のプロンプトに入れる。

## 置き場所: 正本は 1 か所で、ほかは symlink

正本は `.agents/skills/<名前>/SKILL.md` です。Codex はここを読み、Claude Code は `.claude/skills`(同じフォルダへの symlink)から読みます。

agent はタスクごとに別のリポジトリで動くので、`swarm-board-work` は `~/.claude/skills/` と `~/.agents/skills/` にも symlink で張ります(`swarm-board-setup` が手伝います)。張らなくても、runner が最初のプロンプトで手順書の場所(`SWARM_BOARD_AGENT_GUIDE`)を渡します。`swarm-board-define` と `swarm-board-prioritize` を他のフォルダの Claude Code でも使う時は、同じように張り、`SWARM_BOARD_ORGS_DIR` をシェルにも設定します。

frontmatter は `name` と 1 行の `description` だけです。`description` に `: ` や ` #` を入れると YAML として読めず、skill が読み込まれなくなります。`packages/runner/test/skills-frontmatter.test.ts` がこれを確かめます。

## swarm-board-setup: clone した後の導入を最後まで進める

clone したフォルダで「セットアップして」「インストールして」「起動できない」と頼むと使われます。試しのタスクを 1 件流すところまでを、段階ごとに結果を確かめながら進めます。

1. 前提(Node 22.18 以上・pnpm・herdr・Claude Code のログイン、`ANTHROPIC_API_KEY` が無いこと)を確かめる。
2. 依存を入れ、`sb init` で最初の Org を作る。
3. 環境変数と `sb` を PATH に通し、`swarm-board-work` を symlink で張る。
4. server と runner を起動し、`/api/orgs` が Org を返すことを確かめる。
5. 使う人だけ: Codex・Grok・Cursor・Copilot の hook、launchd・systemd での常駐、機能の追加。

シェルの設定ファイル、`~/.claude`・`~/.agents`・`~/Library/LaunchAgents` などに書く前は、書く内容を見せて了承を取ります。`ANTHROPIC_API_KEY` は設定させません(キーがあると runner は agent を起動しません)。

## swarm-board-ops: 日々の運用を本人と一緒に回す

導入が済んだ後の相談を受けます。DB が正本なので、状態は推測せず `sb` で読んでから答えます。

| やること | 主なコマンド |
|---|---|
| 仕事を足す | `sb tasks list` で重複を確かめてから `sb tasks create --title … --project …` |
| Inbox を片付ける | `sb inbox next --json` で判断待ち(定義・質問・納品前レビュー)を読み、待っているものから伝える |
| 状態を見る・動かす | `sb tasks list`、`sb tasks get EX-8 --history`、`sb tasks move` |
| 機能を足す | `orgs/<key>/tools.json` にキーを足し、runner を再起動 |
| 判断の規則を育てる | `sb judgment scores`、`sb judgment apply <proposal id>` |
| ログと再起動 | `launchctl kickstart -k gui/$(id -u)/com.swarm-board.runner` |

人の判断(定義の承認・FB・output の承認・外への送信の許可)は、本人の言葉が無い限り代わりに下しません。`tools.json` を書き換える前と、常駐プロセスを再起動する前は、何をするかを見せて了承を取ります。

## swarm-board-define: 定義の下書きを書く

「EX-12 の定義を書いて」「受け入れ基準を作って」と頼むと使われます。書くのは下書きで、承認(`sb tasks go`)は本人がします。

1. `sb judgment rules definition --json` で、この Org の定義の規則を読む(triage と同じ本文)。
2. `sb tasks get EX-12 --history --json`、Initiative、過去の判断(`sb rules search`)、添付の元資料を読む。
3. `sb tasks define EX-12 --outcome … --acceptance … --form … --reason …` で書く。

受け入れ基準の各行は `始められる条件: `・`agent が確かめる: `・`人が判断する: ` のどれかで始めます。書けるのは Triage と Backlog のタスクだけです。

## swarm-board-prioritize: 優先度を理由と一緒に付ける

「EX-12 の優先度を付けて」「何から手を付けるべきか」と頼むと使われます。

1. `sb judgment rules priority --json` で、この Org の優先度の規則を読む。
2. タスク・Initiative の重み・期日・他のタスクの優先度・過去の判断を読む。
3. `sb tasks priority EX-12 2 --reason "…"` で書く。理由には決め手(Initiative・期日・困る人)を書く。

本人が自分で付けた優先度は、本人に頼まれた時だけ変えます。

## swarm-board-work: 起動された agent がタスクを進める

runner がタスクで agent を起動すると、`SWARM_BOARD_TASK` などの環境変数と、手順書の場所が渡されます。agent はこの skill に沿って進めます。Claude Code・Codex・Grok・Cursor・Copilot のどれでも手順は同じです。

1. **タスクを読む**: `sb tasks get EX-8 --json` で定義・受け入れ基準・添付・経緯を読む。FB で起こし直された時は、プロンプトに引用された FB を最初に読む。
2. **過去の判断を引く**: 判断の場面では、聞く前に `sb rules search` で判断ルールと過去の判断を探す。
3. **lease を切らさない**: 10 分ずつの確保を、hook か `sb heartbeat` で更新する。
4. **決められないことだけ聞く**: Claude Code は `AskUserQuestion`、Codex・Grok・Cursor・Copilot は `sb ask`。答えが来るまで止まって待つ。
5. **外へ書く時は許可を得るか、承認の後に送る**: メールの送信、公開、main への push などは、hook が中身を人の Inbox に出して許可を待つ。Slack の投稿は下書きをレビューに出し、承認された本文だけを送る。GitHub のレビューのように見てから送るものは `sb submit --send` で出し、送る承認の後に送って `--sent` で完了にする(送らない承認の Org では本人が送る)。
6. **提出して止まる**: `sb submit EX-8 --body - …` で output を出す。commit やファイルは `--commit`・`--file` で申告し、swarm-board が確かめる。

**repo の本体を直す時**: runner が worktree を作らない project でも、他の作業と重なりそうな部分(skill・指示ファイル・正本の文書・コードなど)を直すタスクは、agent が自分で worktree を作る。repo を文脈に読んで資料を作るだけなら作らない。

タスクの承認・差し戻し・移動、台帳(`board.db`)への直接の書き込み、定義の編集はしません。

## swarm-board-crux: 目標に照らして今週のタスクを提案する

毎週月曜、runner が `cruxReview` を有効にした Org ごとに `kind=crux-review` のタスクを立て、agent がこの手順で進めます。Org の `context/crux.md` が正とするものだけを正とし、事実で crux(最も重要で手を付けられる難所)を 1 つに絞り、今週のタスクを Triage に 3 件まで提案します。`crux.md` が「大きなタスクを持つ目標」を挙げる Org では、`sb crux facts` で目標ごとの大きなタスク(ラベル `kr-task`)の有無を確かめ、無い目標には、成果・2 つの期日・制約の 3 分類を書いた起票案を別枠で出します。手で頼む時に Org の名指しが無ければ、どの Org を見るかを本人に聞きます。「全部」なら Org ごとに別のセッションでレビューし、最後に Org ごとの結論を並べて要約します。

## swarm-board-schedule: 本人の代理で日程を決める

取り込み(Slack・Gmail など)が日程調整の依頼と判断して `kind=schedule` を付けたタスクで、runner がこの本文を最初のプロンプトに入れます。本人の Slack の user ID・社内のメールドメイン・名前は、runner が `{{…}}` の場所に埋めます。社外の人がいる時や判断に迷う時は、予定を作らずに本人に聞きます。

## swarm-board-chore: 雑務を最後まで済ませる

triage は、よくある種類の繰り返しの雑務(共有の許可、申請の承認など)に `chore:<種類>` を付け、定義の承認を通さずに Todo へ送ります。メールから来た雑務と本人が Triage に戻した雑務は、本人が一度見てから進みます。夕方にまとめて見せることはしません。runner はこの本文を最初のプロンプトに入れます。agent は先に済んでいるかを確かめ、済んでいれば何もせずに閉じます。予算内の購買・申請・休暇の承認と、社内の人への権限の付与は、本人の承認なしに実行して閉じます。それ以外(予算を超える購買、社外の人への共有、削除、社外への送信)は準備まで進め、最後の一手だけを本人に聞きます。閉じる時は `sb submit --done` を使います。`--done` は雑務にしか使えず、送信が残る時と、本人が許可を断った時は断られて、本人のレビューに回ります。予算や、本人に回す権限の決まりは、Org の追記(`orgs/<key>/skills/swarm-board-chore/SKILL.md`)に書きます。
