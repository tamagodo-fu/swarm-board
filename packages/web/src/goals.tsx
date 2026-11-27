// Goals: read-only copy of the OKR yaml. Objective → Key Result → team Key Result, with the tasks under each.
import type { Goal } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Card } from "@astryxdesign/core/Card";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { loadEvents, S, set } from "./store.ts";
import { goalId, goalTeam, mdhm } from "./view.ts";

const tasksOf = (key: string) => S.tasks.filter((t) => t.goal === key && t.state.name !== "Canceled");
const name = (g: Goal, rootTeam: string) => (goalTeam(g.key) === rootTeam ? goalId(g.key) : `${goalTeam(g.key)} / ${goalId(g.key)}`);

async function openTask(id: string) {
  await loadEvents(id);
  set({ view: "board", cur: id });
}

function TaskLinks({ k }: { k: string }) {
  const ts = tasksOf(k);
  if (!ts.length) return null;
  return (
    <VStack gap={0.5}>
      {ts.map((t) => <Link key={t.id} onClick={() => void openTask(t.id)}>{`${t.identifier} ${t.title}`}</Link>)}
    </VStack>
  );
}

function GoalLine({ g, rootTeam, extra }: { g: Goal; rootTeam: string; extra?: string }) {
  return (
    <HStack gap={2} vAlign="center" wrap="wrap">
      <Badge variant={g.type === "Objective" ? "purple" : "blue"} label={g.type} />
      {g.kind ? <Badge label={g.kind} /> : null}
      <Text weight="semibold">{name(g, rootTeam)}</Text>
      <Text>{g.statement}</Text>
      {extra ? <Text type="supporting" color="secondary">{extra}</Text> : null}
    </HStack>
  );
}

export function GoalsView() {
  const goals = S.goals;
  const shown = new Set<string>();
  const objs = goals.filter((g) => g.type === "Objective" && !g.parentKey);
  const rootTeam = objs[0] ? goalTeam(objs[0].key) : "";
  const child = (c: Goal) => (shown.add(c.key), (
    <VStack key={c.key} gap={1} paddingInlineStart={4} {...({ "data-goal": c.key } as object)}>
      <GoalLine g={c} rootTeam={rootTeam} />
      <TaskLinks k={c.key} />
    </VStack>
  ));
  const kr = (g: Goal) => (shown.add(g.key), (
    <VStack key={g.key} gap={1.5} paddingInlineStart={4} {...({ "data-goal": g.key } as object)}>
      <GoalLine g={g} rootTeam={rootTeam} extra={g.milestone ? `2027-03: ${g.milestone}` : undefined} />
      {tasksOf(g.key).length ? <TaskLinks k={g.key} /> : <Text type="supporting" color="secondary">紐づくタスクなし</Text>}
      {goals.filter((x) => x.parentKey === g.key && x.type === "Key Result").map(child)}
    </VStack>
  ));
  const obj = (o: Goal) => (shown.add(o.key), (
    <Card key={o.key} padding={4}>
      <VStack gap={3} {...({ "data-goal": o.key } as object)}>
        <GoalLine g={o} rootTeam={rootTeam} />
        {goals.filter((x) => x.parentKey === o.key && x.type === "Objective").map(child)}
        {goals.filter((k) => k.objectiveKey === o.key && k.type === "Key Result" && (!k.parentKey || k.parentKey === o.key)).map(kr)}
      </VStack>
    </Card>
  ));
  const tree = objs.map(obj);
  const rest = goals.filter((g) => !shown.has(g.key));
  const synced = goals.reduce((a, g) => (g.syncedAt > a ? g.syncedAt : a), "");
  const sources = [...new Set(goals.map((g) => `${g.source}${g.version ? ` v${g.version}` : ""}`))].join("・");
  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider padding={4}>
          <HStack gap={3} vAlign="center" hAlign="between">
            <Heading level={1}>Goals</Heading>
            {goals.length ? <Text type="supporting" color="secondary">読み取りのみ · {sources} を {mdhm(synced)} に同期</Text> : null}
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={4}>
          {goals.length ? (
            <VStack gap={4}>
              {tree}
              {rest.length ? (
                <Card padding={4}>
                  <VStack gap={2}>
                    <Text weight="semibold">その他(親が見つからない Goal)</Text>
                    {rest.map(child)}
                  </VStack>
                </Card>
              ) : null}
            </VStack>
          ) : (
            <Text color="secondary">{S.org?.name ?? ""} には Goals の読み込み元が設定されていません(orgs/&lt;org&gt;/tools.json の goals)。この Org のタスクは Goal 未設定のままです。</Text>
          )}
        </LayoutContent>
      }
    />
  );
}
