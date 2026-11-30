// The procedures of task kinds (labels `kind=…`), put into the first prompt: agents/procedures/, or a skill.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { displayName, type Person } from "./intake-sources.ts";

const ROOT = new URL("../../../", import.meta.url);
// The crux review's procedure is its skill (one source for the weekly task and for asking by hand); front matter is dropped.
const KINDS: Record<string, string> = { "kind=schedule": "agents/procedures/schedule.md", "kind=crux-review": ".agents/skills/swarm-board-crux/SKILL.md" };
const withoutFrontMatter = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "");

export function kindProcedures(labels: readonly string[], slackUserId: string | undefined, internalDomains?: readonly string[], person?: Person): string[] {
  const domains = internalDomains?.length ? internalDomains.join(" / ") : "本人のメールと同じドメイン";
  return labels.flatMap((label) => {
    const file = KINDS[label];
    if (!file) return [];
    const text = withoutFrontMatter(readFileSync(fileURLToPath(new URL(file, ROOT)), "utf8"));
    return [text.replaceAll("{{SLACK_USER_ID}}", slackUserId ?? "本人の user ID(slack_read_user_profile で確かめる)").replaceAll("{{INTERNAL_DOMAINS}}", domains).replaceAll("{{PERSON_NAME}}", person ? displayName(person) : "本人の名前").trim()];
  });
}
