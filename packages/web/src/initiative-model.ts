// How initiatives are laid out on screen. Pure functions only.
import { reportWeekOf } from "@swarm-board/core/initiatives";
import type { Initiative, InitiativeHealth, InitiativeUpdate } from "@swarm-board/core/types";

export const HEALTH_LABEL: Record<InitiativeHealth, string> = { onTrack: "On track", atRisk: "At risk", offTrack: "Off track" };
export const HEALTH_VARIANT = { onTrack: "success", atRisk: "warning", offTrack: "error" } as const;
export const STATUSES = ["Proposed", "Planned", "Active", "Completed", "Canceled"] as const;

/** An update older than this says nothing about now: shown gray. */
const STALE_MS = 14 * 86400_000;

export const initiativeName = (all: readonly Initiative[], key: string): string => all.find((i) => i.key === key)?.name ?? key;

export interface TreeRow {
  initiative: Initiative;
  depth: number;
}

/** Parents followed by their children, at any depth. */
export function treeRows(all: readonly Initiative[]): TreeRow[] {
  const keys = new Set(all.map((i) => i.key));
  const seen = new Set<string>();
  const rows: TreeRow[] = [];
  const add = (initiative: Initiative, depth: number) => {
    if (seen.has(initiative.key)) return;
    seen.add(initiative.key);
    rows.push({ initiative, depth });
    for (const child of all) if (child.parentKey === initiative.key) add(child, depth + 1);
  };
  for (const i of all) if (!i.parentKey || !keys.has(i.parentKey)) add(i, 0);
  // imported parents can form a loop with no top: start from any of its members
  for (const i of all) add(i, 0);
  return rows;
}

export interface HealthRow {
  initiative: Initiative;
  /** Null: no update, or none lately. */
  health: InitiativeHealth | null;
}

const ORDER: Array<InitiativeHealth | null> = ["offTrack", "atRisk", "onTrack", null];

/** The latest health of every initiative still going, worst first. */
export function healthRows(all: readonly Initiative[], now = Date.now()): HealthRow[] {
  return all
    .filter((i) => !i.missingSince && i.status !== "Completed" && i.status !== "Canceled")
    .map((initiative) => {
      const u = initiative.latestUpdate;
      return { initiative, health: u && now - Date.parse(u.createdAt) < STALE_MS ? u.health : null };
    })
    .sort((a, b) => ORDER.indexOf(a.health) - ORDER.indexOf(b.health) || Number(!a.initiative.latestUpdate) - Number(!b.initiative.latestUpdate));
}

export interface DraftWeek {
  /** The week's Monday, YYYY-MM-DD. */
  week: string;
  drafts: InitiativeUpdate[];
}

/** Drafts waiting for you, one report per week, newest week first. */
export function draftWeeks(drafts: readonly InitiativeUpdate[]): DraftWeek[] {
  const weeks = [...new Set(drafts.map((d) => reportWeekOf(d.createdAt)))].sort().reverse();
  return weeks.map((week) => ({ week, drafts: drafts.filter((d) => reportWeekOf(d.createdAt) === week) }));
}
