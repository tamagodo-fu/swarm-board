// The Inbox's input: to the secretary (default), to the agent of the current item, or to an agent at work.
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { ArrowUpIcon } from "@heroicons/react/24/outline";
import { useState, type KeyboardEvent } from "react";
import { ChatClip, Chips } from "./chat-files.tsx";
import { currentItem, later, logLine, S, sayToSecretary, set, taskById } from "./store.ts";
import { agentOf, openAsk } from "./view.ts";

interface Target {
  id: string;
  label: string;
  sub: string;
  stat: string;
}
function targets(): Target[] {
  const c = currentItem()?.task;
  const xs: Target[] = [{ id: "sec", label: "Chief of Staff", sub: "依頼・指示・質問を振り分ける(既定)", stat: "待機中" }];
  if (c) xs.push({ id: c.id, label: `今の件 → ${agentOf(c)}`, sub: c.title, stat: openAsk(c) ? "あなたの答え待ちで停止中" : c.state.name === "In Review" ? "レビュー待ち" : "定義の承認待ち" });
  S.tasks
    .filter((t) => t.state.name === "In Progress" && t.id !== c?.id)
    .forEach((t) => xs.push({ id: t.id, label: agentOf(t), sub: t.title, stat: openAsk(t) ? "あなた待ちで停止中" : "作業中" }));
  return xs;
}
const MODELS = ["Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Codex"];

export function Compose() {
  const [v, setV] = useState("");
  // Always to the secretary: it routes a line about a task ("EX-8 に〜と伝えて") to that task's agent.
  const tg = targets()[0]!;
  const toSec = true;

  const submit = async () => {
    const body = v.trim();
    const files = S.attached;
    if (!body && !files.length) return;
    setV("");
    set({ attached: [] });
    const cur = currentItem()?.task;
    if (toSec && !files.length && /^(後回し|あとで|後で)/.test(body) && cur) {
      logLine("you", body);
      return later(cur);
    }
    // shown at once as a bubble; the server saves it (GET /conversation) and the secretary answers there
    await sayToSecretary(body, files);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(), void submit();
  };

  return (
    <VStack gap={2}>
      <Chips />
      <TextInput
        label="メッセージ"
        isLabelHidden
        value={v}
        onChange={setV}
        onKeyDown={onKeyDown}
        placeholder={toSec ? "指示、「EX-8 どうなってる?」、「後回し」" : `${tg.sub} の担当に直接伝える`}
      />
      <HStack gap={2} vAlign="center">
        <ChatClip />
        <StackItem size="fill"><Text type="supporting" color="secondary">{tg.stat}</Text></StackItem>
        {toSec ? (
          <Selector label="Chief of Staff のモデル" isLabelHidden size="sm" variant="ghost" value={S.model} onChange={(m) => m && set({ model: m })} options={MODELS} />
        ) : (
          <Text type="supporting" color="secondary">{agentOf(taskById(tg.id)!)}</Text>
        )}
        <IconButton variant="primary" size="sm" label="送る" icon={<Icon icon={ArrowUpIcon} size="sm" />} onClick={() => void submit()} />
      </HStack>
    </VStack>
  );
}
