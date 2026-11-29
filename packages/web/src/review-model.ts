// What a decision card shows first and what it folds. Pure functions only.

const SERVICES: Array<[RegExp, string]> = [
  [/^mail\.google\.com$/, "Gmail"],
  [/(^|\.)slack\.com$/, "Slack"],
  [/^github\.com$/, "GitHub"],
  [/^docs\.google\.com$/, "Google Docs"],
  [/^drive\.google\.com$/, "Drive"],
  [/^calendar\.google\.com$/, "Calendar"],
  [/(^|\.)notion\.(so|com|site)$/, "Notion"],
];

/** A short name for a link, so that a long URL never takes a line of its own. */
export function linkLabel(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "リンク";
  }
  return SERVICES.find(([re]) => re.test(host))?.[1] ?? (host.replace(/^www\./, "") || "リンク");
}

const HEADING = /^#{1,6}\s+/;
const plain = (line: string): string =>
  line
    .replace(HEADING, "")
    .replace(/^(>\s*|[-*+]\s+|\d+\.\s+)/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();

/** A lead longer than this is clamped on screen, so its line stays in the body too. */
const LEAD_MAX = 100;

/**
 * The first point of a Markdown text, and the body to show under it. The first line leaves the body only when
 * the lead says all of it (a plain heading or sentence), so nothing is lost: not a link, not the emphasis.
 */
export function leadOf(markdown: string): { lead: string; rest: string } {
  const body = markdown.replace(/^\s*\n/, "").trimEnd();
  const [first = "", ...others] = body.split("\n");
  if (/^\s*(\||```|~~~)/.test(first)) return { lead: "", rest: body };
  const lead = plain(first);
  const isWhole = lead.length <= LEAD_MAX && lead === first.replace(HEADING, "").trim();
  return { lead, rest: isWhole ? others.join("\n").trim() : body };
}

export interface Folded {
  preview: string;
  /** Lines (not blank) left out of the preview. */
  hidden: number;
  isFolded: boolean;
}

const LINES = 6;
/** A text this short is shown whole: folding it would save nothing. */
const WHOLE_LINES = 8;
const CHARS = 400;

const filled = (lines: string[]) => lines.filter((l) => l.trim()).length;

function clipAtSentence(s: string): string {
  const cut = s.slice(0, CHARS);
  const end = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("\n"));
  return `${(end > CHARS / 2 ? cut.slice(0, end + 1) : cut).trimEnd()}…`;
}

/** The first few lines of a long Markdown text, up to its next heading. */
export function foldMarkdown(markdown: string): Folded {
  const lines = markdown.split("\n");
  if (filled(lines) <= WHOLE_LINES && markdown.length <= CHARS) return { preview: markdown, hidden: 0, isFolded: false };
  let end = 0;
  for (let n = 0; end < lines.length && n < LINES; end++) {
    if (n && HEADING.test(lines[end]!)) break;
    if (lines[end]!.trim()) n++;
  }
  let preview = lines.slice(0, end).join("\n").trimEnd();
  const isCut = preview.length > CHARS;
  if (isCut) preview = clipAtSentence(preview);
  if ((preview.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2) preview += "\n```";
  const hidden = filled(lines.slice(end));
  return { preview, hidden, isFolded: hidden > 0 || isCut };
}
