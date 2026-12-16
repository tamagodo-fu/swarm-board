// The procedures of task kinds (labels `kind=…`, and `chore:…` for a chore), put into the first prompt: each is a skill (one source for the task
// and for using it by hand); its front matter and the note on placeholders are dropped. The org's own additions to the
// skill (orgs/<key>/skills/<name>/SKILL.md) follow it.
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { orgSkillExtra } from "@swarm-board/cli";
import { displayName, type Person } from "./intake-sources.ts";

const ROOT = new URL("../../../", import.meta.url);
const KINDS: Record<string, string> = { "kind=schedule": ".agents/skills/swarm-board-schedule/SKILL.md", "kind=crux-review": ".agents/skills/swarm-board-crux/SKILL.md", "kind=improve-agents": ".agents/skills/swarm-board-improve/SKILL.md", "kind=explore": ".agents/skills/swarm-board-explore/SKILL.md" };
const withoutFrontMatter = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*<!--[\s\S]*?-->\n/, "");

const CHORE = ".agents/skills/swarm-board-chore/SKILL.md";

export function kindProcedures(labels: readonly string[], slackUserId: string | undefined, internalDomains?: readonly string[], person?: Person, org?: { orgsDir?: string; key: string }): string[] {
  const domains = internalDomains?.length ? internalDomains.join(" / ") : "本人のメールと同じドメイン";
  const files = [...new Set(labels.map((label) => KINDS[label] ?? (label.startsWith("chore:") ? CHORE : undefined)))];
  return files.flatMap((file) => {
    if (!file) return [];
    const extra = org ? orgSkillExtra(org.orgsDir, org.key, basename(dirname(file))) : null;
    const shipped = withoutFrontMatter(readFileSync(fileURLToPath(new URL(file, ROOT)), "utf8"));
    const text = extra ? `${shipped.trimEnd()}\n\n## この Org での追記(上の手順と食い違う時はこちらに従う)\n\n${extra.body}\n` : shipped;
    return [text.replaceAll("{{SLACK_USER_ID}}", slackUserId ?? "本人の user ID(slack_read_user_profile で確かめる)").replaceAll("{{INTERNAL_DOMAINS}}", domains).replaceAll("{{PERSON_NAME}}", person ? displayName(person) : "本人の名前").trim()];
  });
}
