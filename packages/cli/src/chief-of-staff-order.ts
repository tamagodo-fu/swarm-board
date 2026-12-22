// The order the Chief of Staff keeps for the Inbox (runner: chief-of-staff.ts), as the screen and the Slack DM read it.
// Used only when the org lets it arrange the Inbox (tools.json `chiefOfStaff.arrangeInbox`); else the ledger's order.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ALL_ORGS, type InboxItem } from "@swarm-board/core";

export interface ChiefOfStaffOrder {
  /** Task identifiers, first to show first. */
  order: string[];
  /** The screens follow `order`. False: the org has not asked for it, or the last look failed. */
  arranged?: boolean;
}

export const chiefOfStaffStatePath = (stateDir: string, orgKey: string) => join(stateDir, "chief-of-staff", `${orgKey}.json`);

export function readChiefOfStaffOrder<T extends ChiefOfStaffOrder>(stateDir: string, orgKey: string): T | null {
  try {
    return JSON.parse(readFileSync(chiefOfStaffStatePath(stateDir, orgKey), "utf8")) as T;
  } catch {
    return null;
  }
}

export function writeChiefOfStaffOrder(stateDir: string, orgKey: string, state: ChiefOfStaffOrder): void {
  const path = chiefOfStaffStatePath(stateDir, orgKey);
  mkdirSync(dirname(path), { recursive: true });
  // Readers never see a half-written file.
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${path}.tmp`, path);
}

/** `items` (in the ledger's order) in `order`: what it does not name follows, put-off items stay last, and reviews
 * left waiting more than 72 h stay first, as the ledger has them, whatever the order says. */
export function inOrder(items: InboxItem[], order: string[]): InboxItem[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const rank = (i: InboxItem) => at.get(i.task.identifier) ?? order.length;
  const waiting = items.filter((i) => !i.snoozed && !i.stale).sort((a, b) => rank(a) - rank(b));
  return [...items.filter((i) => i.stale), ...waiting, ...items.filter((i) => i.snoozed)];
}

/** The Inbox as the person sees it. One Chief of Staff orders it over all orgs: a single org's is that order's part of it. */
export function arrangedInbox(items: InboxItem[], stateDir: string | undefined, orgKey: string): InboxItem[] {
  const state = stateDir ? (readChiefOfStaffOrder(stateDir, ALL_ORGS) ?? readChiefOfStaffOrder(stateDir, orgKey)) : null;
  return state?.arranged && Array.isArray(state.order) ? inOrder(items, state.order) : items;
}
