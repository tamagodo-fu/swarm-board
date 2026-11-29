// Why the task exists: the task it was split from, what was written when it was filed, and its sources.
// Folded to one line; open it when the decision needs it.
import type { Attachment, Task } from "@swarm-board/core/types";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { LinkedText } from "./linked-text.tsx";
import { linkLabel } from "./review-model.ts";
import { S, showCard } from "./store.ts";
import { mdhm, safeUrl } from "./view.ts";

/** The line the intake writes first: "🔍 検知元: <source> / <ISO time>". */
const DETECTED = /^🔍 検知元: (.+?) \/ (\S+)/m;
const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)/g;

/** A title that is only the URL says nothing more than the service's name. */
const sourceName = (a: Attachment) => (a.title && !/^https?:\/\//.test(a.title) ? a.title : linkLabel(a.url));

export function Background({ t }: { t: Task }) {
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
  const text = (t.description || parent?.description || "").trim();
  const sources = t.attachments.length ? t.attachments : parent?.attachments ?? [];
  // a source already linked in the text is not listed a second time
  const listed = sources.filter((a) => !text.includes(a.url));
  if (!text && !sources.length && !parent) return <Text type="supporting" color="secondary">起票の時に背景が書かれていません。</Text>;
  const detected = DETECTED.exec(text);
  const summary = [
    "背景",
    parent ? `${parent.identifier} を分けた 1 つ` : "",
    detected ? `${detected[1]} で検知${Number.isNaN(Date.parse(detected[2]!)) ? "" : ` ${mdhm(detected[2]!)}`}` : "",
    sources.length ? `出典 ${sources.length} 件` : "",
  ].filter(Boolean).join(" · ");
  return (
    <VStack {...({ "data-testid": "background" } as object)}>
      <Collapsible defaultIsOpen={false} chevronPosition="start" trigger={<Text type="supporting" color="secondary">{summary}</Text>}>
        <VStack gap={2}>
          {parent ? (
            <Text>
              <Link onClick={() => void showCard(parent.id)}>{`${parent.identifier} ${parent.title}`}</Link> を分けた 1 つです。
            </Text>
          ) : null}
          {text.split(/\n+/).filter(Boolean).map((line, i) => (
            <Text key={i} display="block" color="secondary" textWrap="pretty" wordBreak="break-word">
              <LinkedText text={line.replace(ISO, (s) => mdhm(s))} isShort />
            </Text>
          ))}
          {listed.length ? (
            <HStack gap={2} wrap="wrap">
              <Text type="supporting" color="secondary">出典</Text>
              {listed.map((a) => <Link key={a.url} href={safeUrl(a.url)} target="_blank" rel="noopener">{sourceName(a)}</Link>)}
            </HStack>
          ) : null}
        </VStack>
      </Collapsible>
    </VStack>
  );
}
