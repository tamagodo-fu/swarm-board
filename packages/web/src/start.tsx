// Whether a task you moved on has started, or where it waits to (the runner's line), and 今すぐ進める.
// Shown under your decision in the Inbox chat and in the task's peek; it follows the live updates.
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { S, startNow, taskById } from "./store.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;
/** The runner's mark for the head of its line (cli NOW_LABEL). */
const NOW_LABEL = "今すぐ";

/** `offer`: "always" in the peek; "haste" under a go whose comment asked for haste (one click, never on its own). */
export function StartNote({ id, offer }: { id: string; offer: "always" | "haste" | "never" }) {
  const row = S.starts[id];
  const t = taskById(id);
  if (!row || !t) return null;
  const started = row.status.kind === "started";
  const canNow = (row.status.kind === "waiting" || row.status.kind === "pending") && !t.labels.includes(NOW_LABEL);
  return (
    <HStack gap={2} vAlign="center" wrap="wrap" {...tid("start-line")}>
      <StatusDot variant={started ? "success" : "warning"} label={started ? "起動済み" : "起動待ち"} />
      <Text type="supporting" color="secondary">{row.line}</Text>
      {canNow && offer === "haste" ? <Text type="supporting">急ぎの言葉がありました。</Text> : null}
      {canNow && offer !== "never" ? (
        <Button size="sm" variant={offer === "haste" ? "primary" : "secondary"} label="今すぐ進める" tooltip="「今すぐ」を付けて Urgent にし、次の確認で最初に起動します" onClick={() => void startNow(t)} {...tid("start-now")} />
      ) : null}
    </HStack>
  );
}
