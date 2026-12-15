// `sb initiatives …`: Linear's Initiatives. Reading is open; every write is the person's.
import { SwarmBoardError, type Initiative, type InitiativeHealth, type InitiativePatch, type InitiativeStatus } from "@swarm-board/core";
import type { Args, Command } from "./commands.ts";
import * as ops from "./ops.ts";

const HEALTH: Record<InitiativeHealth, string> = { onTrack: "On track", atRisk: "At risk", offTrack: "Off track" };
const HEALTH_ARG: Record<string, InitiativeHealth> = { "on-track": "onTrack", "at-risk": "atRisk", "off-track": "offTrack" };
const OUTSIDE = "外部で管理";

const line = (i: Initiative) => `${i.key}\t${i.imported ? OUTSIDE : i.status}\t${i.imported ? OUTSIDE : i.health ? HEALTH[i.health] : "—"}\t${i.name}\n`;
const one = (i: Initiative) => ({ value: i, text: line(i) });

const str = (a: Args, k: string) => a.values[k] as string | undefined;
function need(a: Args, n: number, what: string): string {
  const v = a.positionals[n];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
}
function healthOf(v: string | undefined): InitiativeHealth | undefined {
  if (v === undefined) return undefined;
  const h = HEALTH_ARG[v];
  if (!h) throw new SwarmBoardError("validation", `--health must be one of ${Object.keys(HEALTH_ARG).join(", ")}`);
  return h;
}
const bodyOf = async (a: Args) => (str(a, "body") === "-" ? a.io.readStdin() : str(a, "body"));

/** "none" clears a field; an option left out keeps it. */
const orNone = (v: string | undefined) => (v === "none" ? null : v);

function patchOf(a: Args): InitiativePatch {
  const projects = a.values.project as string[] | undefined;
  const patch: InitiativePatch = {
    name: str(a, "name"),
    description: str(a, "description"),
    owner: orNone(str(a, "owner")),
    status: str(a, "status") as InitiativeStatus | undefined,
    targetDate: orNone(str(a, "target")),
    parentKey: orNone(str(a, "parent")),
    projects: projects?.filter((p) => p !== "none"),
  };
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
}

const text = { type: "string" } as const;
const FIELDS = { name: text, description: text, owner: text, status: text, target: text, parent: text, project: { type: "string", multiple: true } } as const;
const FIELD_USAGE = "[--description D] [--owner NAME|none] [--status Proposed|Planned|Active|Completed|Canceled] [--target YYYY-MM-DD|none] [--parent KEY|none] [--project P]…|none";

export const initiativeCommands: Record<string, Command> = {
  "initiatives list": {
    usage: "[--json]",
    run: async (a) => {
      const all = await ops.listInitiatives(a.ctx);
      return { value: all, text: all.map(line).join("") };
    },
  },
  "initiatives get": {
    usage: "<key> [--json]",
    run: async (a) => {
      const i = await ops.getInitiative(a.ctx, need(a, 0, "initiative key"));
      const updates = i.updates.map((u) => `${u.postedAt!.slice(0, 10)}\t${HEALTH[u.health]}\t${u.body}\n`).join("");
      return { value: i, text: `${line(i)}${i.progress.done}/${i.progress.total} done\n${updates}` };
    },
  },
  "initiatives create": {
    usage: `--name N ${FIELD_USAGE} [--json]`,
    options: FIELDS,
    human: true,
    run: async (a) => one(await ops.createInitiative(a.ctx, { ...patchOf(a), name: str(a, "name") ?? "" })),
  },
  "initiatives update": {
    usage: `<key> [--name N] ${FIELD_USAGE} [--json]`,
    options: FIELDS,
    human: true,
    run: async (a) => one(await ops.updateInitiative(a.ctx, need(a, 0, "initiative key"), patchOf(a))),
  },
  "initiatives post": {
    usage: "<key> --health on-track|at-risk|off-track --body TEXT|- [--json]",
    options: { health: text, body: text },
    human: true,
    run: async (a) => {
      const health = healthOf(str(a, "health"));
      if (!health) throw new SwarmBoardError("validation", "--health on-track|at-risk|off-track is required");
      const u = await ops.postInitiativeUpdate(a.ctx, need(a, 0, "initiative key"), { health, body: (await bodyOf(a)) ?? "" });
      return { value: u, text: `${u.initiativeKey}\t${HEALTH[u.health]}\n` };
    },
  },
  "crux facts": {
    usage: "[<initiative key>…] [--date YYYY-MM-DD] [--json]   (for the weekly crux review: the open kr-task of each goal named, Done over the 7 days before the date, and what waits in In Review)",
    options: { date: text },
    run: async (a) => {
      const f = await ops.cruxReviewFacts(a.ctx, a.positionals, str(a, "date"));
      const pct = (n: number) => (f.done.total ? `${Math.round((n / f.done.total) * 100)}%` : "—");
      const goals = f.goals.map((g) => `${g.key}\t${g.tasks.length ? g.tasks.map((t) => `${t.identifier} (${t.state}${t.dueDate ? `, 期日 ${t.dueDate}` : ""}) ${t.title}`).join(" / ") : "無い"}\n`).join("");
      return {
        value: f,
        text:
          goals +
          `Done ${f.done.from}..${f.done.to}: ${f.done.total} 件\n` +
          `Done のうち Initiative 付き: ${pct(f.done.withInitiative)} (${f.done.withInitiative}/${f.done.total})\n` +
          `Done のうち run が 2 回以上: ${pct(f.done.rerun)} (${f.done.rerun}/${f.done.total})\n` +
          `In Review: ${f.review.waiting} 件(72 時間超 ${f.review.over72h} 件)\n`,
      };
    },
  },
  "initiatives drafts": {
    usage: "[--json]   (updates the Chief of Staff drafted, waiting for you)",
    run: async (a) => {
      const drafts = await ops.listInitiativeDrafts(a.ctx);
      return { value: drafts, text: drafts.map((d) => `${d.initiativeKey}\t${HEALTH[d.health]}\t${d.body}\n`).join("") };
    },
  },
  "initiatives approve": {
    usage: "<key> [--health on-track|at-risk|off-track] [--body TEXT|-] | --all [--json]   (posts the oldest draft of the initiative, with your corrections; --all: every draft as it is)",
    options: { health: text, body: text, all: { type: "boolean" } },
    human: true,
    run: async (a) => {
      if (a.values.all === true) {
        const posted = await ops.approveAllInitiativeDrafts(a.ctx);
        return { value: posted, text: posted.map((u) => `posted ${u.initiativeKey}\n`).join("") };
      }
      const u = await ops.approveInitiativeDraft(a.ctx, need(a, 0, "initiative key"), { health: healthOf(str(a, "health")), body: await bodyOf(a) });
      return { value: u, text: `posted ${u.initiativeKey}\n` };
    },
  },
  "initiatives reject": {
    usage: "<key> [--comment TEXT] [--json]   (the reason is used to improve how drafts are written)",
    options: { comment: text },
    human: true,
    run: async (a) => {
      const u = await ops.rejectInitiativeDraft(a.ctx, need(a, 0, "initiative key"), a.values.comment as string | undefined);
      return { value: u, text: `rejected ${u.initiativeKey}\n` };
    },
  },
  "initiatives assign": {
    usage: "<EX-8> <key|none> [--json]   (the task's own initiative wins over its project's)",
    human: true,
    run: async (a) => {
      const t = await ops.assignInitiative(a.ctx, need(a, 0, "task"), orNone(need(a, 1, "initiative key or none"))!);
      return { value: t, text: `${t.identifier}\t${t.initiative ?? "-"}\n` };
    },
  },
};
