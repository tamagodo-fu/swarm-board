// The procedures of task kinds (labels `kind=…`), kept in agents/procedures/ and put into the first prompt.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { displayName, type Person } from "./intake-sources.ts";

const DIR = new URL("../../../agents/procedures/", import.meta.url);
const KINDS: Record<string, string> = { "kind=schedule": "schedule.md", "kind=oneonone": "oneonone.md" };

export function kindProcedures(labels: readonly string[], slackUserId: string | undefined, internalDomains?: readonly string[], person?: Person): string[] {
  const domains = internalDomains?.length ? internalDomains.join(" / ") : "本人のメールと同じドメイン";
  return labels.flatMap((label) => {
    const file = KINDS[label];
    if (!file) return [];
    const text = readFileSync(fileURLToPath(new URL(file, DIR)), "utf8");
    return [text.replaceAll("{{SLACK_USER_ID}}", slackUserId ?? "本人の user ID(slack_read_user_profile で確かめる)").replaceAll("{{INTERNAL_DOMAINS}}", domains).replaceAll("{{PERSON_NAME}}", person ? displayName(person) : "本人の名前").trim()];
  });
}
