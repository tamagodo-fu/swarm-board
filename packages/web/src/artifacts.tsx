// What the agent attached to its output, shown where you decide: images (click to enlarge), HTML in a sandboxed
// frame (its scripts never run with the board's rights), Markdown formatted, links as links.
import type { Task } from "@swarm-board/core/types";
import { Card } from "@astryxdesign/core/Card";
import { Lightbox } from "@astryxdesign/core/Lightbox";
import { Link } from "@astryxdesign/core/Link";
import { Markdown } from "@astryxdesign/core/Markdown";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { FoldedMarkdown } from "./fold.tsx";
import { safeUrl } from "./view.ts";

export type Artifact = { file: string; title?: string } | { url: string; title?: string };
type Kind = "image" | "html" | "markdown" | "link" | "file";

const styles = stylex.create({
  // no Astryx component shows an inline image or a frame: these two are raw, sized by tokens
  shot: { display: "block", maxWidth: "100%", maxHeight: "360px", borderRadius: "var(--radius-element)", cursor: "zoom-in", borderWidth: 0, padding: 0, backgroundColor: "transparent" },
  img: { display: "block", maxWidth: "100%", maxHeight: "360px", borderRadius: "var(--radius-element)" },
  // reports are written for a white page, also in dark mode
  frame: { width: "100%", height: "480px", borderWidth: "var(--border-width)", borderStyle: "solid", borderColor: "var(--color-border)", borderRadius: "var(--radius-element)", backgroundColor: "white" },
});

export function artifactsOf(t: Task): Artifact[] {
  const list = t.output?.artifacts;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is Artifact => !!a && typeof a === "object" && (typeof a.file === "string" || typeof a.url === "string"));
}

function kindOf(a: Artifact): Kind {
  if ("url" in a) return "link";
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(a.file)) return "image";
  if (/\.html?$/i.test(a.file)) return "html";
  if (/\.(md|txt)$/i.test(a.file)) return "markdown";
  return "file";
}

const srcOf = (t: Task, file: string) => `/api/tasks/${encodeURIComponent(t.id)}/artifacts/${encodeURIComponent(file)}`;
const nameOf = (a: Artifact) => a.title || ("file" in a ? a.file : a.url);

function Image({ src, name }: { src: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" {...stylex.props(styles.shot)} onClick={() => setOpen(true)} aria-label={`${name} を拡大`} data-testid="artifact-image">
        <img src={src} alt={name} {...stylex.props(styles.img)} />
      </button>
      <Lightbox isOpen={open} onOpenChange={setOpen} media={{ src, alt: name }} hasZoom />
    </>
  );
}

function MarkdownFile({ src, isBrief }: { src: string; isBrief: boolean }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(src)
      .then((r) => (r.ok ? r.text() : `(読めませんでした: ${r.status})`))
      .then((s) => live && setText(s))
      .catch(() => live && setText("(読めませんでした)"));
    return () => void (live = false);
  }, [src]);
  if (text === null) return <Text color="secondary">読み込み中…</Text>;
  return <VStack data-testid="artifact-markdown">{isBrief ? <FoldedMarkdown text={text} /> : <Markdown density="compact" headingLevelStart={3}>{text}</Markdown>}</VStack>;
}

function One({ t, a, isBrief }: { t: Task; a: Artifact; isBrief: boolean }) {
  const name = nameOf(a);
  if ("url" in a) return <Link href={safeUrl(a.url)} target="_blank" rel="noopener" {...({ "data-testid": "artifact-link" } as object)}>{name}</Link>;
  const src = srcOf(t, a.file);
  const k = kindOf(a);
  const open = <Link href={src} target="_blank" rel="noopener">別のタブで開く</Link>;
  return (
    <VStack gap={1}>
      <HStack gap={2} vAlign="center">
        <Text type="supporting" color="secondary">{name}</Text>
        {k !== "image" ? open : null}
      </HStack>
      {k === "image" ? <Image src={src} name={name} /> : null}
      {k === "html" ? <iframe title={name} src={src} sandbox="allow-scripts" {...stylex.props(styles.frame)} data-testid="artifact-html" /> : null}
      {k === "markdown" ? <Card variant="muted" padding={3}><MarkdownFile src={src} isBrief={isBrief} /></Card> : null}
    </VStack>
  );
}

export function Artifacts({ t, isBrief = false }: { t: Task; isBrief?: boolean }) {
  const list = artifactsOf(t);
  if (!list.length) return null;
  return (
    <VStack gap={3} {...({ "data-testid": "artifacts" } as object)}>
      {list.map((a, i) => <One key={i} t={t} a={a} isBrief={isBrief} />)}
    </VStack>
  );
}
