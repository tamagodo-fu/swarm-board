# 開発の決め事

swarm-board のコードを直す時の決め事です。全体の構成は `README.md` を見てください。

## 構成

pnpm の monorepo で、Node 22.18 以上が `.ts` をそのまま実行します。ビルドが要るのは web(`pnpm --filter @swarm-board/web build`)だけです。

| パッケージ | 直す時に読む場所 |
|---|---|
| `core` | DB の API の型は `packages/core/src/types.ts`。SQLite と Postgres で同じ振る舞いにする |
| `server` | HTTP API と、web への変化の配信 |
| `web` | React と Astryx。画面の文言は日本語 |
| `cli` | `sb` コマンド。人も agent も使う |
| `mcp` | `sb` と同じ操作を MCP のツールとして出す |
| `runner` | 常駐の実行役。起動・回収・Chief of Staff・triage・取り込み・学習のループ |
| `slack` | Slack の bot |
| `guard` | agent の hook。外への書き込みを止めて、人への質問に変える |
| `handoff` | 人の判断から判断ルールを作る |

DB の形を変える時は、`migrations/` に次の番号の `.sql` を足します。既にある migration は書き換えません。DB は開く時に migration を流すので、既存の DB を壊さない移し方にし、移行の試験を書きます。

## 試験

- 振る舞いを試験し、実装の内部や文言の言い回しに結び付けません。
- 新機能と不具合の修正は、試験を先に書きます。
- 試験は一時のフォルダと偽物(偽の `claude`・偽の herdr)で動かします。本物の DB・状態フォルダ・外部サービスには書き込みません。
- 直した後は `pnpm check` を通します(CI も同じコマンドを流します)。
- 全パッケージの試験は、1 つの vitest が共有のワーカーで流します(`vitest.config.ts`)。画面の試験(`web`)は、プロセスを多く起動する試験(`cli`・`guard`・`runner` など)が終わってから、自分のプロセスの中で済む試験と一緒に流します。長いファイルから始めるので、待ちになるのは 1 本で長いファイルです。遅くなったら、まず長いファイルを分けます。
- 全試験は、同じマシンで同時に 1 本だけ動きます(`test-turn.ts`)。ほかの checkout が流している間は、その旨を出して待ちます。パッケージを指定した試験は待ちません。

## してはいけないこと

- `ANTHROPIC_API_KEY` と Agent SDK を使わない。Claude Code はサブスクリプションのログインで動かします。
- コード・試験・文書に、会社名・人名・社内のパスや URL・利用者に固有の値を書かない。そうした値は `orgs/<org>/tools.json` などの設定から取ります。
- 判断の規則(`agents/judgment/`)の雛形は、利用者ごとの改善で書き換えない。Org ごとの規則は `orgs/<key>/judgment/` に書かれます。

## 規則と、それを強制するもの

agent に繰り返し直させた誤りは、この表に規則として載せ、できる限り検査で止めます。人に直されたら、誤りを直し、ここに規則を足します。表にあるのに強制が「判断」の規則で同じ誤りが出たら、同じ変更で検査に上げます。誤りが起こりえなくなった規則は消します。

| 規則 | 強制するもの |
|---|---|
| 会社名・人名・社内のパスや URL・利用者に固有の値を、追跡するファイルに書かない | `scripts/check-private.ts`(`pnpm check`・CI)。汎用の規則(ホームのパス・example 以外のメールと Slack)に加え、公開しない語の一覧を `.claude/private-words.txt`(追跡しない)と CI の secret `SWARM_BOARD_PRIVATE_WORDS` から読む |
| 試験は本物の台帳・状態フォルダ・HOME に触れない | `test-isolation.ts`(全パッケージの vitest の setupFiles)。HOME を使い捨てにし、台帳を渡し忘れた試験は `/swarm-board-tests-must-give-their-own-SWARM_BOARD_DB` の作成で落ちる。設定から外すと `scripts/check-test-isolation.ts` が落ちる |
| `ANTHROPIC_API_KEY` と Agent SDK を使わない | runner が `ANTHROPIC_API_KEY` のある環境で agent を起動しない(`packages/cli/src/launch.ts`)。Agent SDK の依存は判断 |
| 振る舞いを試験し、実装の内部や文言の言い回しに結び付けない | 判断(`test-audit` skill)。文言を固定した試験かどうかは、検査では見分けられない |
| 既にある migration を書き換えない | 判断 |
| 判断の規則の雛形(`agents/judgment/`)を、利用者ごとの改善で書き換えない | 判断 |

例外は、該当する行に `private-ok: <理由> (until YYYY-MM-DD, approved by <人>)` と書きます。期限を過ぎると検査が落ちます。

## commit

`feat(runner): ...` のように、種類とパッケージを付けます。種類は feat・fix・refactor・docs・test・chore です。

## リリース

リリースは、版を上げる commit に `v` 付きのタグを付けて push すると、GitHub Actions(`.github/workflows/release.yml`)が GitHub の release を作ります。

1. `CHANGELOG.md` の「未リリース」に、使う人が知る変更を書いておきます。
2. `node scripts/release.ts bump <版>` を実行します。全パッケージの version・MCP の版・README のバッジを上げ、「未リリース」を新しい版の節に変えます。DB の表の形・設定・skill の名前が変わる時は minor、不具合の直しだけの時は patch です。
3. 差分を確かめて commit し、main に入れます。
4. `git tag v<版>` を付けて `git push origin v<版>` します。release の説明は、CHANGELOG のその版の節が使われます。

