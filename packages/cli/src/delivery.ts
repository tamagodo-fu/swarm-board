// tools.json `delivery`: whether approving an output with a send still to do lets an agent send it ("send"), or the
// task is done with the draft for the person to send ("draft"). Per kind of destination (SEND_KINDS).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SEND_KINDS, type Output, type SendKind } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";

export type DeliveryMode = "send" | "draft";
export interface DeliveryConfig {
  /** Default "send". */
  afterApproval?: DeliveryMode;
  byKind?: Partial<Record<SendKind, DeliveryMode>>;
}

interface Tools {
  delivery?: DeliveryConfig;
  internalDomains?: string[];
  intake?: { person?: { email?: string } };
}

const REPO_ORGS = resolve(import.meta.dirname, "../../..", "orgs");
/** The folder with a folder of settings per org. */
export const orgsDirOf = (env: Record<string, string | undefined>) => env.SWARM_BOARD_ORGS_DIR || REPO_ORGS;
const MODES: readonly unknown[] = ["send", "draft"];
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
// A channel or DM id has a digit: a capitalised word (CHANGELOG) is not one.
const SLACK_CHANNEL = /\b[CGD](?=[A-Z]*[0-9])[A-Z0-9]{8,}\b/g;

/** What is wrong with the setting (a wrong value counts as "draft": nothing is sent on a typo). */
export function deliveryProblems(delivery: unknown): string[] {
  if (delivery === undefined) return [];
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) return ['delivery in tools.json must be { "afterApproval": "send" | "draft", "byKind": {…} }'];
  const { afterApproval, byKind = {} } = delivery as DeliveryConfig;
  const problems = Object.keys(delivery)
    .filter((k) => k !== "afterApproval" && k !== "byKind")
    .map((k) => `delivery in tools.json has an unknown key "${k}": nothing is sent meanwhile`);
  if (!byKind || typeof byKind !== "object" || Array.isArray(byKind)) return [...problems, "delivery.byKind in tools.json must be an object: nothing is sent meanwhile"];
  if (afterApproval !== undefined && !MODES.includes(afterApproval)) problems.push('delivery.afterApproval in tools.json must be "send" or "draft": nothing is sent meanwhile');
  for (const [kind, mode] of Object.entries(byKind)) {
    if (!(SEND_KINDS as readonly string[]).includes(kind)) problems.push(`delivery.byKind in tools.json has an unknown kind "${kind}" (one of ${SEND_KINDS.join(", ")}): nothing is sent meanwhile`);
    else if (!MODES.includes(mode)) problems.push(`delivery.byKind.${kind} in tools.json must be "send" or "draft": nothing of it is sent meanwhile`);
  }
  return problems;
}

/** Slack Connect channel ids (guard/src/slack.ts keeps the list; the guard depends on this package, not the other way). */
function slackConnect(stateDir: string): string[] {
  try {
    const ids = JSON.parse(readFileSync(join(stateDir, "slack", "connect.json"), "utf8")) as unknown;
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The kinds a send counts as: the agent's own word (none: "other"), plus what its destination shows, whatever the
 * agent called it: an address outside internalDomains, a Slack Connect channel. A "slack-internal" send that names
 * no channel id cannot be checked, so it counts as outside too. Every kind found must say "send", so a false match
 * only leaves a draft.
 */
export function sendKinds(output: Output, o: { internalDomains: readonly string[]; connect: readonly string[] }): SendKind[] {
  const declared: SendKind = SEND_KINDS.includes(output.sendKind as SendKind) ? (output.sendKind as SendKind) : "other";
  const kinds = new Set<SendKind>([declared]);
  const text = `${output.to ?? ""}\n${output.send ?? ""}`;
  const inside = o.internalDomains.map((d) => d.toLowerCase());
  for (const m of text.matchAll(EMAIL)) kinds.add(inside.includes(m[1]!.toLowerCase()) ? "email-internal" : "email-external");
  const channels = text.match(SLACK_CHANNEL) ?? [];
  if (channels.some((c) => o.connect.includes(c)) || (declared === "slack-internal" && !channels.length)) kinds.add("slack-external");
  return [...kinds];
}

/**
 * Read when a task is loaded, so a change of tools.json applies without a restart. No tools.json or no `delivery`:
 * send, as before the setting existed. A file that cannot be read as settings: draft.
 */
export function sendsOnApprovalFor(env: Record<string, string | undefined>): (orgKey: string, output: Output) => boolean {
  const orgsDir = orgsDirOf(env);
  return (orgKey, output) => {
    let tools: Tools;
    try {
      tools = JSON.parse(readFileSync(join(orgsDir, orgKey.toLowerCase(), "tools.json"), "utf8")) as Tools;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT";
    }
    const delivery = tools?.delivery;
    if (delivery === undefined) return true;
    // A misspelled key or kind would silently fall back to "send": anything wrong sends nothing.
    if (deliveryProblems(delivery).length) return false;
    // Without internalDomains, the person's own mail domain counts as inside.
    const own = tools.intake?.person?.email?.split("@")[1];
    const listed = Array.isArray(tools.internalDomains) ? tools.internalDomains.filter((d) => typeof d === "string") : [];
    const internalDomains = listed.length ? listed : own ? [own] : [];
    return sendKinds(output, { internalDomains, connect: slackConnect(defaultStateDir(env)) }).every(
      (kind) => (delivery.byKind?.[kind] ?? delivery.afterApproval ?? "send") === "send",
    );
  };
}
