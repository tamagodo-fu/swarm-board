// Files you attach to a task (a spreadsheet, a deck, a screenshot) for its agent to work from, the way an issue
// tracker does it: a paper clip next to the comment box, a drop anywhere on the task, and a short list of the
// attached files. The list, the clip and the drop share one record per task, so each shows the others' changes.
import type { Task } from "@swarm-board/core/types";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Link } from "@astryxdesign/core/Link";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { DocumentIcon, PaperClipIcon, PhotoIcon, XMarkIcon } from "@heroicons/react/24/outline";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from "react";
import { api, fileUrl, type TaskFileRow } from "./api.ts";
import { fail, toast } from "./store.ts";

/** The server's limit (cli TASK_FILE_MAX_BYTES), checked here first so a large file is not sent for nothing. */
const MAX_BYTES = 50 * 1024 * 1024;

// ---- one record per task: its files, and the names still being sent ----
interface Held {
  files: TaskFileRow[] | null;
  sending: string[];
}
const held = new Map<string, Held>();
const listeners = new Set<() => void>();
const EMPTY: Held = { files: null, sending: [] };
const put = (id: string, patch: Partial<Held>) => {
  held.set(id, { ...(held.get(id) ?? EMPTY), ...patch });
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

const load = (id: string) => api.files(id).then((files) => put(id, { files }), fail);

function useFiles(id: string): Held {
  const h = useSyncExternalStore(subscribe, () => held.get(id) ?? EMPTY);
  useEffect(() => void load(id), [id]);
  return h;
}

/** The picked files that can be attached; says which are too large. */
export function acceptable(picked: File[]): File[] {
  const big = picked.filter((f) => f.size > MAX_BYTES);
  if (big.length) toast(`50 MB を超えるファイルは添付できません: ${big.map((f) => f.name).join("、")}`);
  return picked.filter((f) => f.size <= MAX_BYTES && f.size > 0);
}

export async function attach(id: string, picked: File[]) {
  const ok = acceptable(picked);
  if (!ok.length) return;
  put(id, { sending: [...(held.get(id)?.sending ?? []), ...ok.map((f) => f.name)] });
  try {
    for (const f of ok) await api.uploadFile(id, f);
    toast(ok.length === 1 ? `「${ok[0]!.name}」を添付しました` : `${ok.length} 件のファイルを添付しました`);
  } catch (e) {
    fail(e);
  } finally {
    const names = new Set(ok.map((f) => f.name));
    put(id, { sending: (held.get(id)?.sending ?? []).filter((n) => !names.has(n)) });
    await load(id);
  }
}

async function detach(id: string, f: TaskFileRow) {
  try {
    await api.deleteFile(id, f.name);
    toast(`「${f.title}」を外しました`);
  } catch (e) {
    fail(e);
  } finally {
    await load(id);
  }
}

// ---- the parts ----
const styles = stylex.create({
  row: { borderRadius: "var(--radius-element)", paddingBlock: "2px", paddingInline: "6px", marginInline: "-6px" },
  drop: { position: "relative" },
  box: { position: "relative" },
  // inside the comment box, at its lower right, as issue trackers put it
  clip: { position: "absolute", right: "22px", bottom: "6px" },
  fill: { height: "100%" },
  // no Astryx component takes dropped files: the veil over the task while files are dragged over it
  veil: {
    position: "absolute",
    inset: 0,
    zIndex: 10,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: "2px",
    borderStyle: "dashed",
    borderColor: "var(--color-border-accent, var(--color-accent, #4c8bf5))",
    borderRadius: "var(--radius-container, 12px)",
    backgroundColor: "color-mix(in srgb, var(--color-background, #111) 85%, transparent)",
    pointerEvents: "none",
  },
});

const tid = (id: string) => ({ "data-testid": id }) as object;

export const sizeLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const isImage = (title: string) => /\.(png|jpe?g|gif|webp|heic|svg)$/i.test(title);

/** The attached files, one short row each. Nothing while there are none. */
export function Attachments({ t }: { t: Task }) {
  const { files, sending } = useFiles(t.id);
  if (!files?.length && !sending.length) return null;
  return (
    <VStack gap={1} {...tid("task-files")}>
      <Text type="supporting" color="secondary">{`添付ファイル${files?.length ? ` · ${files.length}` : ""}`}</Text>
      {(files ?? []).map((f) => (
        <HStack key={f.name} gap={2} vAlign="center" xstyle={styles.row} {...tid("task-file")}>
          <Icon icon={isImage(f.title) ? PhotoIcon : DocumentIcon} size="sm" color="secondary" />
          <Link href={fileUrl(t.id, f.name)} target="_blank" rel="noopener">{f.title}</Link>
          <Text type="supporting" color="secondary">{sizeLabel(f.size)}</Text>
          <StackItem size="fill" />
          <IconButton variant="ghost" size="sm" label={`「${f.title}」を外す`} icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => void detach(t.id, f)} {...tid("file-remove")} />
        </HStack>
      ))}
      {sending.map((n, i) => (
        <HStack key={`${n}-${i}`} gap={2} vAlign="center" xstyle={styles.row}>
          <Icon icon={DocumentIcon} size="sm" color="secondary" />
          <Text color="secondary">{`${n} を送信中…`}</Text>
        </HStack>
      ))}
    </VStack>
  );
}

/** The paper clip beside a comment box. */
export function AttachButton({ t }: { t: Task }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        variant="ghost"
        size="sm"
        label="ファイルを添付"
        tooltip="ファイルを添付(agent も読みます · 1 件 50 MB まで)"
        icon={<Icon icon={PaperClipIcon} size="sm" />}
        onClick={() => picker.current?.click()}
        {...tid("file-add")}
      />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        {...tid("file-input")}
        onChange={(e) => {
          const picked = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          void attach(t.id, picked);
        }}
      />
    </>
  );
}

/** A comment box with the paper clip inside its lower right corner. */
export function WithClip({ t, children }: { t: Task; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.box)}>
      {children}
      <div {...stylex.props(styles.clip)}>
        <AttachButton t={t} />
      </div>
    </div>
  );
}

/** A drag that carries files (not a card being moved on the board). */
export const carriesFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");

/** Over the area that takes the files being dragged. */
export function DropVeil({ children }: { children: ReactNode }) {
  return (
    <div {...stylex.props(styles.veil)}>
      <Text weight="semibold">{children}</Text>
    </div>
  );
}

/** Takes files dropped anywhere on the task. */
export function FileDrop({ t, children, fill = false }: { t: Task; children: ReactNode; fill?: boolean }) {
  const [over, setOver] = useState(0); // dragenter / dragleave fire for each child: count them
  return (
    <div
      {...stylex.props(styles.drop, fill && styles.fill)}
      {...tid("file-drop")}
      onDragEnter={(e) => carriesFiles(e) && (e.preventDefault(), setOver((n) => n + 1))}
      onDragOver={(e) => carriesFiles(e) && e.preventDefault()}
      onDragLeave={(e) => carriesFiles(e) && setOver((n) => Math.max(0, n - 1))}
      onDrop={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        e.stopPropagation(); // the task's, not the chat's around it (chat-files.tsx)
        setOver(0);
        void attach(t.id, [...e.dataTransfer.files]);
      }}
    >
      {children}
      {over > 0 ? <DropVeil>ドロップして {t.identifier} に添付</DropVeil> : null}
    </div>
  );
}
