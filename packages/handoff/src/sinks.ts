// Where handoffs are written out (PRD §4.10 step 4). The store stays the source; a sink gets a full copy each time.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Handoff, Store } from "@swarm-board/core";

export type SinkResult = { status: "written"; location: string } | { status: "denied" };
export interface HandoffSink {
  write(project: string, handoffs: Handoff[]): Promise<SinkResult>;
}

/** The page every sink writes. No timestamps, so the same handoffs give the same text. */
export function renderHandoffsMarkdown(project: string, handoffs: Handoff[]): string {
  const lines = handoffs.map((h) => `- ${h.text}`);
  return [
    `# 判断ルール: ${project}`,
    "",
    "swarm-board が本人の判断から蒸留した「〜の時は〜する」。正本は swarm-board の台帳で、このファイルは書き出しの写し。",
    "",
    ...(lines.length ? lines : ["(まだ無い)"]),
    "",
  ].join("\n");
}

/** Markdown in the project folder. Default layout: `<project>/docs/decisions/swarm-board-handoffs.md`. */
export function markdownSink(opts: { dir: (project: string) => string }): HandoffSink {
  return {
    async write(project, handoffs) {
      const dir = opts.dir(project);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "swarm-board-handoffs.md");
      writeFileSync(file, renderHandoffsMarkdown(project, handoffs));
      return { status: "written", location: file };
    },
  };
}

export interface BrainPage {
  slug: string;
  content: string;
}
/**
 * brain `decisions/`. Nothing is written unless `approve` (the person) says yes to this exact page.
 * `put` is the brain client (e.g. a knowledge base's page write); it is not called when the person declines.
 */
export function brainSink(opts: {
  approve: (page: BrainPage) => Promise<boolean>;
  put: (slug: string, content: string) => Promise<void>;
}): HandoffSink {
  return {
    async write(project, handoffs) {
      const page = { slug: `decisions/${project}-handoffs`, content: renderHandoffsMarkdown(project, handoffs) };
      if (!(await opts.approve(page))) return { status: "denied" };
      await opts.put(page.slug, page.content);
      return { status: "written", location: page.slug };
    },
  };
}

/** Write the project's handoffs in force to the sink. */
export async function exportHandoffs(store: Store, orgId: string, project: string, sink: HandoffSink): Promise<SinkResult> {
  return sink.write(project, await store.listHandoffs(orgId, project));
}

/** The block the runner puts in the agent's prompt when it starts a task (ClaimResult.handoffs). */
export function handoffContext(handoffs: Handoff[]): string {
  if (!handoffs.length) return "";
  return `## 判断ルール(このプロジェクトで本人が下した判断。従うこと)\n${handoffs.map((h) => `- ${h.text}\n`).join("")}`;
}
