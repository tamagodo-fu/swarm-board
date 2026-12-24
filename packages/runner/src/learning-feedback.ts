// Rebuild from standing ledger events so that undo, late reviews and restarts agree.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Task, TaskEvent } from "@swarm-board/core";
import { REPO_NAME } from "./workdir.ts";

const DAY = 86_400_000;
/** Each review card asks the person for a decision: an org gets one in this long, however many groups qualify. */
const BETWEEN_REVIEWS = 7 * DAY;
export const LEARNING_LABEL = "learning-review";

export function outcomes(task: Task, events: TaskEvent[]) {
  const undone = new Set(events.flatMap((e) => (e.type === "undo" && e.undoesEventId ? [e.undoesEventId] : [])));
  const live = events.filter((e) => !undone.has(e.id));
  const first = live.find((e) => e.type === "submitted");
  if (!first) return null;
  const review = live.find(
    (e) =>
      e.seq > first.seq && e.actor.kind === "human" && ["approved_output", "feedback", "rejected"].includes(e.type),
  );
  const claim = live.findLast((e) => e.type === "claimed" && e.seq < first.seq);
  const fallback = first.actor.name !== "local-text" ? "other"
    : task.description.startsWith("Browser-Read:") ? "browser-read" : "text";
  const kind = task.labels.find((l) => l.startsWith("kind="))?.slice(5) ?? fallback;
  const outcome = !review ? "pending" : review.type === "approved_output" ? "approved" : "corrected";
  const elapsed = claim ? Date.parse(first.createdAt) - Date.parse(claim.createdAt) : null;
  return {
    agent: first.actor.name,
    kind,
    outcome,
    at: first.createdAt,
    reviewSeq: review?.seq,
    elapsedMs: elapsed !== null && elapsed >= 0 ? elapsed : null,
    task: task.identifier,
  };
}

type Sample = NonNullable<ReturnType<typeof outcomes>>;
export function createFeedbackMonitor(o: {
  store: Store;
  org: string;
  stateDir: string;
  now?: () => Date;
  project?: string;
}) {
  let seq = -1;
  let next = 0;
  let day = "";
  return {
    async tick(): Promise<string[]> {
      const now = (o.now ?? (() => new Date()))();
      if (now.getTime() < next) return [];
      next = now.getTime() + 300_000;
      const org = await o.store.getOrg(o.org);
      if (!org) throw new Error("Unknown learning organization");
      const latest = await o.store.latestSeq(org.id);
      const today = now.toISOString().slice(0, 10);
      if (seq === latest && day === today) return [];
      const since = new Date(now.getTime() - 14 * DAY).toISOString();
      const tasks = await o.store.listTasks(org.id, { includeCanceled: true });
      const filed: string[] = [];
      const due: { kind: string; agent: string; key: string; fresh: Sample[]; lastFiled: string }[] = [];
      const groups = new Map<string, Sample[]>();
      for (const task of tasks) {
        if (
          task.updatedAt < since ||
          task.labels.includes(LEARNING_LABEL) ||
          task.labels.includes("judgment-proposal") ||
          task.labels.includes("kind=improve-agents")
        )
          continue;
        const sample = outcomes(task, await o.store.listEvents(task.id));
        if (!sample || sample.at < since) continue;
        const key = JSON.stringify([sample.kind, sample.agent]);
        const list = groups.get(key) ?? [];
        list.push(sample);
        groups.set(key, list);
      }
      const summary = [];
      for (const rows of groups.values()) {
        const { kind, agent } = rows[0]!;
        const approved = rows.filter((r) => r.outcome === "approved").length;
        const failures = rows.filter((r) => r.outcome === "corrected");
        const times = rows.flatMap((r) => (r.elapsedMs === null ? [] : [r.elapsedMs])).sort((a, b) => a - b);
        summary.push({
          kind,
          agent,
          approved,
          corrected: failures.length,
          pending: rows.length - approved - failures.length,
          medianMs: times.length
            ? (times[Math.floor((times.length - 1) / 2)]! + times[Math.floor(times.length / 2)]!) / 2
            : null,
        });
        if (failures.length < 3 || !/^[a-z0-9_-]{1,48}$/i.test(kind) || !/^[a-z0-9_-]{1,48}$/i.test(agent)) continue;
        const key = `learning:${kind}:${agent}`;
        const previous = tasks.filter((t) => t.labels.includes(LEARNING_LABEL) && t.labels.includes(key));
        if (previous.some((t) => !["Done", "Canceled"].includes(t.state.name))) continue;
        const cutoff = Math.max(
          0,
          ...previous.flatMap((t) => t.labels.filter((l) => /^through:\d+$/.test(l)).map((l) => Number(l.slice(8)))),
        );
        const fresh = failures.filter((f) => f.reviewSeq! > cutoff);
        if (fresh.length < 3) continue;
        due.push({ kind, agent, key, fresh, lastFiled: previous.map((t) => t.createdAt).sort().at(-1) ?? "" });
      }
      const quietAfter = new Date(now.getTime() - BETWEEN_REVIEWS).toISOString();
      const recent = tasks.some((t) => t.labels.includes(LEARNING_LABEL) && t.createdAt > quietAfter);
      // The group that has waited longest goes first, so the busiest one does not take every week.
      due.sort((a, b) => a.lastFiled.localeCompare(b.lastFiled) || b.fresh.length - a.fresh.length);
      for (const { kind, agent, key, fresh } of recent ? [] : due.slice(0, 1)) {
        const through = Math.max(...fresh.map((f) => f.reviewSeq!));
        const task = await o.store.createTask(
          org.id,
          {
            title: `${agent} の ${kind} で初稿の修正が必要だった ${fresh.length} 件を調べる`,
            labels: [LEARNING_LABEL, key, "through:" + through],
            state: "Triage",
            project: o.project ?? REPO_NAME,
            description: [
              "直近14日で人が初稿を差し戻した別々のタスクです。同じ原因とは限りません。",
              fresh.map((r) => r.task).join("、"),
              "原因を分類し、共通の原因がある場合だけ改善案を2案比較してください。権限、採点基準、承認条件は変更しません。",
              "未使用例に対する結果、悪化した事例、処理時間を記録し、差分と元に戻す方法をレビューに提出してください。自動反映はしません。",
            ].join("\n"),
            definition: {
              outcome: "初稿の修正が繰り返される原因と対策が分かる",
              acceptance: ["人が判断する: 実例と比較結果に基づき変更の要否を判断できる"],
              deliverableForm: "比較結果と改善案、または見送りの根拠",
            },
          },
          { kind: "system", name: "learning-monitor" },
        );
        filed.push(task.identifier);
      }
      const dir = join(o.stateDir, "learning", org.key);
      mkdirSync(dir, { recursive: true });
      const tmp = join(dir, "activity.json.tmp");
      writeFileSync(tmp, JSON.stringify({ at: now.toISOString(), since, groups: summary }, null, 2), { mode: 0o600 });
      renameSync(tmp, join(dir, "activity.json"));
      seq = latest;
      day = today;
      return filed;
    },
  };
}
