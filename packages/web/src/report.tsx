// The week's report in the Inbox: every initiative's draft in one card. Approve them all, or correct, approve
// or reject each one.
import { reportWeekOf } from "@swarm-board/core/initiatives";
import type { InitiativeUpdate } from "@swarm-board/core/types";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState } from "react";
import { draftKey, useDraft } from "./drafts.ts";
import { FoldedMarkdown } from "./fold.tsx";
import { UpdateForm } from "./initiative-form.tsx";
import { draftWeeks, findInitiative, initiativeName, type DraftWeek } from "./initiative-model.ts";
import { OrgMark } from "./org-mark.tsx";
import { approveDraft, approveDrafts, openInitiative, rejectDraft, S } from "./store.ts";
import { BOARD_HEALTH_NOTE, HealthBadge } from "./update-card.tsx";

const tid = (id: string, extra: Record<string, string> = {}) => ({ "data-testid": id, ...extra }) as object;

/** The newest report is "this week's" until the next Sunday's is due; older ones go by their week. */
export function reportTitle(week: string, now = Date.now()): string {
  const [, m, d] = week.split("-").map(Number);
  const newest = week >= reportWeekOf(new Date(now - 6 * 86400_000).toISOString()) && !draftWeeks(S.drafts).some((w) => w.week > week);
  return newest ? "今週の weekly report" : `${m}/${d} の週の weekly report`;
}

function Draft({ d }: { d: InitiativeUpdate }) {
  const [editing, setEditing] = useState(false);
  // kept in the browser: leaving the report (a row, a shortcut) does not lose it
  const [comment, setComment] = useDraft(draftKey("reject-reason", d.id));
  const imported = findInitiative(S.initiatives, d.orgId, d.initiativeKey)?.imported;
  return (
    <Card variant="muted" padding={3} {...tid("draft", { "data-initiative": d.initiativeKey })}>
      <VStack gap={2}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <OrgMark orgId={d.orgId} />
          <HealthBadge health={d.health} />
          <Link onClick={() => void openInitiative(d.orgId, d.initiativeKey)}>{initiativeName(S.initiatives, d.orgId, d.initiativeKey)}</Link>
          {imported ? <Text type="supporting" color="secondary">{BOARD_HEALTH_NOTE}</Text> : null}
        </HStack>
        {editing ? (
          <UpdateForm initial={d} submitLabel="直して承認" onSubmit={(input) => approveDraft(d.id, input)} onCancel={() => setEditing(false)} />
        ) : (
          <>
            <FoldedMarkdown text={d.body} />
            <HStack gap={1} hAlign="end" vAlign="center">
              <TextInput label="棄却の理由" isLabelHidden size="sm" width="22rem" placeholder="棄却の理由(任意。次の下書きの規則の改善に使う)" value={comment} onChange={setComment} />
              <Button size="sm" variant="ghost" label="棄却" onClick={() => void rejectDraft(d.id, comment)} {...tid("draft-reject")} />
              <Button size="sm" variant="ghost" label="直す" onClick={() => setEditing(true)} {...tid("draft-edit")} />
              <Button size="sm" label="承認" onClick={() => void approveDraft(d.id)} {...tid("draft-approve")} />
            </HStack>
          </>
        )}
      </VStack>
    </Card>
  );
}

export function ReportCard({ report }: { report: DraftWeek }) {
  return (
    <Card padding={4} elevation="low" {...tid("report", { "data-week": report.week })}>
      <VStack gap={3}>
        <HStack hAlign="between" vAlign="center">
          <Heading level={2}>{`${reportTitle(report.week)} · ${report.drafts.length} 件の下書き`}</Heading>
          <Button size="sm" variant="primary" label="まとめて承認" onClick={() => void approveDrafts(report.drafts.map((d) => d.id))} {...tid("report-approve-all")} />
        </HStack>
        {report.drafts.map((d) => <Draft key={d.id} d={d} />)}
      </VStack>
    </Card>
  );
}
