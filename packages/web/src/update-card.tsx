// One update of an initiative: health, text, and what changed since the one before.
import type { InitiativeChange, InitiativeHealth, InitiativeUpdate } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Card } from "@astryxdesign/core/Card";
import { Link } from "@astryxdesign/core/Link";
import { Markdown } from "@astryxdesign/core/Markdown";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { HEALTH_LABEL, HEALTH_VARIANT, findInitiative, initiativeName } from "./initiative-model.ts";
import { OrgMark } from "./org-mark.tsx";
import { openInitiative, S } from "./store.ts";
import { mdhm } from "./view.ts";

export const HealthBadge = ({ health }: { health: InitiativeHealth | null }) =>
  health ? <Badge variant={HEALTH_VARIANT[health]} label={HEALTH_LABEL[health]} /> : <Badge variant="neutral" label="更新なし" />;

/** Said next to an imported initiative's health: it is not the source's own word. */
export const BOARD_HEALTH_NOTE = "swarm-board の作業から見た健康度";

const FIELD: Record<InitiativeChange["field"], string> = { status: "Status", owner: "Owner", targetDate: "Target date" };

export function UpdateCard({ u, named = false }: { u: InitiativeUpdate; named?: boolean }) {
  const initiative = findInitiative(S.initiatives, u.orgId, u.initiativeKey);
  return (
    <Card padding={3} {...({ "data-testid": "update" } as object)}>
      <VStack gap={1.5}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          {named ? <OrgMark orgId={u.orgId} /> : null}
          <HealthBadge health={u.health} />
          {named ? <Link onClick={() => void openInitiative(u.orgId, u.initiativeKey)}>{initiativeName(S.initiatives, u.orgId, u.initiativeKey)}</Link> : null}
          <Text type="supporting" color="secondary">{`${mdhm(u.createdAt)} · ${u.author.kind === "human" ? "あなた" : "Chief of Staff の下書きを承認"}`}</Text>
          {initiative?.imported ? <Text type="supporting" color="secondary">{BOARD_HEALTH_NOTE}</Text> : null}
        </HStack>
        {u.body ? <Markdown density="compact">{u.body}</Markdown> : null}
        {u.changes.map((c) => (
          <Text key={c.field} type="supporting" color="secondary">{`${FIELD[c.field]}: ${c.from ?? "なし"} → ${c.to ?? "なし"}`}</Text>
        ))}
      </VStack>
    </Card>
  );
}
