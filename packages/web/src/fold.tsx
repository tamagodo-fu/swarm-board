// Long text, folded until you ask for it. The state lives in the component: a card you come back to is folded.
import { Button } from "@astryxdesign/core/Button";
import { Markdown } from "@astryxdesign/core/Markdown";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useLayoutEffect, useRef, useState } from "react";
import { foldMarkdown } from "./review-model.ts";

/** Markdown inside a card: its headings start below the card's title. */
export function FoldedMarkdown({ text }: { text: string }) {
  const [isOpen, setOpen] = useState(false);
  const f = foldMarkdown(text);
  return (
    <VStack gap={2} hAlign="start">
      <Markdown density="compact" headingLevelStart={3}>{isOpen ? text : f.preview}</Markdown>
      {f.isFolded ? <Button size="sm" label={isOpen ? "畳む" : f.hidden ? `続きを開く(残り ${f.hidden} 行)` : "続きを開く"} onClick={() => setOpen(!isOpen)} /> : null}
    </VStack>
  );
}

/** Text cut at two lines, with a way to read all of it when it does not fit. */
export function Clamped({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  const [isCut, setCut] = useState(false);
  const joined = lines.join(" / ");
  useLayoutEffect(() => {
    const el = ref.current?.firstElementChild;
    if (!el || isOpen) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [joined, isOpen]);
  return (
    <VStack gap={1} hAlign="start">
      <VStack ref={ref} data-testid="clamped">
        {isOpen ? (
          <VStack gap={1}>{lines.map((l, i) => <Text key={i} display="block">{lines.length > 1 ? `・${l}` : l}</Text>)}</VStack>
        ) : (
          <Text display="block" maxLines={2} hasTruncateTooltip={false}>{joined}</Text>
        )}
      </VStack>
      {isCut ? <Button size="sm" label={isOpen ? "畳む" : "全文を開く"} onClick={() => setOpen(!isOpen)} /> : null}
    </VStack>
  );
}
