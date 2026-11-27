// What the intakes read or mark outside claude's reading call: GitHub issues through gh, Apple Notes through a
// read-only script, and the "already read" markers the old job used (read-by-claude labels, :atodemimasu:).
import { fileURLToPath } from "node:url";
import { claudeOnce } from "./claude-once.ts";
import { run, type Env } from "./exec.ts";
import { parseJsonReply } from "./llm.ts";

export const READ_LABEL = "read-by-claude";
export const SLACK_REACTION = "atodemimasu";
const NOTES_SCRIPT = fileURLToPath(new URL("../scripts/read-apple-notes.sh", import.meta.url));
const TIMEOUT_MS = 2 * 60_000;

export interface GithubIssue {
  number: number;
  title: string;
  url: string;
  body: string;
}

/** gh with the person's token (no `gh auth switch`: the active account of the machine stays as it is). */
async function ghEnv(env: Env, user: string | undefined): Promise<Env> {
  if (!user) return env;
  const token = (await run("gh", ["auth", "token", "--user", user], env, { timeoutMs: TIMEOUT_MS })).trim();
  return { ...env, GH_TOKEN: token };
}

export function createGithub(env: Env, repo: string, user: string | undefined) {
  let authed: Promise<Env> | null = null;
  const gh = async (args: string[]) => run("gh", args, await (authed ??= ghEnv(env, user)), { timeoutMs: TIMEOUT_MS });
  return {
    /** Open issues assigned to the person that carry no read-by-claude label. */
    async openIssues(): Promise<GithubIssue[]> {
      const out = await gh(["issue", "list", "--repo", repo, "--state", "open", "--assignee", "@me", "--search", `-label:${READ_LABEL}`, "--json", "number,title,url,body"]);
      return JSON.parse(out) as GithubIssue[];
    },
    async markRead(numbers: string[]): Promise<void> {
      for (const n of numbers) await gh(["issue", "edit", n, "--repo", repo, "--add-label", READ_LABEL]);
    },
  };
}

/** Notes changed in the last `days` days, as text ("=== name | date ===" then the body). Notes are never changed. */
export async function readAppleNotes(env: Env, days: number): Promise<string> {
  return run(NOTES_SCRIPT, [String(days)], env, { timeoutMs: TIMEOUT_MS });
}

interface MarkOptions {
  env: Env;
  cwd: string;
  model?: string;
}

/** One small claude -p that may only call the marker tools; throws when it says it failed. */
async function mark(prompt: string, tools: string[], o: MarkOptions): Promise<void> {
  const text = await claudeOnce(prompt, { env: o.env, cwd: o.cwd, tools: [], allowedTools: tools, noMcp: false, model: o.model });
  const r = parseJsonReply(text);
  if (r.ok !== true) throw new Error(typeof r.error === "string" ? r.error : "the marker call did not say ok");
}

/** Puts the read-by-claude label on Gmail threads (made once if missing). Read/unread does not change. */
export function labelGmailThreads(ids: string[], o: MarkOptions): Promise<void> {
  return mark(
    `Put the Gmail label "${READ_LABEL}" on each of these threads, and do nothing else. Find its id with mcp__claude_ai_Gmail__list_labels; if it does not exist, create it once with create_label. Then call label_thread for each thread id.
Thread ids: ${JSON.stringify(ids)}
Reply with one JSON object and nothing else: {"ok": true} when every thread is labeled, otherwise {"ok": false, "error": "<which and why>"}.`,
    ["list_labels", "create_label", "label_thread"].map((t) => `mcp__claude_ai_Gmail__${t}`),
    o,
  );
}

/** Adds the :atodemimasu: reaction to Slack messages ("<channel>/p<digits>" keys). */
export function reactSlack(keys: string[], o: MarkOptions): Promise<void> {
  const messages = keys.map((k) => {
    const [channel, p] = k.split("/") as [string, string];
    const digits = p.slice(1);
    return { channel_id: channel, message_ts: `${digits.slice(0, 10)}.${digits.slice(10)}` };
  });
  return mark(
    `Add the reaction "${SLACK_REACTION}" to each of these Slack messages with mcp__claude_ai_Slack__slack_add_reaction, and do nothing else. A message that already has it, or a Slack Connect DM that refuses reactions, counts as done.
Messages: ${JSON.stringify(messages)}
Reply with one JSON object and nothing else: {"ok": true} when done, otherwise {"ok": false, "error": "<which and why>"}.`,
    ["mcp__claude_ai_Slack__slack_add_reaction"],
    o,
  );
}
