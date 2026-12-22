// Board (kanban-board) and List: lanes = states, drag = the same operations as the buttons; the peek on the right.
import type { Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Layout, LayoutContent, LayoutHeader, LayoutPanel } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { PlusIcon } from "@heroicons/react/24/outline";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { initiativesOf, tasksIn } from "@swarm-board/core/initiatives";
import { AddForm } from "./add-form.tsx";
import { boardLanes, isCut, LANE_TITLE, listGroups, TOP, type Lane } from "./board-model.ts";
import { BoardCard, CardBody } from "./card.tsx";
import { Detail } from "./detail.tsx";
import { useDrag } from "./drag.ts";
import { PriorityIcon, StatusIcon } from "./icons.tsx";
import { refOf } from "./initiative-model.ts";
import { TaskId } from "./org-mark.tsx";
import { loadEvents, moveTo, S, set, taskById } from "./store.ts";
import { agentOf, colOf, resumeLabel, waitLabel, type Col } from "./view.ts";

const LANE_WIDTH = "15rem";
const PEEK_WIDTH = "36rem";

const styles = stylex.create({
  lanes: { height: "100%", padding: "var(--spacing-3)", overflowX: "auto", overflowY: "hidden" },
  lane: { flexShrink: 0, height: "100%" },
  folded: { flexShrink: 0, height: "100%" },
  floating: { position: "fixed", insetBlockStart: 0, insetInlineStart: 0, pointerEvents: "none", zIndex: 1000, boxShadow: "var(--shadow-high)" },
  floatingAt: (x: number, y: number, width: number) => ({ width, transform: `translate(${x}px, ${y}px)` }),
});

const tid = (id: string, extra: Record<string, string> = {}) => ({ "data-testid": id, ...extra }) as object;

async function openPeek(id: string | null): Promise<void> {
  if (id) await loadEvents(id);
  set({ cur: id });
}

async function drop(id: string, to: Col): Promise<void> {
  const t = taskById(id);
  if (t) await moveTo(t, to);
}

/** A lane's colour while a card is carried: blue under the card. */
function laneVariant(col: Col, from: Col | null, over: Col | null) {
  if (!from || from === col) return "muted" as const;
  return over === col ? ("blue" as const) : ("muted" as const);
}

function LaneHeader({ lane, onAdd }: { lane: Lane; onAdd?: () => void }) {
  return (
    <HStack gap={2} vAlign="center" hAlign="between">
      <HStack gap={2} vAlign="center">
        <StatusIcon col={lane.col} />
        <Text weight="semibold">{lane.title}</Text>
        <Text type="supporting" color="secondary" hasTabularNumbers>{lane.total}</Text>
      </HStack>
      {onAdd ? <IconButton variant="ghost" size="sm" label="タスクを追加" icon={<Icon icon={PlusIcon} size="sm" />} onClick={onAdd} {...tid("add")} /> : null}
    </HStack>
  );
}

/** Which cut states show everything, and the words of the button that switches one. */
function useExpanded() {
  const [expanded, setExpanded] = useState<ReadonlySet<Col>>(new Set());
  const toggle = (col: Col) => setExpanded((was) => new Set(was.has(col) ? [...was].filter((c) => c !== col) : [...was, col]));
  const moreLabel = (l: Lane) => (expanded.has(l.col) ? `直近 ${TOP} 件だけにする` : `さらに表示(残り ${l.total - l.tasks.length} 件)`);
  return { expanded, toggle, moreLabel };
}

function Kanban({ tasks }: { tasks: Task[] }) {
  const { expanded, toggle, moreLabel } = useExpanded();
  const [adding, setAdding] = useState<Col | null>(null);
  const drag = useDrag((id, col) => void drop(id, col as Col));
  const b = boardLanes(tasks, expanded);
  const from = drag.state ? colOf(taskById(drag.state.id)!) : null;
  const carried = drag.state ? taskById(drag.state.id) : undefined;
  return (
    <HStack gap={2} xstyle={styles.lanes}>
      {b.lanes.map((lane) => (
        <Card key={lane.col} variant={laneVariant(lane.col, from, drag.state?.over as Col | null)} padding={0} width={LANE_WIDTH} xstyle={styles.lane} ref={drag.laneRef(lane.col)} {...tid("lane", { "data-col": lane.col })}>
          <Layout
            height="fill"
            header={<LayoutHeader padding={2}><LaneHeader lane={lane} onAdd={lane.col === "define" || lane.col === "backlog" ? () => setAdding(lane.col) : undefined} /></LayoutHeader>}
            content={
              <LayoutContent padding={1.5}>
                <VStack gap={1.5}>
                  {adding === lane.col ? <AddForm state={lane.col === "define" ? "Triage" : "Backlog"} onDone={() => setAdding(null)} /> : null}
                  {lane.tasks.map((t) => <BoardCard key={t.id} t={t} isCarried={drag.state?.id === t.id} onPointerDown={drag.onPointerDown} onOpen={(id) => !drag.justDragged() && void openPeek(id)} />)}
                  {isCut(lane) ? <Button variant="ghost" size="sm" label={moreLabel(lane)} onClick={() => toggle(lane.col)} {...tid("more")} /> : null}
                </VStack>
              </LayoutContent>
            }
          />
        </Card>
      ))}
      <Card variant={laneVariant("archive", from, drag.state?.over as Col | null)} padding={2} xstyle={styles.folded} ref={drag.laneRef("archive")} {...tid("lane", { "data-col": "archive" })}>
        <VStack gap={1} hAlign="center">
          <StatusIcon col="archive" />
          <Text weight="semibold">{LANE_TITLE.archive}</Text>
          <Text type="supporting" color="secondary" hasTabularNumbers {...tid("canceled-count")}>{b.canceled}</Text>
        </VStack>
      </Card>
      {drag.state && carried ? (
        <Card padding={2} xstyle={[styles.floating, styles.floatingAt(drag.state.x, drag.state.y, drag.state.width)]}>
          <CardBody t={carried} />
        </Card>
      ) : null}
    </HStack>
  );
}

function Rows({ tasks }: { tasks: Task[] }) {
  const { expanded, toggle, moreLabel } = useExpanded();
  const groups = listGroups(tasks, expanded);
  return (
    <VStack gap={4} padding={3}>
      {groups.map((g) => (
        <List
          key={g.col}
          density="compact"
          hasDividers
          header={<HStack gap={2} vAlign="center"><StatusIcon col={g.col} /><Text weight="semibold">{g.title}</Text><Text type="supporting" color="secondary">{g.total}</Text></HStack>}
          {...tid("group", { "data-col": g.col })}
        >
          {g.tasks.map((t) => (
            <ListItem
              key={t.id}
              itemKey={t.id}
              isSelected={S.cur === t.id}
              onClick={() => void openPeek(t.id)}
              startContent={<HStack gap={2} vAlign="center"><PriorityIcon priority={t.priority} /><StatusIcon col={g.col} /><TaskId t={t} /></HStack>}
              label={<Text maxLines={1}>{t.title}</Text>}
              endContent={
                <HStack gap={1} vAlign="center">
                  {initiativesOf(t, S.initiatives).slice(0, 1).map((i) => <Token key={i.key} size="sm" label={`◎ ${i.name}`} />)}
                  {t.delegate || t.lease ? <Token size="sm" label={agentOf(t)} /> : null}
                  {t.dueDate ? <Text type="supporting" color="secondary">{t.dueDate.slice(5).replace("-", "/")}</Text> : null}
                  {waitLabel(t) ? <Text type="supporting" color="secondary">{waitLabel(t)}</Text> : null}
                  {t.resumeOn ? <Text type="supporting" color="secondary">{resumeLabel(t)}</Text> : null}
                </HStack>
              }
              {...tid("row", { "data-key": t.identifier })}
            />
          ))}
          {isCut(g) ? <ListItem label={moreLabel(g)} onClick={() => toggle(g.col)} {...tid("more")} /> : null}
        </List>
      ))}
    </VStack>
  );
}

export function BoardView() {
  const inProject = S.tasks.filter((t) => !S.boardProj || t.project === S.boardProj);
  // canceled ones stay: the board counts them in its Archived lane
  const filter = S.initiatives.find((i) => refOf(i.orgId, i.key) === S.boardInit);
  const tasks = filter ? tasksIn(filter.key, S.initiatives.filter((i) => i.orgId === filter.orgId), inProject, { includeCanceled: true }) : inProject;
  const open = S.cur ? taskById(S.cur) : undefined;
  const projects = [...new Set([...S.projects.map((p) => p.name), ...S.tasks.map((t) => t.project).filter((x): x is string => !!x)])].sort();
  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider padding={3}>
          <Toolbar
            label="Board の操作"
            gap={2}
            startContent={<HStack gap={2} vAlign="center"><Heading level={1}>Board</Heading><Badge label={tasks.length} /></HStack>}
            endContent={
              <HStack gap={2} vAlign="center">
                <Selector label="Project" isLabelHidden size="sm" width="14rem" value={S.boardProj || "__all"} onChange={(v) => set({ boardProj: !v || v === "__all" ? "" : v })} options={[{ value: "__all", label: "すべての Project" }, ...projects.map((p) => ({ value: p, label: p }))]} />
                {S.initiatives.length ? (
                  <Selector label="Initiative" isLabelHidden size="sm" width="14rem" value={S.boardInit || "__all"} onChange={(v) => set({ boardInit: !v || v === "__all" ? "" : v })} options={[{ value: "__all", label: "すべての Initiative" }, ...S.initiatives.map((i) => ({ value: refOf(i.orgId, i.key), label: i.name }))]} />
                ) : null}
                <SegmentedControl label="表示" size="sm" value={S.boardLayout} onChange={(v) => set({ boardLayout: v as "board" | "list" })}>
                  <SegmentedControlItem value="board" label="Board" {...tid("layout-board")} />
                  <SegmentedControlItem value="list" label="List" {...tid("layout-list")} />
                </SegmentedControl>
              </HStack>
            }
          />
        </LayoutHeader>
      }
      content={<LayoutContent padding={0} isScrollable={S.boardLayout === "list"}>{S.boardLayout === "board" ? <Kanban tasks={tasks} /> : <Rows tasks={tasks} />}</LayoutContent>}
      end={
        open ? (
          <LayoutPanel hasDivider padding={0} isScrollable={false} width={PEEK_WIDTH} role="complementary" label="タスクの詳細">
            <Detail t={open} onClose={() => void openPeek(null)} onGoto={(id) => void openPeek(id)} />
          </LayoutPanel>
        ) : undefined
      }
    />
  );
}
