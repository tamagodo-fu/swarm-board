#!/usr/bin/env node
// Fails when a tracked file carries a value of one company or one person: a home path, an email or Slack
// workspace outside example.*, or a word from the private list. The repo is published; such values belong in
// orgs/<key>/tools.json and the other settings (docs/development.md).
//   node scripts/check-private.ts            every tracked file
//   node scripts/check-private.ts <file>…    only these
// Private words (company and person names, ticket prefixes) are not written here, since this file is published:
// one regex a line in .claude/private-words.txt (not tracked), and/or SWARM_BOARD_PRIVATE_WORDS (one a line, for CI).
// An exception sits on the offending line: `private-ok: <reason> (until YYYY-MM-DD, approved by <person>)`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
// example.* and the reserved test names (RFC 2606, RFC 6761) are nobody's; the rest are someone's.
const ALLOWED_DOMAIN = /(^|\.)(example\.(com|org|net|jp)|example|test|invalid|localhost|local|lan|anthropic\.com|users\.noreply\.github\.com)$/i;
const RULES: Array<{ name: string; re: RegExp; ok?: (m: RegExpExecArray) => boolean }> = [
  { name: "a home folder path (write it from the setting or $HOME)", re: /(?:\/Users\/|\/home\/)[A-Za-z][\w.-]*/g, ok: (m) => /^\/(home|Users)\/(runner|user|you|me|someone|name)$/.test(m[0]) },
  { name: "a personal folder under ~ (name what it holds, or take it from a setting)", re: /~\/(?:Areas|Tools|Projects|Library\/CloudStorage)\b/g },
  { name: "an email outside example.* (use someone@example.com)", re: /[\w.+-]+@((?:[\w-]+\.)+[A-Za-z]{2,})\b/g, ok: (m) => ALLOWED_DOMAIN.test(m[1]!) || /\.(png|svg|jpe?g|ts|js)$/.test(m[1]!) },
  { name: "a Slack workspace outside example (use example.slack.com)", re: /\b([\w-]+)\.slack\.com\b/g, ok: (m) => /^(example|app|api|hooks|files|www|mcp)$/.test(m[1]!) },
];
const EXCEPTION = /private-ok: .+\(until (\d{4}-\d{2}-\d{2}), approved by [^)]+\)/;
// Files that are about the repo itself, not product values (the licence holder, the lockfile's registry URLs).
const SKIP = [/^LICENSE$/, /^pnpm-lock\.yaml$/, /\.(png|jpe?g|gif|ico|woff2?|db)$/];

function privateWords(): RegExp[] {
  const lines = [
    ...(existsSync(join(repo, ".claude/private-words.txt")) ? readFileSync(join(repo, ".claude/private-words.txt"), "utf8").split("\n") : []),
    ...(process.env.SWARM_BOARD_PRIVATE_WORDS ?? "").split("\n"),
  ];
  return lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(l, "gi"));
}

const files = process.argv.length > 2
  ? process.argv.slice(2)
  : execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8" }).split("\0").filter(Boolean);
const words = privateWords();
const today = new Date().toISOString().slice(0, 10);
const found: string[] = [];

for (const file of files) {
  if (SKIP.some((s) => s.test(file))) continue;
  const path = resolve(repo, file);
  if (!existsSync(path) || !statSync(path).isFile()) continue; // a symlink to a folder (.claude/skills)
  const text = readFileSync(path, "utf8");
  if (text.includes("\0")) continue; // binary
  text.split("\n").forEach((line, i) => {
    const ex = EXCEPTION.exec(line);
    if (ex) {
      if (ex[1]! < today) found.push(`${file}:${i + 1}: the private-ok exception expired on ${ex[1]}`);
      return;
    }
    for (const r of RULES) {
      for (const m of line.matchAll(r.re)) if (!r.ok?.(m as RegExpExecArray)) found.push(`${file}:${i + 1}: ${r.name}: ${m[0]}`);
    }
    for (const w of words) for (const m of line.matchAll(w)) found.push(`${file}:${i + 1}: a word from the private list: ${m[0]}`);
  });
}

if (found.length) {
  process.stderr.write(
    `${found.join("\n")}\n\n${found.length} value(s) of one company or person in tracked files. Put them in orgs/<key>/tools.json or another setting, ` +
      "or use example values (EX-8, someone@example.com, example.slack.com). See docs/development.md.\n",
  );
  process.exit(1);
}
console.log(`check-private: ${files.length} files, nothing private${words.length ? "" : " (no private word list: only the generic rules ran)"}`);
