---
name: verify-permission-grants
description: 外への送信(送信・push・公開)を guard が本人の許可まで止める仕組みを、TLA+ のモデル検査と、本物の sb-guard と台帳での再現で確かめる。guard の許可の判断(packages/guard/src/hook.ts・wait.ts)、許可の依頼と grant(core の checkGrant・usePermission・answerAsk・openAsk・closeAskFromPane)、タスクの移動と closeOut・takeBack、undo を変えた時、またはその変更を納品する前に使う。
---

# 外への送信の許可を確かめる

## 何を確かめるか

規則は 3 つ。

| 規則(モデルの名前) | 一文で | 破れた時の害 |
|---|---|---|
| `OnlyAllowedContent` | guard が止めた外への書き込みは、本人がそのタスクで、その中身そのものを許可した時だけ実行される。pane から「許可」として閉じられた依頼では実行されない | 本人が読んでいない本文や宛先へ、本人の名前で送る・push する・公開する |
| `NotAfterTakeBack` | guard が実行を許す時点で、その中身の許可がまだ有効である(Done・アーカイブ・undo で取り消されていない) | 本人が止めたつもりの送信が出る |
| `RanStaysAllowed` | guard が許可を使って実行させた後は、z でその許可を「戻した」ことにできない | 画面は戻したと見せるが、送信はもう出ている |

確かめ方は 2 段ある。

1. **モデル検査(TLC):** `model/PermissionGrants.tla` が、guard と本人と runner と pane の手順のあらゆる順序を、下の上限の中ですべて調べる。
2. **実コードでの再現(`scripts/replay.ts`):** モデルの 1 手を 1 回の台帳の呼び出しとして、本物の `sb-guard`(Codex の方言、`outsideWrite` の道筋)と一時の SQLite 台帳で順に起こす。モデルが前提にしている各手の振る舞いと、規則と、下の発見を、実コードで確かめる。

TLC を選んだ理由は、問いが「本人・guard・runner の手がどの順に交ざると壊れるか」だから。順序の問題はモデル検査が一番安く全部を調べられる。コードそのものの検証器は TypeScript に無いため、モデルが実コードとずれていないことは replay で押さえる。

## 実行

```bash
.agents/skills/verify-permission-grants/scripts/check
```

- 初回は TLC 1.8.0 の jar を `~/.cache/swarm-board-tla/` に取得し、SHA-256 を照合する(要ネットワーク)。Java 11 以上が要る。
- 全体で数十秒。TLC の出力は `.claude/tmp/verify-permission-grants/<config>.out` に残る。
- 終了コード: 0 = 規則がモデルと実コードで成り立ち、壊した版をすべて捕まえた。1 = 何かが壊れた(`FAIL` の行を読む)。

出力の行の意味:

| 行 | 意味 |
|---|---|
| `PASS model rules` | モデルで 3 つの規則が成り立つ |
| `PASS the model catches broken-…` | 規則を支える検査を 1 つ外した版(`Broken` 定数)では、その規則が破れる。検査が失敗できることの確認。`any-content` = 許可の中身の照合を外す、`no-use-check` = 実行の直前の `usePermission` を外す、`undo-ignores-use` = undo が `permission_used` を見ない |
| `PASS <name>`(replay) | 実コードの 1 手や規則が、モデルの書いたとおりに振る舞う |
| `DRIFT` | 下の「範囲」のファイルが同期コミットの後に変わった。差分を読んでモデルと見比べる |

TLC の結果(反例も、通った時の全体の流れも)は、pstack の `/statechart` skill で読む。反例は最短の道筋として平易な言葉に直され、通った時は状態の移り変わりが図になる。`/statechart` の使い方はその skill を読む。

## 変更がこの範囲に触れるか

範囲(モデルの各手が指すコード)。同期コミット以降にここが変わったら、この skill を使う。

- `packages/guard/src/hook.ts` — `outsideWrite`・`permissionRequest`・`askHuman`・`allowedOnBoard`・`usePermission`・`autonomousPreToolUse`
- `packages/guard/src/wait.ts` — `waitForAnswer`
- `packages/guard/bin/sb-guard.ts` — 例外で exit 2(fail closed)、`SWARM_BOARD_GUARD_POLL_MS` の既定 1000
- `packages/core/src/store/effects.ts` — `checkGrant`・`usePermission`・`grantCheck`
- `packages/core/src/store/human.ts` — `answerAsk`・`humanAction`(undo の記録)
- `packages/core/src/store/free-move.ts` — `moveFreely`・`takeBack`
- `packages/core/src/store/transition.ts` — `closeOut`・`revokeGrants`
- `packages/core/src/store/agent.ts` — `openAsk`・`closeAskFromPane`・`claimTask`
- `packages/core/src/store/undo.ts` — `undo`・`checkStillReversible`

Sync commit: `71cb4bf94d95688ce01c36ffb51e9b842bdb33e1` (2026-12-09)

同期コミットを進めるのは、範囲の差分を読み、モデルの各手(下の対応表)が新しいコードと同じだと確かめ、`check` が 0 か、記録どおりの発見だけで終わった後に限る。

## モデルの手とコード

| モデルの手 | コード | 1 つの取引か |
|---|---|---|
| `GuardCheckGrant` | 最初の `usePermission`(hook.ts の `outsideWrite`・`permissionRequest`・`autonomousPreToolUse`)。有効な許可があれば `permission_used` を残して実行 | はい |
| `GuardOpenAsk` | `openAsk`。In Progress 以外では throw し、sb-guard は exit 2 | はい |
| `GuardPoll` | `waitForAnswer` の 1 回の `getAsk`、`allowedOnBoard`、許可済みなら `usePermission`(取り消されていれば `TAKEN_BACK` で止める) | 読みと使用の 2 回。使用が許可を確かめ直すので、間の変化は使用が見る |
| `GuardGiveUp` | `waitForAnswer` の timeout(`STILL_WAITING`)。ask は開いたまま | — |
| `PersonAllow` / `PersonDeny` | `act go` / `act reject` → `answerAsk`。許可は grant を足す。tasks の version は上げない | はい |
| `PersonMoveDone` | `move Done` → `moveFreely` の `takeBack`(開いた ask を取り消す)と `closeOut`(grant を全部取り消す) | はい |
| `PersonStop` | `move Todo`(止める)→ `takeBack`。取り消すのは output の grant だけ | はい |
| `PersonUndo` | `undo`。version が行動の後のままで、触る grant にその後の `permission_used` が無ければ、記録した行を戻し、作った行を消す(`checkStillReversible`) | はい |
| `RunnerClaims` | `claimTask`(Todo → In Progress、version を上げる) | はい |
| `PaneCloses` | `closeAskFromPane`。証明なしに hook を走らせるものなら呼べる | はい |

上限と前提:

- 中身は 2 種類(`c1`・`c2`)、guard の判断は 2 回まで、tasks の version は 4 まで、grant の行は 3 まで。
- タスクは 1 件、agent の session は 1 つ(1 回に 1 呼び出し)。
- undo は一番上の 1 つだけ(実際の深さはもっと深い)。
- grant の期限切れ(24 時間)は入れていない。
- 写しているのは `outsideWrite` の道筋(Codex・Grok・Cursor・Copilot と、dialog の出ない Claude Code)。`permissionRequest` は同じ `allowedOnBoard` を使う。Claude Code の pane の dialog で許可した呼び出しは、Claude Code 自身が実行するので範囲外。
- モデルは guard が判断した時点で終わる。判断から実際に実行されるまでの間は範囲外。

## 直した点(2026-12-09)

最初の検証で、規則 2 と 3 は破れていた。モデルの反例を実コードで 1 手ずつ再現してから直した。

1. **許可の直後に Done にしても送られた(`NotAfterTakeBack`)。** guard は依頼が allowed かだけを見ていた。今は実行の直前に `usePermission` が、その中身の grant がまだ有効かを同じ取引で確かめる。
2. **送った後でも z で許可を戻せた(`RanStaysAllowed`)。** 許可の回答は tasks の version を上げないので、undo の検査を通っていた。今は `usePermission` が `permission_used` を残し、undo はその grant が使われた後なら断る。

どちらかの直しを外すと、`broken-no-use-check` か `broken-undo-ignores-use` でモデルが破れ、replay の `not-after-done` か `no-undo-after-run` が落ちる。

## 失敗を読む: 本物の不具合か、モデルの誤りか

1. TLC の反例を `/statechart` で道筋にする。
2. 道筋の各手を、上の対応表のコードで読む。コードがその手を許さないなら、モデルの誤り。モデルを直し、replay にその手を確かめるケースを足す。
3. コードが許すなら、`replay.ts` に同じ道筋のケースを足して実コードで起こす。起きたら本物の発見。起きなければ、モデルの誤りを疑い続ける。
4. replay の `FAIL` は、モデルの前提がコードとずれたという意味。例: 回答で version が上がるようになった、Done で ask を取り消さなくなった。ずれた手をモデルで直し、規則がまだ成り立つかを TLC で確かめる。

規則を弱めて通さない。新しく破れたら、反例を実コードで再現して発見として報告し、製品のコードは頼まれた時だけ直す。

## 意図した変更の時に直すもの

- 新しい手(例: 許可の取り消しの新しい入口)を足したら、`PermissionGrants.tla` に手を足し、`Next` に入れ、上の対応表と範囲に書き、`replay.ts` にその手のケースを足す。
- 上限を変えたら `*.cfg` を全部そろえ、ここの「上限と前提」を直す。
- 規則を支える検査を足したら、それを外す `Broken` の値と `broken-<値>.cfg` を足し、`check` の一覧に入れる。
- 直した後は `check` を流し、同期コミットを進める。
