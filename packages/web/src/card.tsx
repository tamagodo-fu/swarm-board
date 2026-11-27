// A board card, dense like Linear: ID · priority · due / title (2 lines) / goal and agent.
import type { Task } from "@swarm-board/core/types";
import { Card } from "@astryxdesign/core/Card";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import * as stylex from "@stylexjs/stylex";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { StateMenu } from "./state-menu.tsx";
import { S } from "./store.ts";
import { agentOf, colOf, goalLabel, openAsk, PICON, PRIO } from "./view.ts";

const AGENT_COLOR: Record<string, "orange" | "teal" | "purple"> = { "claude-code": "orange", claude: "orange", codex: "teal", grok: "purple" };

const styles = stylex.create({
  card: { cursor: "grab", userSelect: "none", touchAction: "manipulation" },
  carried: { opacity: 0.4 },
});

/** The one signal worth a dot on the first line. */
function Signal({ t }: { t: Task }) {
  const ask = openAsk(t);
  if (colOf(t) === "doing" && ask) return <StatusDot variant="warning" label={`あなた待ち: ${ask.kind === "permission" ? "許可の依頼" : "質問"}`} tooltip={`あなた待ち: ${ask.kind === "permission" ? "許可の依頼" : "質問"}`} />;
  if (colOf(t) === "doing" && !t.lease) return <StatusDot variant="error" label="確保が切れた" tooltip="確保が切れた(runner が回す)" />;
  if (colOf(t) === "doing") return <StatusDot variant="success" label="作業中" isPulsing />;
  if (t.landing) return <StatusDot variant="accent" label="送信中" tooltip="承認済み。送信中" />;
  return null;
}

export function CardBody({ t, menu }: { t: Task; menu?: ReactNode }) {
  const g = t.goal ? S.goals.find((x) => x.key === t.goal) : undefined;
  return (
    <VStack gap={1.5}>
      <HStack gap={1.5} vAlign="center">
        <Text type="supporting" color="secondary" hasTabularNumbers>{t.identifier}</Text>
        <Signal t={t} />
        <StackItem size="fill" />
        {t.dueDate ? <Text type="supporting" color="secondary" hasTabularNumbers>{t.dueDate.slice(5).replace("-", "/")}</Text> : null}
        <Text type="supporting" color={t.priority === 1 ? "accent" : "secondary"} {...({ title: `優先度: ${PRIO[t.priority]}` } as object)}>{PICON[t.priority]}</Text>
      </HStack>
      <Text weight="medium" maxLines={2} hasTruncateTooltip={false} {...({ "data-testid": "card-title" } as object)}>{t.title}</Text>
      <HStack gap={1} wrap="wrap">
        {t.goal ? <Token size="sm" label={`◎ ${goalLabel(S.goals, t.goal)}`} description={g?.statement} /> : <Token size="sm" color="gray" label="No Goal" />}
        {t.delegate || t.lease ? <Token size="sm" color={AGENT_COLOR[agentOf(t)] ?? "default"} label={agentOf(t)} /> : null}
        {t.labels.includes("chore-bundle") ? <Token size="sm" color="yellow" label={`雑務の束 · ${t.children.length} 件`} {...({ "data-testid": "bundle" } as object)} /> : null}
        {menu ? <><StackItem size="fill" />{menu}</> : null}
      </HStack>
    </VStack>
  );
}

/** A click on the card itself, not on its state menu (the menu's popup is outside the card, but React bubbles its clicks here). */
const fromCard = (e: MouseEvent) => (e.currentTarget as HTMLElement).contains(e.target as Node) && !(e.target as HTMLElement).closest("button");

export function BoardCard({ t, isCarried, onPointerDown, onOpen }: { t: Task; isCarried: boolean; onPointerDown: (e: PointerEvent, id: string) => void; onOpen: (id: string) => void }) {
  return (
    <Card
      padding={2}
      variant={S.cur === t.id ? "blue" : "default"}
      xstyle={[styles.card, isCarried && styles.carried]}
      onPointerDown={(e: PointerEvent) => onPointerDown(e, t.id)}
      onClick={(e: MouseEvent) => fromCard(e) && onOpen(t.id)}
      {...({ "data-testid": "card", "data-key": t.identifier, "data-id": t.id } as object)}
    >
      <CardBody t={t} menu={<StateMenu t={t} />} />
    </Card>
  );
}
