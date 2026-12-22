# swarm-board

人の判断を Inbox に集めて、coding agent を並べて回す、手元で完結する board です。ここには入口だけを書きます。中身は skill と `docs/` にあります。

## どういう時に何を読むか

| 状況 | 読むもの |
|---|---|
| 導入する、起動できない | `.agents/skills/swarm-board-setup/` |
| 運用する(起票、Inbox の片付け、機能の追加、ログと再起動、止まった時の切り分け) | `.agents/skills/swarm-board-ops/` |
| タスクの定義(受け入れ基準)の下書きを頼まれた | `.agents/skills/swarm-board-define/` |
| タスクの優先度付けを頼まれた | `.agents/skills/swarm-board-prioritize/` |
| 目標に照らした週次の見直し(crux review)を頼まれた、`kind=crux-review` のタスクを進める | `.agents/skills/swarm-board-crux/` |
| swarm-board のタスクを進める agent として起動された(`SWARM_BOARD_TASK` がある) | `.agents/skills/swarm-board-work/` |
| `kind=schedule` のタスクを進める(本人の代理で日程調整) | `.agents/skills/swarm-board-schedule/` |
| 雑務(`chore:<種類>` のラベル)のタスクを進める | `.agents/skills/swarm-board-chore/` |
| 人の指摘から agent の skill とプロンプトを直す、`kind=improve-agents` のタスクを進める | `.agents/skills/swarm-board-improve/` |
| このリポジトリのコードを直す | `docs/development.md` |
| triage と Chief of Staff の判断の規則を読む・直す | `agents/judgment/README.md` |
| 取り込み(Gmail・GitHub・Slack など)を足す | `docs/intake-sources.md` |
| Slack の bot を用意する | `docs/slack-app-setup.md` |
| agent に本人がログインしたブラウザを使わせる | `docs/browser.md` |
| DB の表とつながりを知る | `docs/database.md` |
| 台帳を Org ごとに分ける、Org を別のマシンへ移す・消す | `docs/org-ledgers.md` |
| 全体の構成とタスクの流れを知る | `README.md` |

## どの作業でも守ること

- 状態は推測しない。DB を `sb` で読んでから答える。
- 外への書き込み(送信・投稿・公開・削除)は、人の許可を取ってから行う。
- 本人の常駐のプロセス(server・runner・Slack bot)と DB を、頼まれずに再起動したり書き換えたりしない。
