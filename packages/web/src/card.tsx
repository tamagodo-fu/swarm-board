// A board card, dense like Linear: ID · priority · due / title (2 lines) / initiative and agent.
import type { Task } from "@swarm-board/core/types";
import { Card } from "@astryxdesign/core/Card";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import * as stylex from "@stylexjs/stylex";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { dotStyles, PriorityIcon } from "./icons.tsx";
import { StateMenu } from "./state-menu.tsx";
import { TaskId } from "./org-mark.tsx";
import { S } from "./store.ts";
import { initiativesOf } from "@swarm-board/core/initiatives";
import { agentOf, colOf, openAsk, resumeLabel, waitLabel } from "./view.ts";

const AGENT_COLOR: Record<string, "orange" | "teal" | "purple"> = { "claude-code": "orange", claude: "orange", codex: "teal", grok: "purple" };

const styles = stylex.create({
  card: { cursor: "grab", userSelect: "none", touchAction: "manipulation" },
  carried: { opacity: 0.4 },
});

/** The one signal worth a dot on the first line. */
function Signal({ t }: { t: Task }) {
  const ask = openAsk(t);
  if (colOf(t) === "doing" && ask) return <StatusDot variant="warning" xstyle={dotStyles.yourTurn} label={`あなた待ち: ${ask.kind === "permission" ? "許可の依頼" : "質問"}`} tooltip={`あなた待ち: ${ask.kind === "permission" ? "許可の依頼" : "質問"}`} />;
  if (colOf(t) === "doing" && !t.lease) return <StatusDot variant="error" label="確保が切れた" tooltip="確保が切れた(runner が回す)" />;
  if (colOf(t) === "doing") return <StatusDot variant="warning" xstyle={dotStyles.working} label="In Progress" isPulsing />;
  if (t.landing) return <StatusDot variant="accent" label="送信中" tooltip="承認済み。送信中" />;
  return null;
}

export function CardBody({ t, menu }: { t: Task; menu?: ReactNode }) {
  const initiative = initiativesOf(t, S.initiatives)[0];
  return (
    <VStack gap={1.5}>
      <HStack gap={1.5} vAlign="center">
        <TaskId t={t} />
        <Signal t={t} />
        <StackItem size="fill" />
        {t.dueDate ? <Text type="supporting" color="secondary" hasTabularNumbers>{t.dueDate.slice(5).replace("-", "/")}</Text> : null}
        {waitLabel(t) ? <Text type="supporting" color="secondary" hasTabularNumbers>{waitLabel(t)}</Text> : null}
        {t.resumeOn ? <Text type="supporting" color="secondary" hasTabularNumbers>{resumeLabel(t)}</Text> : null}
        <PriorityIcon priority={t.priority} />
      </HStack>
      <Text weight="medium" maxLines={2} hasTruncateTooltip={false} {...({ "data-testid": "card-title" } as object)}>{t.title}</Text>
      <HStack gap={1} wrap="wrap">
        {initiative ? <Token size="sm" label={`◎ ${initiative.name}`} /> : <Token size="sm" color="gray" label="No Initiative" />}
        {t.delegate || t.lease ? <Token size="sm" color={AGENT_COLOR[agentOf(t)] ?? "default"} label={agentOf(t)} /> : null}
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
