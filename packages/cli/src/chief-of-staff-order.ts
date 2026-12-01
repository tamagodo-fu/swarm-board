// The order the Chief of Staff keeps for the Inbox (runner: secretary.ts; its state file keeps that folder name), as the screen and the Slack DM read it.
// Used only when the org lets it arrange the Inbox (tools.json `chiefOfStaff.arrangeInbox`); else the ledger's order.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InboxItem } from "@swarm-board/core";

export interface ChiefOfStaffOrder {
  /** Task identifiers, first to show first. */
  order: string[];
  /** The screens follow `order`. False: the org has not asked for it, or the last look failed. */
  arranged?: boolean;
}

export const chiefOfStaffStatePath = (stateDir: string, orgKey: string) => join(stateDir, "secretary", `${orgKey}.json`);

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

/** `items` (in the ledger's order) in `order`: what it does not name follows, and put-off items stay last. */
export function inOrder(items: InboxItem[], order: string[]): InboxItem[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const rank = (i: InboxItem) => at.get(i.task.identifier) ?? order.length;
  return [...items.filter((i) => !i.snoozed).sort((a, b) => rank(a) - rank(b)), ...items.filter((i) => i.snoozed)];
}

/** The Inbox as the person sees it. */
export function arrangedInbox(items: InboxItem[], stateDir: string | undefined, orgKey: string): InboxItem[] {
  const state = stateDir ? readChiefOfStaffOrder(stateDir, orgKey) : null;
  return state?.arranged && Array.isArray(state.order) ? inOrder(items, state.order) : items;
}
