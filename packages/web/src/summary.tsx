// Summary: completed count, FB rate, decision rules and per-project counts for the last 7 days.
import { Card } from "@astryxdesign/core/Card";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { Grid } from "@astryxdesign/core/Grid";
import { VStack } from "@astryxdesign/core/Stack";
import { Table } from "@astryxdesign/core/Table";
import { Heading, Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";
import { S } from "./store.ts";
import { goalLabel, md } from "./view.ts";

function Stat({ value, label, testid }: { value: ReactNode; label: string; testid: string }) {
  return (
    <Card padding={4}>
      <VStack gap={1}>
        <Text type="display-3" hasTabularNumbers {...({ "data-testid": testid } as object)}>{value}</Text>
        <Text type="supporting" color="secondary">{label}</Text>
      </VStack>
    </Card>
  );
}

export function SummaryView() {
  const s = S.summary;
  if (!s) return null;
  const rate = s.feedbackRate === null ? "—" : `${Math.round(s.feedbackRate * 100)}%`;
  return (
    <Layout
      height="fill"
      header={<LayoutHeader hasDivider padding={4}><Heading level={1}>Summary · {md(s.from)}〜{md(s.to)}</Heading></LayoutHeader>}
      content={
        <LayoutContent padding={4}>
          <VStack gap={4}>
            <Grid columns={4} gap={3}>
              <Stat testid="stat-done" value={s.done} label={`完了(うち FB なしで一発 ${s.doneWithoutFeedback})`} />
              <Stat testid="stat-fb" value={rate} label="FB で直させた割合" />
              <Stat testid="stat-rules" value={s.handoffs} label="判断履歴から作った判断ルール(agent が判断の場面で引く)" />
              <Stat testid="stat-waiting" value={S.org?.waiting ?? 0} label="今あなたを待っているもの" />
            </Grid>
            <Table
              data={s.projects}
              idKey="project"
              density="compact"
              columns={[
                { key: "project", header: "Project" },
                { key: "goals", header: "Goal", renderCell: (p) => (p.goals.length ? p.goals.map((g) => goalLabel(S.goals, g)).join("、") : "未設定") },
                { key: "triage", header: "Triage", align: "end" },
                { key: "inProgress", header: "In Progress", align: "end" },
                { key: "inReview", header: "In Review", align: "end" },
                { key: "done", header: "Done", align: "end" },
              ]}
            />
            <Text type="supporting" color="secondary">あなたが定義と FB にかけた時間は、まだ計測していません。</Text>
          </VStack>
        </LayoutContent>
      }
    />
  );
}
