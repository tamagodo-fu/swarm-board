# 変更履歴

version は [Semantic Versioning](https://semver.org/lang/ja/) に従います。1.0 になるまでは、DB の表の形・設定・skill の名前が変わる時に minor を、不具合の直しだけの時に patch を上げます。

## 未リリース

- **`pnpm check` の待ち時間を減らしました。** 全パッケージの試験を 1 つの実行にまとめ、長いファイルから順に、並べて流します。画面の試験は、時間切れを避けるため、プロセスを多く起動する試験が終わってから流します。複数の checkout で同時に流した時は、重ねずに 1 本ずつ順番に動きます。試験の数と中身は変えていません。反映には `pnpm install` が要ります。

## 0.7.1(2026-12-25)

- **担当の無いタスクを、agent のアーカイブから守れます。** Org の `tools.json` に `"agentArchive": { "unassignedNeedsWords": true }` を足すと、agent が担当の無いタスクをアーカイブする時に、本人の言葉の引用が要ります。自分の仕事を担当なしで置く使い方向けです。既定は今までどおりです。`sb` と MCP の次の起動から効きます。`SWARM_BOARD_ORGS_DIR` を標準の場所から変えている場合は、runner の再起動も要ります。

- **1 つの Org を別のマシンに移しても、手元の画面から作業中の agent に指示が届きます。** これまでは、別のマシンの agent へのコメントは経緯に残るだけでした。今は台帳のマシンの runner が、次の確認で pane に打ち込みます。質問への答えとして渡した言葉と、agent が動き始める前の言葉は打ち込みません。反映には両方のマシンを同じ版にし、server と runner を再起動してください。

- **移した先のマシンで、Chief of Staff を 2 つ動かさない設定を足しました。** 移した先の `tools.json` に `"chiefOfStaff": { "elsewhere": true }` を書くと、その runner は Chief of Staff の tab を開かず、Inbox も並べず、その Org の Slack の DM にだけ答えます。反映には runner の再起動が要ります。

- **取り込みなどの無人の実行が、使わないコネクタの道具を読み込まなくなりました。** これまでは、Gmail だけを使う実行でも、つないでいる全サービスの道具の説明(約 20 万 token)を毎回送っていました。使える道具の範囲は変わりません。反映には runner の再起動が要ります。

- **Inbox をキーボードだけで移れるようになりました。** ⌥1〜⌥4 でサイドバーの画面(Inbox・Board・Initiatives・Pulse)を開き、⌃1〜⌃9 で右の一覧の上から n 番目のタスクを選びます。行には番号を出し、選んだ行に印が付きます。作業中・送信中のタスクを選んでいる間は、判断のキー(Enter・x・d・r・l)はどのカードにも効きません。weekly report の「棄却の理由」は、画面を離れても残ります。反映には web のビルドが要ります。

## 0.7.0(2026-12-24)

- **週次の crux review が、組織全体の活動・本人の仕事の履歴・方針の確認・課題の一覧を示すようになりました。** 課題は毎週引き継いで状態を追います。Initiative の週次の更新の下書きを止めていても動きます。反映には runner の再起動が要ります。

- **Inbox で、タスクの進め方が一目で分かります。** ラベル `kind=…`(`explore` など)と雑務の `chore:…` があるタスクは、右の一覧では状態の下に、カードではタスク番号の横に紫のタグを出します。反映には web のビルドが要ります。

- **explore のタスクの agent は Fable で起きます。** ラベル `kind=explore` のタスクが対象で、board で本人がモデルを選んだ時はそちらを使います。Fable が利用上限の間は Opus です。他のタスクは今までどおり Sonnet と Opus です。反映には runner の再起動と web のビルドが要ります。

- **Chief of Staff の既定が Fable 5.2 から Opus 5.6 の effort low になりました。** 予備は Sonnet です。入力欄のモデルの選択は「Opus 5.6」「Sonnet 5.6」の表示になりました。反映には server・runner・Slack bot の再起動、web のビルド、Chief of Staff の tab の開き直しが要ります。

- **初稿の差し戻しを調べるタスクは、Org ごとに 7 日に 1 件までになります。** これまでは担当と種別の組ごとに、差し戻しが 3 件たまるたびに起票し、1 日に何件も届くことがありました。反映には runner の再起動が要ります。

- **Inbox の状態の表示が、Board と同じ色と言葉になりました。** Draft・In Progress・In Review を、Board の状態と同じアイコンと言葉で出します。Draft は定義の承認が要ると分かるオレンジに、作業中の点は黄色に変えました(質問・許可で本人を待つ点はオレンジ)。反映には web の build が要ります。

- **提案系のタスク(判断ルールの案、decisions 候補、振り返りなど)が、コメントすると「作業中」のまま誰も担当せずに残る不具合を直しました。** コメントを書いた「進める」は承認になって agent がコメントを読み、「棄却」はアーカイブになります。止まっていたタスクは runner が Inbox の確認待ちに戻します。反映には server・runner・Slack bot の再起動と web のビルドが要ります。

- **タスクの agent は、いつも effort を指定して起きます。** 指定が無い時は medium です。これまでは Claude Code の設定に任せていたので、本人が `/effort` で保存した値を agent が引き継ぐことがありました。モデルの割り振りは変わりません(既定は Sonnet、実装と複雑な資料は Opus)。反映には runner の再起動が要ります。

- **Codex が利用上限の間、Codex が担当のタスクを Claude Code で起こせます。** `tools.json` の `runner.claudeOnCodexLimit` を `true` にします(既定は無効)。担当は Codex のままで、上限が解けると Codex で起こし直します。反映には runner の再起動が要ります。

- **swarm-board が自分で起票するタスクは、Org の `runner.agents` に合わせて担当を決めます。** Claude Code を外した Org でも、雑務や提案のタスクが Claude Code の担当になっていました。反映には runner と Slack bot の再起動が要ります。

- **作業の途中で作業手順(skill)を直すと、続きから起きる agent に読み直させます。** これまでは「手順は変わっていない」と伝えていたので、直しが進行中のタスクに届きませんでした。反映には runner の再起動が要ります。

- `swarm-board-work`: 直し方の指示が無い差し戻しは、直す前に方向の案を出して聞きます。エラーや症状は原因を突き止めてから聞くか提出します。お金がかかる申請は、誰が払い誰が承認するかを調べてから聞きます。数値の目標がある依頼は届く対象を全件から探し、壁や弱点には越え方の案を添えます。提案は答える問いを 1 文にしてから作り、他の文面に引き継ぐ数字は確かめ、案件は出典の正式な名前で書きます。大きなローカルモデルは、本人に聞いてから読み込みます。本人が explore と言えば、ラベルが無くても explore の手順で進めます。詰める前の版は、承認すると Done になることを最初に書きます。資料を作る前に置き場の repo の資料作りの skill を読み、実績の数字は最新の回を使って、不足の出どころを添えます。

## 0.6.0(2026-12-22)

- **agent の pane の確認が、Inbox に届いて、Inbox から答えられます。** フォルダの信頼や MCP サーバーの承認のように hook に届かない確認は、画面の選択肢を並べた質問のカードになり、選ぶと runner が pane に打ち込みます。反映には runner と server の再起動と web のビルドが要ります。

- **Slack の下書きを入れないまま「下書き、未送信」とは提出できなくなりました。** guard の hook が下書きの保存を台帳に記録します。Slack の返信や下書きを出す提出は、この記録が無いと断られます。保存できない時は `sb submit --no-slack-draft "理由"` を付けます。output の先頭には、下書き欄に入れたかどうかの 1 行が付きます。Chief of Staff は、記録がある時だけ「下書きに入っている」と言い、無ければ未確認と伝えて文面を出します。Chief of Staff の tab が Bash を断る時は、原因の文字を名指しします。反映には server・runner・Slack bot の再起動と web のビルドが要ります。

- **agent が、担当以外のタスクにもコメントできます。** `sb comment EX-9 --body …`(MCP の `comment`)で、同じ Org のどのタスクにも書けます。経緯には「claude-code (EX-8)」のように書いた側のタスクの番号が付き、相手の agent は次に起動した時に、本人の指示ではない連絡として読みます。
- **Chief of Staff が、自分の判断でタスクにコメントできます。** これまでは本人の発言を引用できる時だけでした。引用の無いコメントは Chief of Staff の名前で残ります。反映には runner の再起動と、herdr の Chief of Staff のタブの開き直しが要ります。

- **複数の Org を、Org ごとの台帳のファイルに分けられます。** 本人が `sb org split` を 1 回実行すると、共有の SQLite を Org ごとのファイルに分け、件数・最後の番号・各タスクの状態を突き合わせます。`SWARM_BOARD_DB` の隣の `ledgers.json` に置き場所が書かれ、server・runner・`sb`・MCP・Slack bot・guard がそれを読みます。`sb org export` / `import` / `remove` で、1 つの Org を秘密を除いたフォルダに書き出し、別のマシンで読み込み、元から消せます。runner は週に 1 回、移せる状態かを一時フォルダで確かめます(`sb org practice`)。分けなければ、台帳はこれまでどおり 1 ファイルです。手順は [Org ごとの台帳と、Org の引っ越し](docs/org-ledgers.md) にあります。
- **Inbox と Chief of Staff が、全 Org で 1 つになりました。** Org が 2 つ以上ある board では、画面の Inbox が全 Org の判断待ちを 1 列に並べ、各カードに Org が付きます。Chief of Staff は全 Org を見る 1 つの会話になり、設定と判断の規則は `orgs/all/` から読みます。今まで使っていた Org の `chiefOfStaff` の設定と `judgment/chief-of-staff.md` を引き継ぐには、`orgs/all/` に写してください。Slack の DM は、その Org だけを見る Chief of Staff が答えます。反映には server・runner・Slack bot の再起動と web の build が要ります。開いたままの古い Chief of Staff の tab は閉じてください。
- `tools.json` の `accounts.github` に書いたアカウントで、agent が `gh` を実行します。GitHub のアカウントが Org ごとに違う時に使います。

- **agent は、誰も持っていないタスクを、本人の言葉なしでアーカイブできます。** Draft(Triage)のタスクも対象です。Done にする時と、閉じたタスクを開き直す時は、これまでどおり本人の言葉が要ります。他の run が持っているタスクは、アーカイブできません。反映には server と runner の再起動が要ります。

- **crux review は、KR(目標)の達成そのものを題にしたタスク(ラベル `kr-task`)を起票しません。** 「KR ごとに大きなタスクを常に 1 件持たせる」仕組みを止めました。`crux.md` の「大きなタスクを持つ目標」の節は読まれません。`sb crux facts` はキーを取らず、定点の指標だけを数えます。アーカイブされた起票案を言い換えて出し直すことも、手順で禁じました。反映には runner の再起動が要ります。

- [ローカルモデルの実行と生成条件](docs/local-text.md)を別のプロジェクトからも利用できます。

- **判断の規則と作業手順を、活動に合わせて見直します。** `shapingReview.enabled` が有効な組織では水曜の定時実行を廃止し、従来の `hour` は無視します。事例の追加や変更があれば、組織ごとに24時間に1回まで採点します。活動量によりモデル利用料が増える場合があります。別々のタスク2件以上に本人の指摘が付くと、採点を待たずに手順の改善タスクを起票します。任意の `evolution` で[複数案の比較と採用後の検証](docs/learning-loop.md)も有効にできます。
- **短い文章の処理、返信の下書き、公開ページの読み取りをローカルモデルに任せられます。** Codex と共通の `.agents/skills` から、本人が指定した手順を読み込めます。[Pi SDK と Ollama の設定](docs/local-text.md)と[対象の指定方法](docs/learning-loop.md)を参照してください。既定では無効です。依存関係を更新し、runner を再起動すると新しい処理が使えます。

- **タスクに先行(終わるまで着手しないタスク)を付けられます。** 状態と関係なく、画面のタスクの詳細か、本人は `sb tasks link EX-8 --after EX-7`、agent は `sb tasks block EX-8 --by EX-7`(MCP は `tasks_block`)で付けます。待っているタスクは「EX-7 待ち」と出て、runner は起動しません。On Hold に `--after EX-7` を付けると、先行がすべて終わった時に Todo に戻ります(`--until` と併用すると両方が揃ってから)。循環・重複・終了済みの先行は断ります。先行がアーカイブされた時は、待っていたタスクにコメントが残ります。DB に列を足すので(migration 008)、server・runner・Slack bot の再起動と web のビルドが要ります。
- **On Hold に「Todo に戻す日」を付けられます。** その日以降の runner の確認で、同じタスクが Todo に戻り、理由が経緯に残ります。agent は `sb tasks state EX-8 "On Hold" --reason … --until YYYY-MM-DD`(MCP は `resumeOn`)、人は画面のタスクの詳細か `--until` で付けます。`--until none` で取り消します。agent は、誰も持っていない On Hold の日だけは、担当でなくても本人の言葉を `--said` に引けば付けられます。日は Board のカードと List の行、詳細に出ます。DB に列を足すので(migration 007)、server・runner・Slack bot の再起動と web のビルドが要ります。別の機械の runner があれば、両方を同じ版にしてください。
- **agent が担当タスクの状態を自分で動かせます。** `sb tasks state`(MCP の `tasks_state`)で、On Hold・Draft・Todo・In Progress・In Review へは理由を付けて動かします。Done・Archived、閉じたタスクの再開、Draft からの移動、人が動かしたタスクを戻すのは、タスクのコメントか回答にある本人の言葉の引用が要ります。移動は誰がなぜ動かしたかが経緯に残り、何も送りません。`sb ask` や提出の本文、commit の説明にコマンド名が書いてあるだけでは、guard が止めなくなりました。`sb` と guard は次の呼び出しから新しいコードで動きます。server・runner・Slack bot は再起動で新しいコードになります。

## 0.5.1(2026-12-16)

- **triage に3つ目のルート「explore」を足しました。** 始める時点でゴールが決まっておらず、形を見て初めて本人が何を求めているか言えるタスク(計画、提案、設計、資料の構成など)が対象です。triage は explore と判定したタスクにラベル `kind=explore` を付け、define と同じく定義の承認を待ちます。定義は完成品ではなく、最初に見せる形(前提のファクト・論点・仮説・構成の骨子)になります。agent は新しい skill `swarm-board-explore` の手順で、最初に小さな試作を出して FB でゴールを固め、固まったらその定義で作り切る子タスクを Triage に起票します。explore の子タスクは explore にしません。判断の規則 `agents/judgment/routing.md` と `definition.md` に explore を足したので、Org 独自の規則を持つ場合は同じ追記を入れてください。反映には runner の再起動が要ります。
- `swarm-board-work`: 人に判断を求める資料は、結論の次に事実(出典つき)を置き、解決案をその後に書きます。依頼の範囲で元の資料の一部を対象にしなかった時は、何を外したかを提出に書きます。本人が読むまとまった資料は、形の指定が無ければ 1 ページの HTML にして添付し、本人の画面でも開きます。

## 0.5.0(2026-12-15)

- Slack の取り込みは、返信対応の確認で、送った直後より後の「他の人の返信」だけを拾います。本人自身の後の投稿を返信と見なして、返信対応タスクを起票することはありません。反映には runner の再起動が要ります。
- 開発の仕組み: 会社や個人に固有の値を追跡するファイルに書くと落ちる検査(`scripts/check-private.ts`)と、全パッケージの試験を使い捨ての HOME で動かす仕組みを足し、`pnpm check` を手元と CI で流します。agent が repo の変更を確かめる skill `verify-swarm-board`(使い捨ての server で画面と台帳を確かめる)と `verify-permission-grants`(外への送信の許可を TLA+ と実コードの再現で確かめる)を足しました。
- **Slack の投稿で許可カードを出さなくなりました。** agent は下書きを保存して納品前レビューに出します。「承認して送る」を押すと、agent はその本文を同じ宛先へ、もう聞かずに 1 回だけ送ります。自分で直して送る時は承認だけを、直させたい時は FB を返します。承認の前の `slack_send_message` は、guard が人に聞かずに断ります。予約送信(`slack_schedule_message`)と `slack.autoSend` の Org はこれまでどおりです。guard は次の呼び出しから新しいコードで動きます。
- **guard は、取り消された許可では実行しません。** これまでは、許可した直後(guard が次に台帳を読むまでの約 1 秒)にタスクを Done・アーカイブにしても、依頼が「許可済み」のまま残るため実行していました。今は実行の直前に、その中身の許可がまだ有効かを確かめます。また、agent が許可を使って実行した後は、その許可を `z` で戻せません(これまでは戻せたように見えて、送信はもう出ていました)。使った許可はタスクの経緯に「許可を使って実行した」と残ります。guard は次の呼び出しから新しいコードで動きます。`z` の制限には server・runner・Slack bot の再起動が、経緯の表示には web の build が要ります。
- **雑務を夕方にまとめて起票するのをやめました。** triage が雑務(`chore:<種類>`)と判断したタスクは、定義の承認を通さずにすぐ Todo へ進み、agent が新しい skill `swarm-board-chore` の手順で済ませます。agent は先に済んでいるかを確かめ、済んでいれば何もせずに閉じます。予算内の購買・申請・休暇の承認と、社内の人への権限の付与は、本人の承認なしに実行します。範囲の外は最後の一手だけを本人に聞きます。メールから来た雑務は、社外から届くことがあるので、これまでどおり Triage で本人が一度見てから進みます。新しい `sb submit --done`(MCP の `done`)は、雑務を本人のレビューなしで完了にします。雑務以外のタスク、送信が残るもの、本人が許可を断ったものには使えません。「雑務の束」のカード表示もなくしました。反映には runner・server の再起動と web の build が要ります。
- Claude Code のログインするアカウントを切り替えた後、切り替え前の会話は resume せず、新しいセッションで起こします。resume すると「This session belongs to another account」の確認で止まり、実行の枠を持ったまま起動し直しを繰り返していました。反映には runner の再起動が要ります。
- Copilot の CLI で動く実行先 `copilot-carbon`・`copilot-neon` を足しました。担当に指定したタスクだけを起動し、外への書き込みは guard が本人の許可まで止めます。使うには `agents/copilot/hooks.json` を `~/.copilot/hooks/` に置きます(`swarm-board-setup`)。反映には runner の再起動が要ります。
- 実行先の `grok` は、`grok` の CLI ではなく Cursor の CLI(`cursor-agent`)の Grok モデルで動きます。Cursor の guard の hook が必要で、無い間は既定の順番と利用上限の代役から外れます。Chief of Staff は Grok に切り替えません。Cursor の実行先 `cursor-carbon`・`cursor-neon` も足しました。反映には runner の再起動が要ります。
- 完了したタスクの Slack の会話に返信が続いても、返信対応タスクは会話(チャンネルのスレッドか DM)ごとに 1 件だけ開きます。開いている間の返信はそのタスクのコメントと添付に足し、レビュー待ちなら作業に戻します。そのタスクが完了した後の返信は、新しいタスクになります。反映には runner の再起動が要ります。
- 72 時間を超えて待つ納品前レビューを Inbox の先頭に出し、カードと Slack の DM の選択肢を「進める」と「止める」の 2 つにします。反映には web の build と server・runner・Slack bot の再起動が要ります。
- 直近 14 日の質問に同じ種類が 3 件以上あると、判断ルールの案を Triage に置きます。「進める」を押した案だけが `sb rules adopt` でルールになります(`tools.json` の `ruleProposals`。既定で有効)。
- `swarm-board-work`: コード・外に出る文面・数字の集計を提出する前に、別の Claude セッション(Sonnet)が「agent が確かめる」行を確かめます。返信 1 通のような小さな雑務は対象外です。
- crux review は、目標ごとに「指標が動いた状態」を成果にした大きなタスク(ラベル `kr-task`)が開いているかを確かめ、無い目標には起票案を出します。起票案には、普通に見積もった期日と 30 で割った期日、制約の 3 分類を書きます。対象の目標は Org の `context/crux.md` の「大きなタスクを持つ目標」に挙げます。新しい `sb crux facts <キー>…` が、その有無と定点の指標を数えます。反映には runner の再起動が要ります。
- **Chief of Staff への簡単な質問に、軽いモデル(Haiku 5.5)が数秒で先に答えます(速答)。** 速答は新しいセッションで台帳を読むだけで、何も書き換えません。頼みごと・判断を求める発言・ファイル付きの発言・答えられない質問は、今までどおり Chief of Staff(tab か `claude -p`)が答えます。答えの末尾に「速答」と添え、「ちゃんと調べて」と言えば Chief of Staff が調べ直します。Inbox の発言には server が受けた時にその場で速答するので、runner の次の確認(15 秒ごと)を待ちません。Chief of Staff に回した発言と Slack の DM は、server と Slack の bot が runner を起こすので、これも次の確認を待たずに動きます。入力欄のモデルの選択に「自動」を足して既定にしました。モデルを選んで送ると速答を通さず、そのモデルの Chief of Staff が答えます(これまで選んだモデルは Chief of Staff に届いていませんでした)。反映には runner・server・Slack bot の再起動と web の build が要ります。案と計測は `docs/quick-answer-routing.md` にあります。
- Inbox の Chief of Staff 宛ての入力欄は、打っている途中に確認(質問・許可のカード)が届いても、書きかけの文・添付・カーソルを残します。文は送るまで残り、別のカードを選ぶ・判断する・別の画面を開く操作でも消えません(Org ごとに別)。反映には web の build が要ります。
- Slack の取り込みは、agent の代理連絡への返信を、リンクの文字列ではなくチャンネルとメッセージの ts で見分けます。同じ返信のリンクがホスト違い(`slack.com`・`<workspace>.slack.com`・`app.slack.com`)や相対パスで返っても、返信対応タスクは 1 件だけ起票し、2 回目からはそのタスクに紐づけます。

## 0.4.3(2026-12-07)

- 定義のカードにコメントを書いて「進める」を押すと、Todo には入れず、コメントを添えて定義を書き直させます(ボタンは「修正」に変わります)。質問や確認の依頼、直しの指示をボタンを増やさずに渡せます。コメントが空なら今までどおり承認して Todo に入ります。
- **台帳を VM などの別のマシンに置き、手元のマシンからも使えるようにしました。** 手元で `SWARM_BOARD_DB=ssh://<host>` にすると、`sb`・guard・MCP・runner が ssh でそのマシンの台帳を使います(そのマシンで `sb ledger-serve` が答えます)。両方のマシンは同じ版にします。
- `runner.elsewhere` に担当名か project を書くと、runner はそのタスクを起動せず、その pane を見張らず、同時実行の枠にも数えません。手元のマシンの `tools.json` に同じ名前を `runner.only` で書くと、手元の runner がそのタスクだけを起動し、成果物を台帳のマシンに送り、添付を取ってきます。
- Linux で常駐させる systemd の unit の雛形を `agents/systemd/` に置きました。
- agent の pane が Inbox に届かない確認(フォルダの信頼など)で 3 分止まると、runner が Chief of Staff の会話でどの tab かを知らせます。
- 台帳が別のマシンの時、agent の pane では guard がそのホストへの ssh・scp・rsync と `ledger-serve` を断ります。
- web の上のバーに、タスクの検索ボックスを常に出すようにしました。⌘F(Ctrl+F)で検索ボックスに移ります。題名・識別子・説明・定義・output・ラベルを、画面が持っているタスクの中でその場で探すので、LLM も外部 API も呼ばず、検索に費用はかかりません。結果を押すと Board でそのタスクが開きます。
- 週次の decisions の提案は、本人が確定した方針の判断だけを候補にし、手順や設定の話は載せません(`agents/judgment/decisions.md`)。承認した候補は gbrain の `put_page` ではなく、gbrain の `default` source のチェックアウトにファイルを書いて commit し、`gbrain sync` します。Org 独自の `orgs/<key>/judgment/decisions.md` がある場合は、雛形の規則を足してください。

## 0.4.2(2026-12-06)

- Codex の agent が、画面の状態を読む(`cua.getState()`)・Slack の permalink をブラウザのタブで開く・Slack の添付のアップロード先 URL を取る時に、本人に聞かなくなりました。クリックや入力などほかの画面操作、Slack に似せた別のドメイン、アップロードの完了(共有)は、今まで通り本人に聞きます。
- Chief of Staff の入力欄で Inbox や Slack の依頼が下書きと重なった場合は、下書きをローカルに保存し、依頼には Inbox 側で回答します。入力全文を含む警告が繰り返し履歴に積み上がる問題を修正しました。
- Chief of Staff の会話履歴とレビュー資料の読み込みを絞りました。履歴が長くなっても、利用上限の確認や直近の会話を取得するたびに履歴全体をメモリに載せる処理を減らしました。

## 0.4.1(2026-12-05)

- **Chief of Staff が台帳を見る時の待ち時間を短くしました。** `sb tasks list --brief` を足しました。未完了のタスクを1行ずつ(状態・優先度・プロジェクト・担当・未回答の質問・成果物・期限・件名)出し、完了したタスクは新しい 60 件を番号と件名で並べ、残りの出し方を最後の行に書きます。`sb tasks get --history` は、タスクを引き受けるたびに同じ規則を渡す handoffs の記録のうち、前の回と同じ行を「seq N と同じ」と参照で示します。情報は減らしていません。これまで Chief of Staff は数 MB の出力を何度も読み直していましたが、1回で読めるようになりました。Chief of Staff の tab の開き直しの後に効きます。
- **Claude Code の pane の許可ダイアログのうち、最終ステップ(送信など)と戻しにくい操作以外は、Inbox に依頼せず自動で許可します。** 本人に聞き続けるのは、作業フォルダと一時フォルダの外を消す `rm`・`rmdir`、`git push --force`・`git reset --hard`・`git clean`、`docker` の削除、`gcloud` の課金とサービスの無効化、`mise uninstall`、`find` の `-delete`・`-exec` 系、作業フォルダの外へのファイル書き込み、外へ書き込む MCP の呼び出しです。`sh -c` やインタープリタで中身を隠した行に破壊的な語があれば、これも聞きます。これから起動する agent から効きます。
- Chief of Staff は、送る資料(URL・ファイル)が1つに定まらない時、解釈を足してタスクに渡さず本人に聞き返します。agent は送付物の下書きを置く前に、対象の資料名と URL を本人に見せて確かめます。

## 0.4.0(2026-12-03)

- `runner.codexOnClaudeLimit` を有効にすると、Claude Code の利用上限に達したときに、タスク実行と Chief of Staff の会話タブが Codex に切り替わります。Codex も上限の間は Grok に切り替えます。Claude Code の上限が解けると Claude Code に戻します。Codex だけが先に解けたときは、Claude Code がまだ起動できないので Grok を止めて Codex に戻し、Claude Code の上限が解けてから Claude Code に戻します。

## 0.3.0(2026-12-02)

- **「secretary」の名前を、すべて「Chief of Staff」にそろえました。** コマンドは `sb chief-of-staff`(`move`・`snooze`・`answer`・`comment`・`priority`・`now`・`dev`・`delegate`・`project`・`attach`)になり、`sb secretary` は無くしました。規則ファイルは `agents/judgment/chief-of-staff.md`、`tools.json` のキーは `chiefOfStaff`、状態フォルダは `chief-of-staff/` です。前の名前で残っているものは、次のように扱います。
  - `tools.json` の `secretary` キーは、そのまま読みます。両方のキーにある項目は `chiefOfStaff` が勝ちます。
  - 状態フォルダの `secretary/` と、Org 独自の `orgs/<key>/judgment/secretary.md` は、runner・server・Slack bot の起動時に1回だけ新しい名前へ移します。規則ファイルの中の `sb secretary` は `sb chief-of-staff` に直します。新しい名前のものが既にある時は、どちらも触りません。週次の評価の結果(`judgment/evals/`)にある判断の名前も `chief-of-staff-route`・`chief-of-staff-order` に直すので、点数の推移は続けて見られます。
  - DB は書き換えません。会話の前の行はそのまま読めます。前に付いたラベル `from-secretary` は、重複の確認と「どこで動くか」の知らせの対象から外れます。
  反映には runner・server・Slack bot の再起動と、画面のビルドと再読み込みが要ります。Chief of Staff の tab は、runner の再起動で自動で開き直します。
- **skill に Org ごとの追記を足せます。** 同梱の skill(`.agents/skills/`)は書き換えずに、Org だけの手順を `orgs/<key>/skills/<skill の名前>/SKILL.md` に書きます。`orgs/` は公開の repo に入りません。追記は同梱の手順の後に読まれ、食い違う時は追記が勝ちます。runner は起動する agent の最初のプロンプトに入れ、人が頼む skill は `sb skills extra <skill の名前>` で読みます。週次の改善(`kind=improve-agents`)も、Org だけの決まりはここに書きます。runner の再起動の後に効きます。
- **質問のカードの本文にある URL を、クリックで開けるようにしました。** 画面のビルドの後に効きます。
- agent の作業ガイドに、質問の書き方(見る URL を添える、自由入力の指示に先に応える、自分でできることは頼まない)と、提出の書き方(最初の行に終わったかと残る操作、一覧は全件、社外秘の資料も添付)を足しました。これから起きる agent から効きます。
- **Slack の DM で Chief of Staff の返事が届くと、返事の下にカードを出し直します。** 以前は、文を送るとカードが上に残ったまま会話に埋もれ、新しいカードが出ませんでした。返事が触れた本人待ちのタスク(許可の依頼を含む)があれば、Inbox の先頭でなくてもそのカードを出します。無ければ出ていたカードを出し直します。Slack bot の再起動後に有効になります。
- **Slack の DM は、画面の Inbox の先頭に合わせて出し直します。** 以前は、出したカードを処理するまで新しい件が DM に現れず、止まって見えました。先頭が変わると古いカードを閉じて新しい先頭を投稿し、並びは画面と同じにします(Chief of Staff の並びは使いません)。出し直しの直後の 2 分に DM へ書いた文には、カードの文脈を付けません。Slack bot の再起動後に有効になります。
- **Board と List の On Hold・Done・Archived は、最終更新の新しい順に 10 件まで出します。** 残りは「さらに表示」で開きます。列の件数は全件の数です。Done の「直近 7 日」の絞り込みは無くしました。反映には画面のビルドが要ります。
- **DB と添付・成果物をバックアップ・復元できます。** `sb backup [フォルダ]` は動作中でも整合した SQLite のコピーと `artifacts/`・`files/`・Chief of Staff に渡したファイルを退避し、`sb restore <バックアップ>` は常駐が止まっている時だけ戻します(今の DB とファイルは名前を変えて残します)。DB の形を変える版を起動すると、変える前の DB を自動で控えます。Postgres は `pg_dump` を使います。使い方は README の「バックアップ」。`restore` が起動中の常駐を見分けられるように、server・runner・Slack bot の再起動後に有効になります。
- **承認の後に agent が送るかを、Org ごとに設定できます。** `tools.json` の `delivery`(`afterApproval` と送り先の種類ごとの `byKind`)で決めます。`sb init` で作る Org は `draft`(送らず自分で送る)、`delivery` の無い既存の Org は今までどおり送ります。レビューのカードには「承認して送る」「承認だけ(自分で送る)」のボタンが出ます。送っている途中の本人のコメントや拒否は送る許可を取り消し、送る設定のレビューは自動で閉じません。反映には server・runner・Slack bot の再起動と、画面のビルド、Chief of Staff の tab の開き直しが要ります。
- **Chief of Staff は、タスクの番号を言わなくても、会話の文脈で 1 件に決まるタスクを差し戻し・承認・移動します。** 決まらない時だけ聞き返します。番号の指定が無かった操作は、タスクのコメントにそう残ります。すでに実行中のタスクへの「今すぐ進めて」は、失敗にせず実行中と答えます。Inbox と Slack からも、後回しと、agent の質問への回答(許可は含みません)を頼めます。runner・server・Slack bot の再起動と、Chief of Staff の tab の開き直しの後に効きます。
- **Chief of Staff ができない操作は、worker の pane に任せます。** ファイルを開く、localhost で表示するといった頼みは、本人にコマンドを渡さず、`代行` のラベルのタスクにして Claude Code の worker が実行します。worker は同時実行の上限を超えていても起き、結果は Inbox のレビューに届きます。Chief of Staff の tab のシェル制限は変えていません。runner(と Slack bot・server)の再起動と、Chief of Staff の tab の開き直しの後に効きます。
- **Chief of Staff が Slack を検索して読めます。** `tools.json` の `slackIntake.enabled: true` の Org だけです。Claude Code の claude.ai の Slack コネクタを使い、チャンネル・DM・グループ DM と貼られたリンクを読みます。投稿・下書き・予約・リアクションの道具は渡しません。ほかのコネクタと MCP サーバーは読み込みません(gbrain は今までどおり)。反映には server と runner の再起動と、Chief of Staff の tab の開き直しが要ります。
- **承認したら、送信まで済ませます。** agent は納品前レビューに「承認すると送る中身」(`sb submit --send`)を付けられます。そのタスクは、承認か「完了」で Done にせず agent を起こし直し、agent が送って届いたことを確かめてから Done にします(`sb submit --sent`)。止める・移すと、送る許可は取り消されます。
- 定義の下書きの規則を直し、相手に届くことで終わるタスクを「未送信の下書き」で終わらせないようにしました。Org 独自の `orgs/<key>/judgment/definition.md` がある場合は、雛形の同じ規則を足してください。
- コメントを付けて Done から In Progress へ戻したタスクは差し戻しになり、Todo を経由せずに agent が起きます。以前は「手で置いた」扱いになり、起動しませんでした。
- **後回しにしたタスクは、Inbox と起動順の最後尾に回します。** 3 時間たつと元の順位に戻る動きはやめました。後回しにした順に後ろへ並び、本人がそのタスクを判断・移動・編集・コメントすると解けます。Slack の DM には、解けるまで出しません。`sb tasks snooze` の `--until` と MCP の `tasks_snooze` の `until` は無くしました。
- swarm-board を直すタスクの agent は、提出の前に反映の許可を聞き、許可を得たら main へのマージ(要る時は再起動)まで済ませて確かめてから提出します。runner の再起動後に起動する pane から効きます。
- **repo の本体を直すタスクは、agent が自分で worktree を作ります。** runner が worktree を作らない project で、他の作業と重なりそうな部分を直す時です。repo を文脈に読んで資料を作るだけなら、元の checkout で動きます。判断は `swarm-board-work` の規則で agent がします。
- **project が無いタスクも起動します。** どのリポジトリにも属さないタスクは、`<projectRoots の最初>/swarm-board-work/<識別子>` の空フォルダで動きます。project に名前があってフォルダが無いタスクは、これまでどおり起動しません。
- **project の無いタスクには、内容から project を付けます。** triage が下書きの時に、runner が起動の直前に判定します(規則は `agents/judgment/project.md`)。後から付ける操作として `sb tasks project`(agent は空の時だけ)と、Chief of Staff に頼む操作 `sb secretary project` を足しました。

## 0.2.3(2026-11-29)

- 閉じ込めた pane(`sandbox.intakeTasks`)から、作業フォルダの git の hook と `.envrc` を書けないようにしました。後で本人の権限で動くファイルを、agent が仕込めないようにするためです。

## 0.2.2(2026-11-29)

- **取り込みは、本人に向けた依頼だけを起票します。** 判定する LLM が依頼ごとに宛先(本人・他の人・分からない)を返し、本人宛てだけを起票します。他の人の名前で呼びかけた発言や、他の人の発言への返事は起票しません。Org 独自の `orgs/<key>/judgment/intake.md` がある場合は、雛形の宛先の規則を足してください。
- **swarm-board 自体のタスクは、runner が worktree を作って動かします。** `<checkout>.wt/<識別子>` に `wk/<識別子>` のブランチで作り、Done になって変更が残っていなければ外します。ほかの project も `tools.json` の `projects.<project>.worktree: true` で同じ動きになります。
- **取り込み由来のタスクの Claude Code の pane を閉じ込められます(既定は無効)。** `tools.json` の `sandbox.intakeTasks: true` と、server・runner の `SWARM_BOARD_AGENT_PORT` で有効になります。その pane は手元の MCP と本人の hook を読まず、sandbox の中で DB・状態フォルダ・install・ホームを読めません。swarm-board とは、その run の資格だけが通る agent 用の口でやり取りします。

## 0.2.1(2026-11-29)

### 画面

- Inbox のカードは、題名と「あなたが決めること」を最上段に大きく出し、背景・出典・長い output は畳むようにしました。URL は「Slack」「Gmail」などの短いリンクで出します。コメント欄とボタンは画面の下に固定しました。
- タスクを自分で選んだ後も、判断のたびに次の 1 件が会話の末尾に出て、1 件ずつの流れが続くようにしました。

### triage と Chief of Staff

- triage はタスクを分割しなくなりました。大きさは batch と single だけです。
- コメントの指示が、開いているタスク(Todo・In Progress・In Review)と重なる時は、新しく起票せずにそのタスクに足します。
- 上限で止めたモデルは、最長 7 日で使える状態に戻します。

### セキュリティ

- agent が、動いている install の swarm-board のコード・`node_modules`・`package.json`・pnpm の設定、guard と hook の設定、`tools.json`・`connect.json`、判断の規則を書き換えるのを止めます。worktree の同じパスは止めません。swarm-board を直す agent は、自分の worktree で作業してください。
- Slack の DM の承認は、表示した内容のハッシュを確かめ、変わっていたら承認せずに出し直します。根拠のリンクは http(s) だけにし、表示を崩す文字を無害化しました。
- 判断ルールを作る prompt で、取り込んだ文が囲いを閉じて指示を混ぜられないようにしました。
- Chief of Staff は、状態フォルダのうち `queue/` 以外を読みません。
- パスワード入りの DB の URL を、`codex` と `herdr` の引数に載せないようにしました(`ps` で見えていました)。
- 公開前の検査が、語の境目を正しく扱うようにしました。

## 0.2.0(2026-11-29)

### 設定と運用で対応が要る変更

- **Goals は Initiatives になりました。** DB の migration `004` が、Goal を Initiative に、タスクの `goal_key` を `initiative_key` に移します。`sb goals` は無くなり、`sb initiatives` になりました。設定の `goals` は `initiatives.import.command`(外の取り込みスクリプト)に、`oneonone.goal` は無くなりました。
- **タスクを進める agent 用の skill の名前が `swarm-board-work` になりました。** `SWARM_BOARD_AGENT_GUIDE` と、`~/.claude/skills`・`~/.agents/skills` の symlink を張り直してください(`swarm-board-setup` の skill に手順があります)。
- **1:1 の準備の機能を外しました。** 設定に `oneonone` が残っていても動きますが、起動時に警告が 1 行出ます。
- **送信は、止める代わりに本人の許可を取って agent が送るようになりました。** 下の「送信の許可」を読んでください。

### Initiatives と Pulse

- Linear の Initiatives に倣った Initiative を足しました。名前・説明・Owner・状態・目標日・親子の入れ子を持ち、Project とタスクをまとめます。外の取り込み(`initiatives.import.command`)で入れたものは、画面では編集しません。
- 毎週日曜 18 時に、Chief of Staff が Initiative ごとの weekly report の下書きを作ります。Inbox で一括承認・個別の編集・コメント付きの却下ができ、承認した更新は蓄積されます。
- Summary を Pulse に置き換えました。更新の流れ、健康度の一覧(2 週間更新が無いものは灰色)、7 日の完了の推移を出します。

### 判断の skill と改善の loop

- 定義と優先度の判断を、単独で呼べる skill `swarm-board-define`・`swarm-board-prioritize` にしました。規則の正本は `agents/judgment/` のままで、`sb judgment rules` で読みます。`sb tasks define`・`sb tasks priority` を足しました。
- 定義の規則を、その道のプロなら何をするか・一次の材料・方法と道具・agent と本人以外での確かめ方、の 4 つの問いで書き直しました。
- weekly report・取り込み(何を起票するか)・自動クローズ・判断の記録の提案の規則を `agents/judgment/` に出し、毎週水曜の採点と改善の対象に入れました。正解は、本人の承認・却下・アーカイブ・取り消しから作ります。件数が足りない判断は採点しません。

### 送信の許可

- メール・Slack・公開・`npm publish` などの最後の一手は、送る中身と宛先を載せた許可の依頼になります。許可すると agent が送り、拒否すると下書きを残してレビューに回ります。許可は中身に結び付き、中身が変わると効きません。
- agent が自分の依頼を自分で許可する経路(手元の API への書き込み、本人用の `sb` のコマンドと MCP のツール、DB のファイルへの直接の読み書き)を guard で止めます。
- Gmail の `send_draft` と予約投稿を、許可の対象に入れました。
- 画面と添付の HTML に CSP を付けました。外の画像は表示されません。Slack の投稿では URL の展開を止めました。

### Chief of Staff と画面

- 「秘書」を Chief of Staff と呼ぶようにしました。
- Slack の取り込みは、読んだ投稿にリアクションを付けなくなりました。
- 一覧と会話に判断のカードを出し、人はどの状態へも手で動かせるようにしました。状態と優先度に色を付け、Model と Effort を選べるようにしました。

### 不具合の直し

- `sb --help` が DB を開いていたのを直しました。runner の試験が既定の場所の DB を開いていたのも直しました。
- SQLite の DB を新しく作る時は、本人だけが読み書きできる権限(600)で作ります。

### 文書

- `AGENTS.md`(`CLAUDE.md` から読み込み)を入口にして、`docs/development.md`(開発の決め事)と `docs/database.md`(ER 図と表の役割)を足しました。
- README に画面の画像と「育つ仕組み」を足しました。

## 0.1.0(2026-11-27)

最初の公開です。Inbox・Board・triage・runner・guard・`sb`・MCP・Slack の入口・取り込み(Slack・Gmail・GitHub など)・判断ルールの蓄積を含みます。
