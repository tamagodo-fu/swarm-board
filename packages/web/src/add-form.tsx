// "+" on Triage / Backlog: a title and the URL it came from (project and goal optional; chores have no goal).
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type KeyboardEvent } from "react";
import { createTask, S, toast } from "./store.ts";
import { goalLabel } from "./view.ts";

export function AddForm({ state, onDone }: { state: "Triage" | "Backlog"; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [project, setProject] = useState<string | null>(S.boardProj || S.projects[0]?.name || null);
  const [goal, setGoal] = useState<string | null>(null);
  const ok = async () => {
    if (!title.trim()) return toast("タイトルを入れてください");
    if (!/^https?:\/\/\S+$/.test(url.trim())) return toast("根拠の URL を入れてください");
    if (await createTask({ title: title.trim(), url: url.trim(), project, goal, state })) onDone();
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
        {S.projects.length ? <Selector label="Project" isLabelHidden size="sm" value={project ?? undefined} onChange={setProject} options={S.projects.map((p) => p.name)} /> : null}
        {S.goals.length ? (
          <Selector
            label="Goal"
            isLabelHidden
            size="sm"
            hasClear
            placeholder="Goal(雑務なら無し)"
            value={goal}
            onChange={setGoal}
            options={S.goals.filter((g) => g.type === "Key Result").map((g) => ({ value: g.key, label: goalLabel(S.goals, g.key), description: g.statement }))}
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
