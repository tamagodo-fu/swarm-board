// Files you hand the Chief of Staff with a line: the paper clip under the message box, or a drop anywhere on the
// Inbox that is not a task's card (files.tsx takes that one). They wait as chips above the box until sent.
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Link } from "@astryxdesign/core/Link";
import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { DocumentIcon, PaperClipIcon, PhotoIcon, XMarkIcon } from "@heroicons/react/24/outline";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState, type ReactNode } from "react";
import { chatFileUrl, type TaskFileRow } from "./api.ts";
import { acceptable, carriesFiles, DropVeil, isImage, sizeLabel } from "./files.tsx";
import { S, set } from "./store.ts";

const styles = stylex.create({
  drop: { position: "relative", height: "100%" },
  chip: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "var(--color-border, #8884)",
    borderRadius: "var(--radius-element)",
    paddingBlock: "2px",
    paddingInlineStart: "8px",
    paddingInlineEnd: "2px",
  },
});

const tid = (id: string) => ({ "data-testid": id }) as object;

const add = (picked: File[]) => set({ attached: [...S.attached, ...acceptable(picked)] });

/** The files the next line goes with. Nothing while there are none. */
export function Chips() {
  if (!S.attached.length) return null;
  return (
    <HStack gap={2} wrap="wrap">
      {S.attached.map((f, i) => (
        <HStack key={`${f.name}-${i}`} gap={2} vAlign="center" xstyle={styles.chip} {...tid("chat-chip")}>
          <Icon icon={isImage(f.name) ? PhotoIcon : DocumentIcon} size="sm" color="secondary" />
          <Text maxLines={1}>{f.name}</Text>
          <Text type="supporting" color="secondary">{sizeLabel(f.size)}</Text>
          <IconButton variant="ghost" size="sm" label={`「${f.name}」を外す`} icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => set({ attached: S.attached.filter((x) => x !== f) })} />
        </HStack>
      ))}
    </HStack>
  );
}

export function ChatClip() {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        variant="ghost"
        size="sm"
        label="Chief of Staff にファイルを添付"
        tooltip="ファイルを添付(Chief of Staff が読みます · 1 件 50 MB まで)"
        icon={<Icon icon={PaperClipIcon} size="sm" />}
        onClick={() => picker.current?.click()}
      />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        {...tid("chat-file-input")}
        onChange={(e) => {
          const picked = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          add(picked);
        }}
      />
    </>
  );
}

/** Takes files dropped on the Inbox. A task's card inside it takes its own first (and stops them there). */
export function ChatDrop({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(0); // dragenter / dragleave fire for each child: count them
  const [onCard, setOnCard] = useState(false);
  return (
    <div
      {...stylex.props(styles.drop)}
      {...tid("chat-drop")}
      onDragEnter={(e) => carriesFiles(e) && (e.preventDefault(), setOver((n) => n + 1))}
      onDragOver={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        setOnCard(!!(e.target as Element).closest('[data-testid="file-drop"]'));
      }}
      onDragLeave={(e) => carriesFiles(e) && setOver((n) => Math.max(0, n - 1))}
      onDropCapture={() => setOver(0)} // the card stops the drop before it gets back here
      onDrop={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        add([...e.dataTransfer.files]);
      }}
    >
      {children}
      {over > 0 && !onCard ? <DropVeil>ドロップしてチャットに添付</DropVeil> : null}
    </div>
  );
}

/** The files a line of yours went with, under it. Links once the server has them. */
export function LineFiles({ message, files }: { message?: string; files: Array<{ title: string; size: number; name?: TaskFileRow["name"] }> }) {
  return (
    <HStack gap={3} wrap="wrap" hAlign="end">
      {files.map((f, i) => (
        <HStack key={`${f.title}-${i}`} gap={1} vAlign="center" {...tid("chat-file")}>
          <Icon icon={isImage(f.title) ? PhotoIcon : DocumentIcon} size="sm" color="secondary" />
          {message && f.name ? <Link href={chatFileUrl(S.org!.key, message, f.name)} target="_blank" rel="noopener">{f.title}</Link> : <Text>{f.title}</Text>}
          <Text type="supporting" color="secondary">{sizeLabel(f.size)}</Text>
        </HStack>
      ))}
    </HStack>
  );
}
