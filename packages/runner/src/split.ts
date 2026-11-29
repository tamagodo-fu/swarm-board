// Files a split's sub-tasks once the person goes the parent (worker O). Until then the children are only a
// proposal in the parent's history. The parent itself is never started: it waits in Backlog as the container.
import type { Store, Task } from "@swarm-board/core";
import { dropSplit, LABELS, loadSplit } from "./shape.ts";

export interface SplitOptions {
  store: Store;
  org: string;
  stateDir: string;
}

export interface Filed {
  parent: string;
  children: string[];
}

const TRIAGE = { kind: "system", name: "triage" } as const;

/** A split parent is a container: the runner does not start an agent on it. */
export const isSplitParent = (t: Task) => t.labels.includes(LABELS.splitProposed) || t.labels.includes(LABELS.splitParent);

export function createSplits(opts: SplitOptions) {
  const { store } = opts;

  async function file(parent: Task): Promise<Filed | null> {
    const drafts = loadSplit(opts.stateDir, parent.id);
    if (!drafts) return null;
    // A go with a comment overrides the proposal: the parent runs as one task, and its agent rethinks from the comment.
    const go = (await store.listEvents(parent.id)).findLast((e) => e.type === "approved_definition");
    if (go?.body.trim()) {
      await store.updateTask(parent.id, { labels: parent.labels.filter((l) => l !== LABELS.splitProposed) }, TRIAGE);
      await store.comment(parent.id, "本人が go にコメントを付けたので、分割の案は使わず、この task のまま agent がコメントを踏まえて進める", TRIAGE);
      dropSplit(opts.stateDir, parent.id);
      return null;
    }
    // The person's go approved the children too: they start without another look, as long as Todo's evidence is there.
    const ready = parent.attachments.length > 0;
    const children: string[] = [];
    for (const d of drafts) {
      const child = await store.createTask(
        parent.orgId,
        {
          title: d.title,
          definition: d.definition,
          parentId: parent.id,
          initiative: parent.initiative,
          project: parent.project,
          dueDate: parent.dueDate,
          priority: parent.priority,
          attachments: parent.attachments,
          state: ready ? "Todo" : "Triage",
        },
        TRIAGE,
      );
      children.push(child.identifier);
    }
    await store.updateTask(parent.id, { labels: [...parent.labels.filter((l) => l !== LABELS.splitProposed), LABELS.splitParent] }, TRIAGE);
    await store.move(parent.id, "Backlog", { comment: `本人の go で子を ${children.length} 件起票した: ${children.join(", ")}。この親は束ねるだけで、agent は起こさない`, actor: TRIAGE });
    dropSplit(opts.stateDir, parent.id);
    return { parent: parent.identifier, children };
  }

  return {
    /** Files the children of every proposed split the person went (moved on from Triage). */
    async tick(): Promise<Filed[]> {
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      const went = await store.listTasks(org.id, { states: ["Todo", "In Progress"] });
      const out: Filed[] = [];
      // In Progress placed by hand is not a go: the person says it is being worked on as it is.
      for (const t of went.filter((x) => x.labels.includes(LABELS.splitProposed) && !x.heldByHand)) {
        const filed = await file(t);
        if (filed) out.push(filed);
      }
      return out;
    },
  };
}
