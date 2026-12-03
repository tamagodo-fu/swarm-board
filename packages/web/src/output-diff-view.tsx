import * as stylex from "@stylexjs/stylex";
import { Button } from "@astryxdesign/core/Button";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useState } from "react";
import type { DiffLine } from "./output-diff.ts";

const styles = stylex.create({
  line: { display: "flex", gap: "8px", borderRadius: "var(--radius-element)", paddingInline: "6px" },
  added: { backgroundColor: "var(--color-success-muted)" },
  removed: { backgroundColor: "var(--color-error-muted)", textDecorationLine: "line-through" },
  mark: { flexShrink: 0, width: "1.5em", fontWeight: 600 },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: 0 },
});

const MARK = { added: "＋ 足した", removed: "－ 消した", same: "" } as const;

/** What changed since the previous submission, line by line; the mark and the words say it too, not the color alone. */
export function OutputDiff({ lines, onFull }: { lines: DiffLine[]; onFull: () => void }) {
  const [isSame, setSame] = useState(false);
  const added = lines.filter((l) => l.kind === "added").length;
  const removed = lines.filter((l) => l.kind === "removed").length;
  const shown = isSame ? lines : lines.filter((l) => l.kind !== "same");
  return (
    <VStack gap={1} {...({ "data-testid": "output-diff" } as object)}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text type="supporting" color="secondary">{`前回の提出から: 足した ${added} 行・消した ${removed} 行`}</Text>
        <Button size="sm" variant="ghost" label={isSame ? "変えていない行を隠す" : "変えていない行も見る"} onClick={() => setSame(!isSame)} />
        <Button size="sm" variant="ghost" label="全文を読む" onClick={onFull} />
      </HStack>
      {shown.map((l, i) => (
        <div key={i} {...stylex.props(styles.line, l.kind === "added" && styles.added, l.kind === "removed" && styles.removed)} data-diff={l.kind}>
          <span {...stylex.props(styles.mark)} aria-label={MARK[l.kind] || undefined}>{l.kind === "added" ? "＋" : l.kind === "removed" ? "－" : ""}</span>
          <span {...stylex.props(styles.text)}>{l.text || " "}</span>
        </div>
      ))}
    </VStack>
  );
}
