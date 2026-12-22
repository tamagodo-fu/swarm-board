// "+" on Triage / Backlog: a title and the URL it came from (project and initiative optional; chores have none).
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type KeyboardEvent } from "react";
import { newOrgId, OrgPick } from "./org-mark.tsx";
import { createTask, S, toast } from "./store.ts";

export function AddForm({ state, onDone }: { state: "Triage" | "Backlog"; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [org, setOrg] = useState(newOrgId);
  const projects = S.projects.filter((p) => p.orgId === org).map((p) => p.name);
  const initiatives = S.initiatives.filter((i) => i.orgId === org);
  const [picked, setProject] = useState<string | null>(S.boardProj || null);
  const project = picked && projects.includes(picked) ? picked : (projects[0] ?? null);
  const [initiative, setInitiative] = useState<string | null>(null);
  const ok = async () => {
    if (!org) return toast("どの Org に入れるかを選んでください");
    if (!title.trim()) return toast("タイトルを入れてください");
    if (!/^https?:\/\/\S+$/.test(url.trim())) return toast("根拠の URL を入れてください");
    if (await createTask(org, { title: title.trim(), url: url.trim(), project, initiative, state })) onDone();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void ok();
    if (e.key === "Escape") onDone();
  };
  return (
    <Card padding={2} elevation="low" {...({ "data-testid": "add-form" } as object)}>
      <VStack gap={2}>
        <TextInput label="タイトル" isLabelHidden size="sm" placeholder="タイトル(何を作るか)" value={title} onChange={setTitle} onKeyDown={onKeyDown} hasAutoFocus />
        <TextInput label="根拠の URL" isLabelHidden size="sm" placeholder="根拠の URL(Slack・議事録など)" value={url} onChange={setUrl} onKeyDown={onKeyDown} />
        <OrgPick value={org} onChange={(v) => (setOrg(v), setInitiative(null))} />
        {projects.length ? <Selector label="Project" isLabelHidden size="sm" value={project ?? undefined} onChange={setProject} options={projects} /> : null}
        {initiatives.length ? (
          <Selector
            label="Initiative"
            isLabelHidden
            size="sm"
            hasClear
            placeholder="Initiative(雑務なら無し)"
            value={initiative}
            onChange={setInitiative}
            options={initiatives.map((i) => ({ value: i.key, label: i.name }))}
          />
        ) : null}
        <Text type="supporting" color="secondary">{state === "Triage" ? "agent が定義を下書きする" : "起こす条件はあとで書く"}</Text>
        <HStack gap={1} hAlign="end">
          <Button size="sm" variant="ghost" label="やめる" onClick={onDone} />
          <Button size="sm" variant="primary" label="追加" onClick={() => void ok()} {...({ "data-testid": "add-ok" } as object)} />
        </HStack>
      </VStack>
    </Card>
  );
}
