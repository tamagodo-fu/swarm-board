import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { projectDir } from "./workdir.ts";

export function skillRequest(title: string) {
  const match = /^\$([a-z0-9][a-z0-9_-]{0,63})[ \t　]+(.+)$/u.exec(title);
  return match ? { name: match[1]!, title: match[2]! } : null;
}

export class LocalSkillError extends Error {}

// Directory links are common for shared skills. Only read a regular SKILL.md, never its scripts or references.
export function skillBody(home: string, project: string | null, roots: readonly string[] | undefined, name: string): string {
  if (!isAbsolute(home) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new LocalSkillError();
  const dir = projectDir(home, project, roots);
  if (project && !dir) throw new LocalSkillError();
  for (const root of dir ? [dir, home] : [home]) {
    const file = join(root, ".agents", "skills", name, "SKILL.md");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > 8192) throw new LocalSkillError();
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(text);
    const declared = parts && /^name:[ \t]*["']?([\w-]+)["']?[ \t]*$/m.exec(parts[1]!);
    const body = parts?.[2]?.trim();
    if (!body || declared?.[1] !== name) throw new LocalSkillError();
    return body;
  }
  throw new LocalSkillError();
}
