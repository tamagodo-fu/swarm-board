// Pulse, modelled on Linear's: every initiative's latest health at a glance, completions over time, and the
// feed of weekly reports, newest first. The week's numbers sit small at the top.
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import type { Pulse } from "./api.ts";
import { healthRows, refOf } from "./initiative-model.ts";
import { OrgMark } from "./org-mark.tsx";
import { openInitiative, S } from "./store.ts";
import { HealthBadge, UpdateCard } from "./update-card.tsx";
import { md } from "./view.ts";

const tid = (id: string, extra: Record<string, string> = {}) => ({ "data-testid": id, ...extra }) as object;

const styles = stylex.create({
  chart: { height: "8rem", alignItems: "flex-end" },
  column: { height: "100%", justifyContent: "flex-end", flex: 1 },
  bar: (share: number) => ({ width: "100%", height: `${share * 5.5}rem`, minHeight: "2px", backgroundColor: "var(--color-accent)", borderRadius: "var(--radius-inner)" }),
});

function Stat({ value, label, testid }: { value: ReactNode; label: string; testid: string }) {
  return (
    <HStack gap={1} vAlign="center">
      <Text weight="semibold" hasTabularNumbers {...tid(testid)}>{value}</Text>
      <Text type="supporting" color="secondary">{label}</Text>
    </HStack>
  );
}

function Health() {
  const rows = healthRows(S.initiatives);
  return (
    <Card padding={3}>
      <VStack gap={1.5}>
        <Text type="label" color="secondary">最新の健康度(週次の報告から。灰色は 2 週間以上更新なし)</Text>
        {rows.length ? null : <Text color="secondary">進行中の Initiative はありません</Text>}
        {rows.map(({ initiative: i, health }) => (
          <HStack key={refOf(i.orgId, i.key)} gap={2} vAlign="center" {...tid("health-row", { "data-initiative": i.key })}>
            <OrgMark orgId={i.orgId} />
            <HealthBadge health={health} />
            <Link onClick={() => void openInitiative(i.orgId, i.key)}>{i.name}</Link>
            {i.latestUpdate ? <Text type="supporting" color="secondary">{md(i.latestUpdate.createdAt)}</Text> : null}
          </HStack>
        ))}
      </VStack>
    </Card>
  );
}

function Completions({ weeks }: { weeks: Pulse["completions"] }) {
  const max = Math.max(1, ...weeks.map((w) => w.done));
  return (
    <Card padding={3}>
      <VStack gap={2}>
        <Text type="label" color="secondary">完了の推移(7 日ごと)</Text>
        <HStack gap={2} xstyle={styles.chart} role="img" aria-label={`7 日ごとの完了件数: ${weeks.map((w) => w.done).join("、")}`} {...tid("completions")}>
          {weeks.map((w) => (
            <VStack key={w.from} gap={0.5} hAlign="center" xstyle={styles.column}>
              <Text type="supporting" hasTabularNumbers>{w.done}</Text>
              <div {...stylex.props(styles.bar(w.done / max))} />
              <Text type="supporting" color="secondary">{md(w.from)}</Text>
            </VStack>
          ))}
        </HStack>
      </VStack>
    </Card>
  );
}

export function PulseView() {
  const p = S.pulse;
  if (!p) return null;
  const rate = p.feedbackRate === null ? "—" : `${Math.round(p.feedbackRate * 100)}%`;
  return (
    <Layout
      height="fill"
      header={
        <LayoutHeader hasDivider padding={4}>
          <HStack gap={4} vAlign="center" hAlign="between" wrap="wrap">
            <Heading level={1}>Pulse</Heading>
            <HStack gap={4} wrap="wrap">
              <Stat testid="stat-done" value={p.done} label={`完了(${md(p.from)}〜、うち FB なし ${p.doneWithoutFeedback})`} />
              <Stat testid="stat-fb" value={rate} label="FB で直させた割合" />
              <Stat testid="stat-rules" value={p.handoffs} label="判断ルール" />
              <Stat testid="stat-waiting" value={S.org?.waiting ?? 0} label="あなた待ち" />
            </HStack>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={4}>
          <VStack gap={4}>
            <Grid columns={2} gap={3}>
              <Health />
              <Completions weeks={p.completions} />
            </Grid>
            <VStack gap={2}>
              <Heading level={2}>週次の報告</Heading>
              {p.updates.length ? p.updates.map((u) => <UpdateCard key={u.id} u={u} named />) : <Text color="secondary">承認した更新はまだありません。月曜に Chief of Staff が下書きし、Inbox で承認するとここに並びます。</Text>}
            </VStack>
          </VStack>
        </LayoutContent>
      }
    />
  );
}
