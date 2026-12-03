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
- 直した後は `pnpm typecheck` と `pnpm test` を通します。

## してはいけないこと

- `ANTHROPIC_API_KEY` と Agent SDK を使わない。Claude Code はサブスクリプションのログインで動かします。
- コード・試験・文書に、会社名・人名・社内のパスや URL・利用者に固有の値を書かない。そうした値は `orgs/<org>/tools.json` などの設定から取ります。
- 判断の規則(`agents/judgment/`)の雛形は、利用者ごとの改善で書き換えない。Org ごとの規則は `orgs/<key>/judgment/` に書かれます。

## commit

`feat(runner): ...` のように、種類とパッケージを付けます。種類は feat・fix・refactor・docs・test・chore です。

## リリース

リリースは、版を上げる commit に `v` 付きのタグを付けて push すると、GitHub Actions(`.github/workflows/release.yml`)が GitHub の release を作ります。

1. `CHANGELOG.md` の「未リリース」に、使う人が知る変更を書いておきます。
2. `node scripts/release.ts bump <版>` を実行します。全パッケージの version・MCP の版・README のバッジを上げ、「未リリース」を新しい版の節に変えます。DB の表の形・設定・skill の名前が変わる時は minor、不具合の直しだけの時は patch です。
3. 差分を確かめて commit し、main に入れます。
4. `git tag v<版>` を付けて `git push origin v<版>` します。release の説明は、CHANGELOG のその版の節が使われます。

