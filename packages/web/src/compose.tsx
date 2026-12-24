// The Inbox's input: to the Chief of Staff (default), to the agent of the current item, or to an agent at work.
import { Kbd } from "@astryxdesign/core/Kbd";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { ArrowUpIcon } from "@heroicons/react/24/outline";
import { type KeyboardEvent } from "react";
import { useMessageDraft } from "./drafts.ts";
import { ChatClip, Chips } from "./chat-files.tsx";
import { currentItem, later, logLine, S, sayToChiefOfStaff, set, taskById } from "./store.ts";
import { agentOf, stateLabel, openAsk } from "./view.ts";

interface Target {
  id: string;
  label: string;
  sub: string;
  stat: string;
}
function targets(): Target[] {
  const c = currentItem()?.task;
  const xs: Target[] = [{ id: "chief-of-staff", label: "Chief of Staff", sub: "依頼・指示・質問を振り分ける(既定)", stat: "待機中" }];
  if (c) xs.push({ id: c.id, label: `今の件 → ${agentOf(c)}`, sub: c.title, stat: openAsk(c) ? "あなたの答え待ちで停止中" : stateLabel(c.state.name) });
  S.tasks
    .filter((t) => t.state.name === "In Progress" && t.id !== c?.id)
    .forEach((t) => xs.push({ id: t.id, label: agentOf(t), sub: t.title, stat: openAsk(t) ? "あなた待ちで停止中" : stateLabel(t.state.name) }));
  return xs;
}
// 「自動」: a light model answers a simple question on the spot, the Chief of Staff the rest (runner chief-of-staff-quick.ts).
const MODELS = ["自動", "Fable 5.2", "Opus 5.6", "Sonnet 5.6"];

export function Compose({ orgId }: { orgId: string | null }) {
  const draft = useMessageDraft(orgId);
  // Always to the Chief of Staff: it routes a line about a task ("EX-8 に〜と伝えて") to that task's agent.
  const tg = targets()[0]!;
  const toChiefOfStaff = true;

  const submit = () => draft.submit(async () => {
    const body = draft.value.trim();
    const files = S.attached;
    if (!body && !files.length) return false;
    set({ attached: [] });
    const cur = currentItem()?.task;
    if (toChiefOfStaff && !files.length && /^(後回し|あとで|後で)/.test(body) && cur) {
      logLine("you", body);
      return later(cur);
    }
    // shown at once as a bubble; the server saves it (GET /conversation) and the Chief of Staff answers there
    const sent = await sayToChiefOfStaff(body, files);
    if (!sent && S.org?.id === orgId) set({ attached: [...files, ...S.attached] });
    return sent;
  });
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // ⌘↵ sends, as in the other fields; a plain Enter breaks the line
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) e.preventDefault(), void submit();
  };

  return (
    <VStack gap={2}>
      <Chips />
      <TextArea
        label="メッセージ"
        isLabelHidden
        rows={2}
        isDisabled={orgId === null}
        value={draft.value}
        onChange={draft.update}
        {...({ onKeyDown } as object)}
        placeholder={toChiefOfStaff ? "指示、「EX-8 どうなってる?」、「後回し」(Enter で改行、⌘+Enter で送信)" : `${tg.sub} の担当に直接伝える`}
      />
      <HStack gap={2} vAlign="center">
        <ChatClip />
        <StackItem size="fill"><Text type="supporting" color="secondary">{tg.stat}</Text></StackItem>
        <HStack gap={1} vAlign="center" {...({ "data-testid": "send-hint" } as object)}>
          <Kbd keys="mod+enter" />
          <Text type="supporting" color="secondary">で送信(Enter は改行)</Text>
        </HStack>
        {toChiefOfStaff ? (
          <Selector label="Chief of Staff のモデル" isLabelHidden size="sm" variant="ghost" value={S.model} onChange={(m) => m && set({ model: m })} options={MODELS} />
        ) : (
          <Text type="supporting" color="secondary">{agentOf(taskById(tg.id)!)}</Text>
        )}
        <IconButton variant="primary" size="sm" label="送る" icon={<Icon icon={ArrowUpIcon} size="sm" />} onClick={() => void submit()} />
      </HStack>
    </VStack>
  );
}
