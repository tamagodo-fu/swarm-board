// Initiatives, modelled on Linear's: the list as a tree (parents can be changed here), and one initiative's page.
// Imported ones are read-only: their name, owner, parent and target date are kept where they come from.
import { progressOf, subtreeOf, tasksIn } from "@swarm-board/core/initiatives";
import type { Initiative, Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { Markdown } from "@astryxdesign/core/Markdown";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { proportional, Table } from "@astryxdesign/core/Table";
import { Heading, Text } from "@astryxdesign/core/Text";
import * as stylex from "@stylexjs/stylex";
import { useState, type ReactNode } from "react";
import { InitiativeForm, UpdateForm } from "./initiative-form.tsx";
import { initiativeName, refOf, treeRows } from "./initiative-model.ts";
import { OrgMark } from "./org-mark.tsx";
import { loadEvents, openedInitiative, openInitiative, postUpdate, S, saveInitiative, set } from "./store.ts";
import { HealthBadge, UpdateCard } from "./update-card.tsx";
import { stateLabel } from "./view.ts";

const tid = (id: string, extra: Record<string, string> = {}) => ({ "data-testid": id, ...extra }) as object;
const OUTSIDE = "外部で管理";

const styles = stylex.create({ indent: (depth: number) => ({ paddingInlineStart: `calc(${depth} * var(--spacing-5))` }) });

async function openTask(id: string) {
  await loadEvents(id);
  set({ view: "board", boardProj: "", boardInit: "", cur: id });
}

/** The initiatives of its org: a key means another one in another org. */
const besides = (i: Initiative) => S.initiatives.filter((x) => x.orgId === i.orgId);
const tasksOf = (i: Initiative) => tasksIn(i.key, besides(i), S.tasks);
const isOpen = (t: Task) => t.state.name !== "Done";
const percent = ({ done, total }: { done: number; total: number }) => (total ? `${Math.round((done / total) * 100)}%(${done}/${total})` : "—");

/** Its attached projects with work left, and how many tasks that is. */
function active(i: Initiative): string {
  const open = tasksOf(i).filter(isOpen);
  const projects = [...new Set(open.map((t) => t.project).filter((p): p is string => !!p))];
  return open.length ? [projects.join("、"), `${open.length} 件`].filter(Boolean).join(" · ") : "—";
}

function Marks({ i }: { i: Initiative }) {
  return i.missingSince ? <Badge variant="warning" label="取り込み元から消えた" /> : null;
}

const healthCell = (i: Initiative) => (i.imported ? <Text color="secondary">{OUTSIDE}</Text> : <HealthBadge health={i.health} />);

/** Where it can go: anywhere but under itself. */
function ParentMenu({ i }: { i: Initiative }) {
  const under = subtreeOf(i.key, besides(i));
  const move = (parentKey: string | null) => void saveInitiative(i.orgId, i.key, { parentKey });
  const to = besides(i).filter((p) => !under.has(p.key) && p.key !== i.parentKey).map((p) => ({ label: `${p.name} の下へ`, onClick: () => move(p.key) }));
  return <MoreMenu size="sm" label={`${i.name} の親を変更`} items={[...(i.parentKey ? [{ label: "最上位へ", onClick: () => move(null) }] : []), ...to]} {...tid("parent-menu", { "data-key": i.key })} />;
}

function List() {
  const [adding, setAdding] = useState(false);
  const rows = treeRows(S.initiatives).map(({ initiative: i, depth }) => ({ key: refOf(i.orgId, i.key), i, depth }));
  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider padding={4}>
          <HStack gap={3} vAlign="center" hAlign="between">
            <Heading level={1}>Initiatives</Heading>
            <Button size="sm" variant="primary" label="Initiative を作る" onClick={() => setAdding(true)} {...tid("initiative-add")} />
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={4}>
          <VStack gap={3}>
            {adding ? <InitiativeForm initiative={null} onDone={() => setAdding(false)} /> : null}
            {rows.length ? (
              <Table
                data={rows}
                idKey="key"
                density="compact"
                columns={[
                  {
                    key: "name",
                    header: "名前",
                    width: proportional(4),
                    renderCell: ({ i, depth }) => (
                      <HStack gap={2} vAlign="center" xstyle={styles.indent(depth)} {...tid("initiative-row", { "data-initiative": i.key, "data-depth": String(depth) })}>
                        <OrgMark orgId={i.orgId} />
                        <Link onClick={() => void openInitiative(i.orgId, i.key)}>{i.name}</Link>
                        <Marks i={i} />
                      </HStack>
                    ),
                  },
                  { key: "health", header: "Health", renderCell: ({ i }) => healthCell(i) },
                  { key: "owner", header: "Owner", renderCell: ({ i }) => i.owner ?? "—" },
                  { key: "status", header: "Status", renderCell: ({ i }) => (i.imported ? <Text color="secondary">{OUTSIDE}</Text> : i.status) },
                  { key: "targetDate", header: "Target date", renderCell: ({ i }) => i.targetDate ?? "—" },
                  { key: "progress", header: "Progress", renderCell: ({ i }) => percent(progressOf(tasksOf(i))) },
                  { key: "active", header: "進行中", renderCell: ({ i }) => active(i) },
                  { key: "parent", header: "", renderCell: ({ i }) => (i.imported ? null : <ParentMenu i={i} />) },
                ]}
              />
            ) : (
              <Text color="secondary">Initiative はまだありません。ここか sb initiatives create で作れます。</Text>
            )}
          </VStack>
        </LayoutContent>
      }
    />
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <VStack gap={2}>
    <Heading level={2}>{title}</Heading>
    {children}
  </VStack>
);

function Work({ i }: { i: Initiative }) {
  const tasks = tasksOf(i);
  const names = [...new Set([...i.projects, ...tasks.map((t) => t.project ?? "")])].sort();
  if (!names.length) return <Text color="secondary">紐づく Project もタスクもありません</Text>;
  return (
    <VStack gap={2}>
      {names.map((project) => {
        const own = tasks.filter((t) => (t.project ?? "") === project);
        return (
          <Card key={project} padding={3}>
            <VStack gap={1}>
              <HStack gap={2} vAlign="center">
                <Text weight="semibold">{project || "Project なし"}</Text>
                <Text type="supporting" color="secondary">{percent(progressOf(own))}</Text>
              </HStack>
              {own.map((t) => (
                <HStack key={t.id} gap={2} vAlign="center">
                  <Badge label={stateLabel(t.state.name)} />
                  <Link onClick={() => void openTask(t.id)}>{`${t.identifier} ${t.title}`}</Link>
                </HStack>
              ))}
            </VStack>
          </Card>
        );
      })}
    </VStack>
  );
}

function Page({ i }: { i: Initiative }) {
  const [editing, setEditing] = useState(false);
  const [posting, setPosting] = useState(false);
  const item = (label: string, v: ReactNode) => <MetadataListItem label={label}>{v}</MetadataListItem>;
  const [latest, ...older] = S.history;
  return (
    <Layout
      height="fill"
      contentWidth={860}
      header={
        <LayoutHeader hasDivider padding={4}>
          <HStack gap={3} vAlign="center" hAlign="between">
            <HStack gap={3} vAlign="center">
              <Link onClick={() => set({ initiative: null, history: [] })}>Initiatives</Link>
              <OrgMark orgId={i.orgId} />
              <Heading level={1}>{i.name}</Heading>
              <Marks i={i} />
            </HStack>
            <HStack gap={2}>
              {i.imported ? null : <Button size="sm" label="編集" onClick={() => setEditing(true)} {...tid("initiative-edit")} />}
              <Button size="sm" variant="primary" label="更新を書く" onClick={() => setPosting(true)} {...tid("update-add")} />
            </HStack>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={4}>
          <VStack gap={5} {...tid("initiative-page")}>
            {editing ? <InitiativeForm initiative={i} onDone={() => setEditing(false)} /> : null}
            <MetadataList label={{ position: "start", width: "9rem" }}>
              {item("Health", healthCell(i))}
              {item("Owner", i.owner ?? "—")}
              {item("Status", i.imported ? OUTSIDE : i.status)}
              {item("Target date", i.targetDate ?? "—")}
              {item("Parent", i.parentKey ? <Link onClick={() => void openInitiative(i.orgId, i.parentKey!)}>{initiativeName(S.initiatives, i.orgId, i.parentKey)}</Link> : "—")}
              {item("Projects", i.projects.join("、") || "—")}
              {item("Progress", percent(progressOf(tasksOf(i))))}
            </MetadataList>
            {i.description ? <Markdown density="compact">{i.description}</Markdown> : null}
            <Section title="最新の更新">
              {posting ? (
                <Card padding={3}>
                  <UpdateForm submitLabel="投稿" onSubmit={(input) => postUpdate(i, input)} onCancel={() => setPosting(false)} />
                </Card>
              ) : null}
              {latest ? <UpdateCard u={latest} /> : <Text color="secondary">更新はまだありません</Text>}
            </Section>
            {older.length ? (
              <Section title="これまでの更新">
                {older.map((u) => <UpdateCard key={u.id} u={u} />)}
              </Section>
            ) : null}
            <Section title="Projects とタスク">
              <Work i={i} />
            </Section>
          </VStack>
        </LayoutContent>
      }
    />
  );
}

export function InitiativesView() {
  const open = openedInitiative();
  return open ? <Page key={S.initiative} i={open} /> : <List />;
}
