// Making and changing an initiative, and writing one update.
import type { Initiative, InitiativeHealth, InitiativeStatus, InitiativeUpdateInput } from "@swarm-board/core/types";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { DateInput } from "@astryxdesign/core/DateInput";
import { MultiSelector } from "@astryxdesign/core/MultiSelector";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type ComponentProps } from "react";
import { HEALTH_LABEL, STATUSES } from "./initiative-model.ts";
import { newOrgId, OrgPick } from "./org-mark.tsx";
import { S, saveInitiative, toast } from "./store.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;
type ISODate = ComponentProps<typeof DateInput>["value"];

export function InitiativeForm({ initiative, onDone }: { initiative: Initiative | null; onDone: () => void }) {
  const [name, setName] = useState(initiative?.name ?? "");
  const [description, setDescription] = useState(initiative?.description ?? "");
  const [owner, setOwner] = useState(initiative?.owner ?? "");
  const [status, setStatus] = useState<InitiativeStatus>(initiative?.status ?? "Planned");
  const [targetDate, setTargetDate] = useState(initiative?.targetDate ?? null);
  const [projects, setProjects] = useState(initiative?.projects ?? []);
  const [org, setOrg] = useState(initiative?.orgId ?? newOrgId());
  const ok = async () => {
    if (!org) return toast("どの Org に入れるかを選んでください");
    if (!name.trim()) return toast("名前を入れてください");
    const input = { name: name.trim(), description, owner: owner.trim() || null, status, targetDate, projects };
    if (await saveInitiative(org, initiative?.key ?? null, input)) onDone();
  };
  return (
    <Card padding={3} elevation="low" {...tid("initiative-form")}>
      <VStack gap={2}>
        {initiative ? null : <OrgPick value={org} onChange={(v) => (setOrg(v), setProjects([]))} />}
        <TextInput label="名前" value={name} onChange={setName} hasAutoFocus />
        <TextArea label="説明" value={description} onChange={setDescription} rows={4} />
        <HStack gap={2} wrap="wrap">
          <TextInput label="Owner(1 人)" value={owner} onChange={setOwner} />
          <Selector label="Status" value={status} onChange={(v) => v && setStatus(v as InitiativeStatus)} options={[...STATUSES]} width="10rem" />
          <DateInput label="Target date" hasClear format="system_date" value={(targetDate ?? undefined) as ISODate} onChange={(v) => setTargetDate(v ?? null)} />
          <MultiSelector label="Projects(タスクを自動で含める)" triggerDisplay="labels" width="16rem" value={projects} onChange={setProjects} options={S.projects.filter((p) => p.orgId === org).map((p) => p.name)} />
        </HStack>
        <HStack gap={1} hAlign="end">
          <Button size="sm" variant="ghost" label="やめる" onClick={onDone} />
          <Button size="sm" variant="primary" label={initiative ? "保存" : "作る"} onClick={() => void ok()} {...tid("initiative-save")} />
        </HStack>
      </VStack>
    </Card>
  );
}

export function UpdateForm({ initial, submitLabel, onSubmit, onCancel }: { initial?: InitiativeUpdateInput; submitLabel: string; onSubmit: (input: InitiativeUpdateInput) => Promise<boolean>; onCancel: () => void }) {
  const [health, setHealth] = useState<InitiativeHealth>(initial?.health ?? "onTrack");
  const [body, setBody] = useState(initial?.body ?? "");
  const ok = async () => {
    if (await onSubmit({ health, body: body.trim() })) onCancel();
  };
  return (
    <VStack gap={2} {...tid("update-form")}>
      <SegmentedControl label="健康度" size="sm" value={health} onChange={(v) => setHealth(v as InitiativeHealth)}>
        {(Object.keys(HEALTH_LABEL) as InitiativeHealth[]).map((h) => <SegmentedControlItem key={h} value={h} label={HEALTH_LABEL[h]} />)}
      </SegmentedControl>
      <TextArea label="本文" isLabelHidden placeholder="何が進んだか、何が止まっているか、次に何をするか" rows={5} value={body} onChange={setBody} />
      <HStack gap={1} hAlign="end">
        <Button size="sm" variant="ghost" label="やめる" onClick={onCancel} />
        <Button size="sm" variant="primary" label={submitLabel} onClick={() => void ok()} {...tid("update-save")} />
      </HStack>
    </VStack>
  );
}
