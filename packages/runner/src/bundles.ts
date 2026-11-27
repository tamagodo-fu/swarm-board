// Chore bundles (worker O): triage parks a recurring chore in Backlog with a `chore:<kind>` label instead of
// putting it in the Inbox. Once a day (17:30 Japan time, when focus runs low) each kind's waiting chores become one Triage task,
// with the chores as its sub-tasks, so the person sees them together.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Priority, Store, Task } from "@swarm-board/core";
import { LABELS, PREFIX } from "./shape.ts";

export interface BundleOptions {
  store: Store;
  org: string;
  stateDir: string;
  /** Time (Japan time, "HH:MM") of the daily round. Default 17:30, when the person's focus runs low. */
  at?: string;
  now?: () => Date;
}

export interface Bundle {
  task: string;
  kind: string;
  members: string[];
}

const TRIAGE = { kind: "system", name: "triage" } as const;
const JST_MS = 9 * 3600_000;
const KIND = /^chore:(.+)$/;

const kindOf = (t: Task) => t.labels.map((l) => KIND.exec(l)?.[1]).find(Boolean) ?? null;

export function createBundles(opts: BundleOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const [hh, mm] = (opts.at ?? "17:30").split(":").map(Number) as [number, number];
  const atMinute = hh * 60 + (mm || 0);
  const marker = join(opts.stateDir, "shaping", `bundles-${opts.org}.json`);

  const lastRound = (): string | null => {
    try {
      return (JSON.parse(readFileSync(marker, "utf8")) as { day: string }).day;
    } catch {
      return null;
    }
  };

  async function file(orgId: string, kind: string, members: Task[]): Promise<Bundle> {
    const priority = Math.min(...members.map((m) => m.priority || 3)) as Priority;
    const bundle = await store.createTask(
      orgId,
      {
        title: `雑務の束: ${kind}(${members.length} 件)`,
        description: members.map((m) => `- ${m.identifier} ${m.title}`).join("\n"),
        labels: [LABELS.bundle, `bundle:${kind}`],
        priority,
        // go needs a source attachment and the agent needs a project: carry the members' over.
        project: mostCommon(members.map((m) => m.project)),
        attachments: [...new Map(members.flatMap((m) => m.attachments).map((a) => [a.url, a])).values()].slice(0, 30),
        definition: {
          outcome: `${kind}の ${members.length} 件が済んでいる`,
          acceptance: members.map((m) => `${PREFIX.agent}${m.identifier} ${m.title} が済んでいる`),
          deliverableForm: "済ませた件の一覧(件ごとに、何をしたか)",
        },
      },
      TRIAGE,
    );
    for (const m of members) await store.updateTask(m.id, { parentId: bundle.id }, TRIAGE);
    return { task: bundle.identifier, kind, members: members.map((m) => m.identifier) };
  }

  return {
    /** Runs the day's round once, at or after the hour. Returns the bundles filed (none outside the round). */
    async tick(): Promise<Bundle[]> {
      const jst = new Date(now().getTime() + JST_MS);
      const day = jst.toISOString().slice(0, 10);
      if (jst.getUTCHours() * 60 + jst.getUTCMinutes() < atMinute || lastRound() === day) return [];
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      const waiting = (await store.listTasks(org.id, { states: ["Backlog"] })).filter((t) => !t.parentId && kindOf(t));
      const byKind = new Map<string, Task[]>();
      for (const t of waiting) byKind.set(kindOf(t)!, [...(byKind.get(kindOf(t)!) ?? []), t]);
      const out: Bundle[] = [];
      for (const [kind, members] of [...byKind].sort(([a], [b]) => a.localeCompare(b))) out.push(await file(org.id, kind, members));
      mkdirSync(join(opts.stateDir, "shaping"), { recursive: true });
      writeFileSync(marker, JSON.stringify({ day }));
      return out;
    },
  };
}

function mostCommon(xs: (string | null)[]): string | null {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
