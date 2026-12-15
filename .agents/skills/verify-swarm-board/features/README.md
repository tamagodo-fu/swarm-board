# swarm-board の動作確認の地図

swarm-board の、利用者から見える振る舞いを確かめるための正本。画面を動かす前にこの索引を読み、該当する機能のファイルを手順として使う。

## 前提(どの機能でも)

- `sbv launch` で立てた instance だけを操作する。本人の常駐(既定 4517)は操作しない。
- `sbv doctor <run>` の `ok` が 4 行そろってから始める。
- Org は `sbv sb <run> orgs create --key VFY --name Verify` で作る。タスクの番号は `VFY-1` から順に振られる。
- 番号は作った順で決まる。下の各ファイルの番号は、そのファイルの種だけを空の台帳に入れた時のもの。複数の機能を 1 つの run で続けて確かめる時は、`sbv sb <run> tasks list --all --brief` で番号を読み直す。

## 操作の決め事

- 画面は `node .agents/skills/verify-swarm-board/scripts/drive.ts <run> <journey> [タスク]` で操作する。ジャーニーが無い操作は、`drive.ts` に 1 つ足してから使う。
- 要素は `data-testid` と、ロールと日本語のラベルで掴む。座標・並び順・文言の一部一致に頼らない。
- 状態を作るのは `sb` の利用者向けのコマンドだけにする。SQL や store の関数で作らない。

## 証拠と、確かめられなかった時

- 操作の前後のスクリーンショット(`<run>/evidence/<journey>-before.png`・`-after.png`)。
- 台帳の変化(`sbv sb <run> tasks get <id> --history` の前後)。状態の名前と、増えた history の行。
- CLI で確かめた時は、コマンド・標準出力・終了コード。
- 前提が作れずに確かめられなかった入口は、試したコマンドと足りなかった前提を書く。別の入口で確かめたことを、その入口の確認として報告しない。

## 機能ファイルの形

各ファイルは H1 の題と、利用者から見た振る舞いの 1 段落で始まり、次の 4 つの H2 をこの順で持つ。

1. `Sub-features`: 短い ID と 1 行の説明。
2. `How to get to it (user POV)`: 利用者の入口をすべて。
3. `Driving it with drive.ts and sb`: `Preconditions:` で始め、操作・コマンド・見える結果を組にした箇条書き。
4. `Gotchas`: 確認を無駄にする、または無効にする罠。

## 機能

- [Inbox](./inbox.md): 本人を待つものを 1 件ずつ出し、定義・成果物・質問・許可に答える。
- [Board](./board.md): タスクをレーンで見て、足し、状態を動かし、peek で中身を見る。
- [Initiatives と Pulse](./initiatives.md): 目標を作り、更新を書き、週の様子を読む。
- [sb でのタスク操作](./cli-tasks.md): 人と agent が端末から起票・承認・状態の操作をする。
