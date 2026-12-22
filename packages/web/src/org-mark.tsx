// Which org something belongs to, and the choice of one: only while every org is on screen at once.
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import type { Task } from "@swarm-board/core/types";
import { isAll, ownOrgs, S } from "./store.ts";

/** One colour per org, in the order of the board's orgs. None is an agent's (card.tsx). */
const COLORS = ["blue", "green", "pink", "yellow", "cyan", "red"] as const;

/** The org's name in its colour, or `label` (a task's identifier starts with the org's key). */
export function OrgMark({ orgId, label }: { orgId: string; label?: string }) {
  if (!isAll()) return null;
  const n = ownOrgs().findIndex((o) => o.id === orgId);
  const org = ownOrgs()[n]!;
  return <Token size="sm" color={COLORS[n % COLORS.length]} label={label ?? org.name} style={{ flexShrink: 0 }} {...({ "data-testid": "org-mark", "data-org": org.key, title: org.name } as object)} />;
}

export function TaskId({ t }: { t: Task }) {
  return isAll() ? <OrgMark orgId={t.orgId} label={t.identifier} /> : <Text type="supporting" color="secondary" hasTabularNumbers>{t.identifier}</Text>;
}

/** The org a new task or initiative goes to when the screen shows one org; null: it must be picked. */
export const newOrgId = (): string | null => (isAll() ? null : S.org!.id);

export function OrgPick({ value, onChange }: { value: string | null; onChange: (orgId: string) => void }) {
  if (!isAll()) return null;
  return <Selector label="Org" isLabelHidden size="sm" placeholder="どの Org に入れるか" value={value ?? undefined} onChange={(v) => v && onChange(v)} options={ownOrgs().map((o) => ({ value: o.id, label: o.name }))} />;
}
