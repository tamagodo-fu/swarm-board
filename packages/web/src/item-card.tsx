// The decision on one item. What you decide comes first and large; what led to it is folded; the comment and
// the buttons stay at the bottom of the screen however long the card is.
import type { InboxItem, Task } from "@swarm-board/core/types";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { ActionBar } from "./actions.tsx";
import { artifactsOf } from "./artifacts.tsx";
import { Background } from "./background.tsx";
import { Attachments, FileDrop } from "./files.tsx";
import { AskCard, DefinitionList, KindBadge, OutputCard } from "./detail.tsx";
import { OrgMark } from "./org-mark.tsx";
import { leadOf } from "./review-model.ts";
import { keyedItem, loadEvents, S, set } from "./store.ts";
import { agentOf, approachesOf, kindOf, openAsk } from "./view.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;

/** The whole of a task (properties, full text, history) is the board's peek. */
export async function openInBoard(id: string): Promise<void> {
  await loadEvents(id);
  set({ view: "board", boardProj: "", cur: id });
}

/** How the task is worked (explore, …), in a color no state uses. */
export function ApproachTags({ t }: { t: Task }) {
  return approachesOf(t).map((a) => <Token key={a} size="sm" color="purple" label={a} {...tid("approach")} />);
}

/** Which task this is: its ID, project and how it is worked small, its title large. */
export function CardTitle({ t }: { t: Task }) {
  return (
    <VStack gap={1} hAlign="start">
      <HStack gap={1.5} vAlign="center">
        <OrgMark orgId={t.orgId} />
        <Link type="supporting" color="secondary" onClick={() => void openInBoard(t.id)} {...tid("ref")}>{`${t.identifier}${t.project ? ` · ${t.project}` : ""}`}</Link>
        <ApproachTags t={t} />
      </HStack>
      <Heading level={2}>{t.title}</Heading>
    </VStack>
  );
}

function ask(i: InboxItem): string {
  const t = i.task;
  const ag = agentOf(t);
  if (i.stale) return `納品前レビューが 72 時間を超えました · 進めるか、止めるか${t.output?.send ? (t.sendsOnApproval === false ? "(進めても送りません)" : "(進めると下の送信をします)") : ""}`;
  if (i.kind === "review") {
    if (!t.output) return "output はありません。このまま完了にしてよいか";
    if (t.output.send) return `${ag} の output ができました · ${t.sendsOnApproval === false ? "承認しても送りません。下の送信は自分でします" : "承認すると agent が下の送信をします"}`;
    return `${ag} の output ができました · ${t.output.to ? "外に出してよいか" : "これで完了にしてよいか"}`;
  }
  return t.definition ? `${ag} が定義を下書きしました · この定義で進めてよいか` : "定義の案はまだありません";
}

/** What there is to decide, in the strongest type of the card. */
function Decision({ i }: { i: InboxItem }) {
  const t = i.task;
  if (openAsk(t)) return <AskCard t={t} />;
  const point = i.kind === "review" ? (t.output ? leadOf(t.output.body).lead : "") : (t.definition?.outcome ?? "");
  return (
    <Card variant="blue" padding={3} {...tid("decision")}>
      <VStack gap={1}>
        <Text type="supporting" color="secondary">{ask(i)}</Text>
        {i.kind === "review" && t.output?.to ? <Text display="block" weight="semibold">{`宛先: ${t.output.to}`}</Text> : null}
        {i.kind === "review" && t.output?.send ? <Text display="block" weight="semibold">{`${t.sendsOnApproval === false ? "自分で送る" : "承認すると送る"}: ${t.output.send}`}</Text> : null}
        {point ? <Text display="block" size="lg" weight="semibold" textWrap="pretty">{point}</Text> : null}
      </VStack>
    </Card>
  );
}

function Material({ i }: { i: InboxItem }) {
  const t = i.task;
  if (openAsk(t)) return null;
  if (i.kind === "definition") return t.definition ? <DefinitionList t={t} isBrief /> : null;
  if (!t.output || (!leadOf(t.output.body).rest && !artifactsOf(t).length)) return null;
  return <OutputCard t={t} isBrief />;
}

/** In the one-at-a-time flow, and under the Chief of Staff's line that talks about it. */
export function ItemCard({ i, inChat = false }: { i: InboxItem; inChat?: boolean }) {
  const t = i.task;
  const k = kindOf(t);
  return (
    <FileDrop t={t}>
    <Card padding={4} elevation="low" {...tid(inChat ? "chat-card" : "current")}>
      <VStack gap={3}>
        <HStack hAlign="between" vAlign="center">
          <Text type="supporting" color="secondary" {...(inChat ? {} : tid("remaining"))}>{inChat ? "Chief of Staff · あなたの判断待ち" : `Chief of Staff · あと ${S.inbox.length} 件`}</Text>
          {k ? <KindBadge k={k} /> : null}
        </HStack>
        <CardTitle t={t} />
        <Decision i={i} />
        <Material i={i} />
        <Background t={t} />
        <Attachments t={t} />
        <ActionBar
          key={`${t.id}-${i.kind}`}
          t={t}
          withLater
          isDocked
          isStale={i.stale}
          keys={i === keyedItem()}
          end={<Button variant="ghost" size="sm" label="経緯を開く" onClick={() => void openInBoard(t.id)} />}
        />
      </VStack>
    </Card>
    </FileDrop>
  );
}
