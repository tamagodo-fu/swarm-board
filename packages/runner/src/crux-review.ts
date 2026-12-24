// The weekly crux review. Work that arrives as requests (mail, chat, meetings) crowds out work nobody asks for but the
// org's goals need. On Monday morning (Japan time) this files one Todo task: an agent reads the facts against the org's
// goals, names the crux (the most important challenge it can act on), cuts work that serves no goal, and proposes at
// most three tasks in Triage. It never files a task whose title or outcome is a goal itself being attained. The procedure is the skill .agents/skills/swarm-board-crux/SKILL.md (label `kind=crux-review`); what counts
// as the goals and where the facts are is the org's own file, orgs/<key>/context/crux.md. Nothing it proposes runs
// before the person moves it on in the Inbox, and its diagnosis comes back as the task's output for review.
// It judges how each goal is going from the facts itself (the team's results, not only the person's tasks), so it does
// not need the initiatives' weekly update drafts.
import { defaultDelegate } from "@swarm-board/cli";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "@swarm-board/core";

export const CRUX_LABEL = "kind=crux-review";

export interface CruxReviewOptions {
  store: Store;
  org: string;
  /** Where the org's settings are looked up (default delegate). */
  env?: Record<string, string | undefined>;
  stateDir: string;
  /** Hour (Japan time) on Monday. Default 8. */
  hour?: number;
  /** The project (repository folder) the agent works in: where the org's facts are. */
  project?: string | null;
  now?: () => Date;
}

const JST_MS = 9 * 3600_000;
const DAY_MS = 24 * 3600_000;

/** Monday (Japan time, YYYY-MM-DD) of the review due now: from Monday at `hour` to the end of Tuesday. Null at other times. */
function dueMonday(now: Date, hour: number): string | null {
  const jst = new Date(now.getTime() + JST_MS);
  const sinceMonday = (jst.getUTCDay() + 6) % 7;
  const monday = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - sinceMonday);
  const at = jst.getTime();
  if (at < monday + hour * 3600_000 || at >= monday + 2 * DAY_MS) return null;
  return new Date(monday).toISOString().slice(0, 10);
}

const DEFINITION = {
  outcome:
    "本人が、組織全体の活動と自分の仕事の履歴の現状、方針を保つか直すか、解くべき課題の動き(最も重要で手を付けられる難所 1 つと根拠)と、今週しっかり取り組むタスク 3 件までを読んで、進めるかどうかを決められる。",
  acceptance: [
    "agent が確かめる: 手順(kind=crux-review)の 4 段(事実 → 診断 → 削る → 一貫した行動)を踏み、各主張に出典(ファイル・タスク ID・メッセージの日付)がある",
    "agent が確かめる: 組織全体の活動の現状を、本人のタスクだけでなくチームの成果から目標ごとに書いた。事実が読めない目標は「読めていない」と書いた",
    "agent が確かめる: 本人の仕事の履歴(直近 4 週の Done)が、どの目標にどれだけ向いていたかを件数で書いた",
    "agent が確かめる: 方針の確認として、今の仮説ごとに「保つ・直す・捨てる」と根拠を書いた",
    "agent が確かめる: 課題の一覧を前回から引き継ぎ、課題ごとに状態(新規・進んだ・変わらない・解消)を書いて、今週の crux を 1 つ選んだ",
    "agent が確かめる: Org の目標(context/crux.md が正とするもの)のどれに効くかを、提案するタスクごとに書いた",
    "agent が確かめる: 今週のタスクとして新しく提案するものは Triage に 3 件まで起票し、同じことを扱う未完了のタスクが無いことを tasks list で確かめた。既存のタスクの状態・優先度・定義は変えていない",
    "agent が確かめる: KR や Initiative の達成そのものを題や成果にしたタスクは起票していない(各タスクは、目標を動かす具体的な 1 つの仕事の粒度)。アーカイブされた起票案を、言い換えて出し直していない",
    "agent が確かめる: 前回の crux review が提案したタスクを、本人がどう扱ったか(進めた・棄却・アーカイブ)と、進んだかを最初に書いた",
    "人が判断する: 診断と、今週のタスクの選び方が合っているか",
  ],
  deliverableForm: "提出の本文に、結論(3 行まで)・組織全体の活動・本人の仕事の履歴・方針の確認・課題の一覧・今週のタスク(identifier と効く目標)・やめる候補・定点の指標。起票したタスクは Triage に並ぶ",
};

export function createCruxReview(opts: CruxReviewOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const dir = join(opts.stateDir, "crux-review");
  const stampFile = join(dir, `${opts.org}.json`);
  const filedFor = (): string | null => {
    try {
      return (JSON.parse(readFileSync(stampFile, "utf8")) as { monday?: string }).monday ?? null;
    } catch {
      return null;
    }
  };

  return {
    /** Files this week's review if it is due and not filed yet; returns its identifier. */
    async tick(): Promise<string | null> {
      const monday = dueMonday(now(), opts.hour ?? 8);
      if (!monday || filedFor() === monday) return null;
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      const tasks = await store.listTasks(org.id);
      const mine = tasks.filter((t) => t.labels.includes(CRUX_LABEL));
      // a review still open (last week's, or this week's filed by a runner whose state folder was lost) is not doubled
      const open = mine.some((t) => t.state.name !== "Done" && t.state.name !== "Canceled");
      const remember = () => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(stampFile, JSON.stringify({ monday }));
      };
      if (open || mine.some((t) => t.title.includes(monday))) {
        remember();
        return null;
      }
      const task = await store.createTask(org.id, {
        title: `今週の crux review(${monday})`,
        state: "Todo",
        delegate: defaultDelegate(opts.env ?? {}, org.key),
        project: opts.project ?? null,
        labels: [CRUX_LABEL],
        description:
          "週に 1 回、依頼として届かないが目標に効く仕事を見つけるためのレビューです。agent が事実で診断し、今週のタスクを Triage に提案します。提案は、あなたが Inbox で進めるまで動きません。",
        definition: DEFINITION,
      });
      remember();
      return task.identifier;
    },
  };
}
