// The improvement loop over the person's decisions (PRD §4.10):
// once a day, distil each project's decision history (判断履歴) into decision rules (判断ルール);
// once a week (Monday 09:00 in Japan), file the week's few important decisions as candidates for gbrain `decisions/`.
import { defaultDelegate } from "@swarm-board/cli";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "@swarm-board/core";
import { collectOrgDecisions, distillProject, type Distiller } from "@swarm-board/handoff";
import { type DecisionProposer, fileProposalTask, keepCandidates } from "./decisions-proposal.ts";
import { logProposal } from "./ledger-cases.ts";

export interface DecisionLoopOptions {
  store: Store;
  /** Org id or key. */
  org: string;
  env?: Record<string, string | undefined>;
  /** The runner's state dir; the loop keeps `decision-loop/<org>.json` there. */
  stateDir: string;
  distiller: Distiller;
  /** Weekly decisions proposal. Without it, only the daily distillation runs. */
  proposer?: DecisionProposer;
  now?: () => Date;
  onAlert?: (message: string) => void;
}

interface LoopState {
  /** JST day (YYYY-MM-DD) of the last daily run. */
  distilledDay?: string;
  /** Per project: when its last successful distillation started (the next `since`). */
  distilledAt?: Record<string, string>;
  /** JST Monday (YYYY-MM-DD) of the last week a proposal was made (or found nothing). */
  proposedWeek?: string;
  /** After a failed proposal: not before this time. */
  proposalRetryAt?: string;
}

const DAY_MS = 24 * 3600_000;
const PROPOSAL_HOUR_JST = 9;
const RETRY_MS = 3600_000;

const JST_MS = 9 * 3600_000;
/** YYYY-MM-DD in Japan time. */
export const jstDay = (d: Date) => new Date(d.getTime() + JST_MS).toISOString().slice(0, 10);

/** The JST Monday of `d`'s week, and whether its proposal time (09:00 JST) has come. */
function proposalWeek(d: Date): { week: string; due: boolean } {
  const local = new Date(d.getTime() + JST_MS);
  const monday = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - ((local.getUTCDay() + 6) % 7) * DAY_MS);
  return { week: monday.toISOString().slice(0, 10), due: local.getTime() >= monday.getTime() + PROPOSAL_HOUR_JST * 3600_000 };
}

export function createDecisionLoop(opts: DecisionLoopOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const alert = opts.onAlert ?? (() => undefined);

  async function orgOf() {
    const org = await store.getOrg(opts.org);
    if (!org) throw new Error(`org not found: ${opts.org}`);
    return org;
  }
  const file = (key: string) => join(opts.stateDir, "decision-loop", `${key}.json`);
  function load(key: string): LoopState {
    try {
      return JSON.parse(readFileSync(file(key), "utf8")) as LoopState;
    } catch {
      return {};
    }
  }
  function save(key: string, state: LoopState) {
    mkdirSync(join(opts.stateDir, "decision-loop"), { recursive: true });
    writeFileSync(file(key), JSON.stringify(state, null, 2));
  }

  /** Distil every project of the org now. A failing project is alerted and keeps its old `since`. */
  async function distillAll(): Promise<number> {
    const org = await orgOf();
    const state = load(org.key);
    const startedAt = now().toISOString();
    const distilledAt = { ...state.distilledAt };
    let added = 0;
    for (const p of await store.listProjects(org.id)) {
      const since = distilledAt[p.name];
      try {
        added += (await distillProject({ store, orgId: org.id, project: p.name, distiller: opts.distiller, ...(since ? { since } : {}) })).length;
        distilledAt[p.name] = startedAt;
      } catch (err) {
        alert(`decision rules for ${p.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    save(org.key, { ...load(org.key), distilledDay: jstDay(now()), distilledAt });
    return added;
  }

  /** Propose this week's decisions now. Returns the filed task's identifier, or null when there is nothing to propose. */
  async function proposeWeek(): Promise<string | null> {
    const org = await orgOf();
    const proposer = opts.proposer;
    if (!proposer) return null;
    const since = new Date(now().getTime() - 7 * DAY_MS).toISOString();
    const decisions = await collectOrgDecisions(store, org.id, { since });
    let filed: string | null = null;
    if (decisions.length) {
      const rules = (await store.listHandoffs(org.id)).filter((h) => h.createdAt >= since);
      const input = { org: org.key, decisions, rules };
      const candidates = keepCandidates(await proposer(input), decisions);
      if (candidates.length) {
        filed = (await fileProposalTask(store, org.id, candidates, decisions, defaultDelegate(opts.env ?? {}, org.key))).identifier;
        logProposal(opts.stateDir, org.key, { task: filed, input, candidates });
      }
    }
    save(org.key, { ...load(org.key), proposedWeek: proposalWeek(now()).week, proposalRetryAt: undefined });
    return filed;
  }

  /** Runs what is due: the daily distillation, then the weekly proposal. */
  async function tick(): Promise<void> {
    const org = await orgOf();
    if (load(org.key).distilledDay !== jstDay(now())) await distillAll();
    const state = load(org.key);
    const { week, due } = proposalWeek(now());
    if (!opts.proposer || !due || state.proposedWeek === week) return;
    if (state.proposalRetryAt && now().toISOString() < state.proposalRetryAt) return;
    try {
      await proposeWeek();
    } catch (err) {
      alert(`decisions proposal: ${err instanceof Error ? err.message : String(err)}`);
      save(org.key, { ...load(org.key), proposalRetryAt: new Date(now().getTime() + RETRY_MS).toISOString() });
    }
  }

  return { tick, distillAll, proposeWeek };
}
