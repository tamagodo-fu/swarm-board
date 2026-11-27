import type { Store, Task } from "@swarm-board/core";

export interface ProjectRow {
  project: string;
  goals: string[];
  triage: number;
  inProgress: number;
  inReview: number;
  done: number;
}

export interface Summary {
  from: string;
  to: string;
  /** Tasks completed in the period. */
  done: number;
  /** …of which had no FB (approved on the first output). */
  doneWithoutFeedback: number;
  /** Share of completed tasks that got at least one FB (0–1, null when nothing was done). */
  feedbackRate: number | null;
  /** Active decision rules (判断ルール, handoffs) that agents search at judgement calls. */
  handoffs: number;
  projects: ProjectRow[];
}

const count = (ts: Task[], name: Task["state"]["name"]) => ts.filter((t) => t.state.name === name).length;

export async function summarize(store: Store, orgId: string, days: number, now = new Date()): Promise<Summary> {
  const from = new Date(now.getTime() - days * 86400_000).toISOString();
  const to = now.toISOString();
  const tasks = await store.listTasks(orgId, { includeCanceled: true });
  const done = tasks.filter((t) => t.state.name === "Done" && t.completedAt && t.completedAt >= from);
  const withFb = await Promise.all(
    done.map(async (t) => (await store.listEvents(t.id)).some((e) => e.type === "feedback")),
  );
  const fb = withFb.filter(Boolean).length;
  const handoffs = (await store.listHandoffs(orgId)).filter((h) => !h.retiredAt).length;
  const names = [...new Set(tasks.map((t) => t.project).filter((p): p is string => !!p))].sort();
  const projects = names.map((project) => {
    const ts = tasks.filter((t) => t.project === project);
    return {
      project,
      goals: [...new Set(ts.map((t) => t.goal).filter((g): g is string => !!g))],
      triage: count(ts, "Triage"),
      inProgress: count(ts, "In Progress"),
      inReview: ts.filter((t) => t.state.name === "In Review" && !t.landing).length,
      done: count(ts, "Done"),
    };
  });
  return {
    from,
    to,
    done: done.length,
    doneWithoutFeedback: done.length - fb,
    feedbackRate: done.length ? fb / done.length : null,
    handoffs,
    projects,
  };
}
