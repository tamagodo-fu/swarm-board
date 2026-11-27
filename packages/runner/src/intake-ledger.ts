// What every intake (Slack, Gmail, GitHub, Apple Notes, Drive, Calendar, Gemini notes) shares: one source key per
// thing found, so the same mail / message / issue / event is filed once whichever job or old job found it,
// and the one task format (`🔍 検知元` / `🔗 source` / `💬 根拠`).
import type { Actor, Store, Task } from "@swarm-board/core";

const SLACK = /\/archives\/([A-Z0-9]+)\/(p\d{10,})/;
const GMAIL = /^https:\/\/mail\.google\.com\/mail\/.*#[^/]+(?:\/[^/]+)*\/([A-Za-z0-9]{12,})$/;
const GITHUB = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/;
const URLS = /https?:\/\/[^\s<>"）)\]]+/g;
const NOTE = /^🔗 source: Apple ?Notes: (.+)$/m;
const QUOTE = /^💬 根拠: (.*)$/m;

/** The same thing whatever form its link has (Slack query string, Gmail folder, issue vs. PR page). */
export function sourceKey(url: string): string {
  const slack = SLACK.exec(url);
  if (slack) return `slack:${slack[1]}/${slack[2]}`;
  const mail = GMAIL.exec(url);
  if (mail) return `gmail:${mail[1]}`;
  const gh = GITHUB.exec(url);
  if (gh) return `github:${gh[1]!.toLowerCase()}#${gh[2]}`;
  return url.replace(/\/+$/, "");
}

/** A note has no link and may hold several to-dos: the note's name and the quoted line. */
export const noteKey = (name: string, quote: string) => `applenotes:${name.trim()}|${quote.trim()}`;

/** One line of a document that holds several to-dos (meeting notes): the document's key and the quoted line. */
export const lineKey = (url: string, quote: string) => `${sourceKey(url)}|${quote.trim()}`;
const SOURCE = /^🔗 source: (https:\/\/\S+)$/m;

/** Source keys a task (done and archived ones too) points at: links in its description and attachments. */
export function knownSourceKeys(tasks: Task[]): Set<string> {
  return new Set(
    tasks.flatMap((t) => {
      const note = NOTE.exec(t.description);
      const source = SOURCE.exec(t.description);
      return [
        ...(source ? [lineKey(source[1]!, QUOTE.exec(t.description)?.[1] ?? "")] : []),
        ...[...t.description.matchAll(URLS), ...t.attachments.map((a) => [a.url])].map((m) => sourceKey(m[0]!)),
        ...(note ? [noteKey(note[1]!, QUOTE.exec(t.description)?.[1] ?? "")] : []),
      ];
    }),
  );
}

export interface Found {
  title: string;
  quote: string;
  kind: "schedule" | "reply" | null;
  /** A link, or for a source without one the text after `🔗 source:` (e.g. "Apple Notes: 買い物"). */
  source: string;
  url: string | null;
}

/** Files one Triage task in the old job's format. `label` is the source's name ("Gmail", "Slack"...). */
export async function fileFound(store: Store, orgId: string, f: Found, o: { label: string; at: string; project?: string | null; actor: Actor }) {
  return store.createTask(
    orgId,
    {
      title: f.title,
      description: [`🔍 検知元: ${o.label} / ${o.at}`, `🔗 source: ${f.source}`, `💬 根拠: ${f.quote}`].join("\n"),
      project: o.project ?? null,
      labels: f.kind ? [`kind=${f.kind}`] : [],
      attachments: f.url ? [{ url: f.url, title: o.label, ...(f.quote ? { quote: f.quote } : {}) }] : [],
    },
    o.actor,
  );
}
