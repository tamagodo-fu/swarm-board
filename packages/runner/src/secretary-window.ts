// The secretary's tab in herdr: an interactive Claude Code chat with the org's one secretary. The Inbox and Slack
// reach the same secretary through `claude -p` (secretary.ts); a Claude Code session cannot be resumed by two
// processes at once, so the two run as separate sessions and share the org conversation instead:
// - UserPromptSubmit: what the human typed here goes into the org conversation (marked, so the Inbox secretary
//   does not answer it again), and the lines said in the other windows since the last turn come back as context.
// - Stop: the chat's answer goes into the org conversation, so the Inbox and Slack show it too.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Org, OrgMessage, Store } from "@swarm-board/core";
import { shq, type Env } from "./exec.ts";
import type { Herdr } from "./herdr.ts";
import { NO_KEY } from "./profiles.ts";
import { CALL_ENV } from "@swarm-board/cli";
import { ACT_TOOLS, actAccess, lookupTools, rootsText } from "./secretary-tools.ts";
import { markSaidInWindow } from "./window-said.ts";

export const SECRETARY_TAB = "秘書";
/** Same models as the Inbox secretary (secretary.ts): Fable 5.2, then Opus when Fable is busy or unavailable. */
const MODEL = "claude-fable-5-2";
const FALLBACK = "opus";
/** Lines of the conversation handed to a chat that has seen none yet. */
const RECENT = 30;
/** Claude Code caps a hook's additionalContext at 10,000 characters. */
const MAX_CONTEXT = 9000;
const MAX_LINE = 1000;

const HOOK_BIN = fileURLToPath(new URL("../bin/sb-secretary-hook.ts", import.meta.url));

/** The final step stays the human's (as the guard rules for agents): the chat never pushes, publishes, deploys or deletes. */
const DENY = ["Bash(rm *)", "Bash(git push *)", "Bash(npm publish *)", "Bash(pnpm publish *)", "Bash(vercel *)", "Bash(gcloud *)", "Bash(firebase *)"];

const RULES = `You are the secretary of the "{org}" org on swarm-board. This chat is the human's herdr tab. The same secretary also answers the human in the Inbox and on Slack: the three windows are one conversation (the org's). Before each message you get what was said in the other windows since your last turn; take it as your own conversation.
Answer from facts. When the human asks about a task, a project or what is going on, look it up first (the ledger through sb, files under {roots}) and answer with what you found: which state each task is in, who works on it and what it is stuck on, where the output is. Never guess or fill gaps; if you cannot find it, say you do not know (and what you checked).
Put the task identifier (e.g. EX-8) next to every task you mention.
A question you can answer by looking things up is answered on the spot, not filed as a task. Keep answers short.
The human is here, so you may also write to the ledger when the human asks for it. Each write asks the human for permission first; say what you are about to do in one line before it:
- a new request: sb tasks create --title "<what, for whom, how>" --project <repo dir name> --description "<the human's words>" (a new Triage task)
- a decision the human makes: sb tasks go <EX-8> [--comment C], sb tasks reject <EX-8> [--comment C], sb tasks archive <EX-8> [--comment C], sb tasks done <EX-8>, sb tasks snooze <EX-8> --until ISO, sb tasks move <EX-8> <state>
You do not do the task's work yourself, and you never send, publish, deploy or delete anything.
Say only what the tool results showed was done; a refused or failed command → say it failed.

You can look things up without asking:
{lookup}
You can also do these without asking, when the human's last message asks for it:
{acts}`;

export function chatRules(org: Org, roots?: readonly string[]): string {
  return RULES.replace("{org}", org.name)
    .replace("{roots}", rootsText(roots))
    .replace("{lookup}", () => lookupTools(roots))
    .replace("{acts}", () => ACT_TOOLS)
    .replaceAll("<org key>", org.key);
}

export type WindowHookEvent = "user-prompt" | "stop";

/** argv of the hook command (node, the hook script, the event). */
export function secretaryHookCommand(event: WindowHookEvent, nodeBin = process.execPath): string[] {
  return [nodeBin, HOOK_BIN, event];
}

const chatDir = (stateDir: string) => join(stateDir, "secretary", "chat");
/** The chat's call dir for `sb secretary`: the human's last line (`said.txt`, written by the prompt hook). */
const callDir = (stateDir: string, orgKey: string) => join(chatDir(stateDir), `${orgKey}-call`);

function hookSettings() {
  const hook = (event: WindowHookEvent) => [{ hooks: [{ type: "command", command: secretaryHookCommand(event).map(shq).join(" "), timeout: 15 }] }];
  return { hooks: { UserPromptSubmit: hook("user-prompt"), Stop: hook("stop") } };
}

/** The command line typed into the secretary's tab, and the session it starts. */
export function secretaryChatLaunch(o: { org: Org; stateDir: string; env: Env; projectRoots?: readonly string[] }): { command: string; sessionId: string } {
  const dir = chatDir(o.stateDir);
  mkdirSync(dir, { recursive: true });
  const rules = join(dir, `${o.org.key}-rules.md`);
  const settings = join(dir, `${o.org.key}-settings.json`);
  writeFileSync(rules, chatRules(o.org, o.projectRoots));
  writeFileSync(settings, JSON.stringify(hookSettings(), null, 2));
  const access = actAccess(o.env, null, o.projectRoots);
  const call = callDir(o.stateDir, o.org.key);
  mkdirSync(call, { recursive: true });
  const sessionId = randomUUID();
  // --restricted: the user's settings (their allow rules) do not apply and the file tools stay in the working
  // folders; the default permission mode asks the human before anything that is not a read.
  const args = [
    "--session-id", sessionId,
    "--name", `${SECRETARY_TAB} ${o.org.key}`,
    "--model", MODEL,
    "--fallback-model", FALLBACK,
    "--restricted",
    "--permission-mode", "default",
    "--strict-mcp-config",
    "--settings", settings,
    "--append-system-prompt-file", rules,
    "--tools", access.tools.join(","),
    "--allowedTools", ...access.allow,
    "--disallowedTools", ...DENY,
    ...(access.dirs.length ? ["--add-dir", ...access.dirs] : []),
  ];
  return { command: `${NO_KEY} ${CALL_ENV}=${shq(call)} claude ${args.map(shq).join(" ")}`, sessionId };
}

// ---------- the hooks ----------

interface Seen {
  /** The conversation up to here has been given to the chat. */
  seq: number;
  /** The chat's own answers after `seq` (not handed back to it). */
  own: number[];
}

const seenPath = (stateDir: string, orgKey: string) => join(chatDir(stateDir), `${orgKey}-seen.json`);

function loadSeen(stateDir: string, orgKey: string): Seen | null {
  try {
    return JSON.parse(readFileSync(seenPath(stateDir, orgKey), "utf8")) as Seen;
  } catch {
    return null;
  }
}

function saveSeen(stateDir: string, orgKey: string, seen: Seen): void {
  mkdirSync(chatDir(stateDir), { recursive: true });
  writeFileSync(seenPath(stateDir, orgKey), JSON.stringify(seen));
}

const WHO: Record<OrgMessage["author"], string> = { you: "human", secretary: "secretary" };

/** The newest lines that fit in a hook's context. */
function contextOf(lines: OrgMessage[]): string {
  if (!lines.length) return "Nothing was said in the Inbox or on Slack since your last turn.";
  const head = "Said in the Inbox or on Slack since your last turn (oldest first):";
  const out: string[] = [];
  let size = head.length;
  for (const m of [...lines].reverse()) {
    const body = m.body.length > MAX_LINE ? `${m.body.slice(0, MAX_LINE)}…` : m.body;
    const line = `- ${WHO[m.author]}: ${body.replace(/\n/g, "\n  ")}`;
    if (size + line.length > MAX_CONTEXT) break;
    out.unshift(line);
    size += line.length + 1;
  }
  return [head, ...out].join("\n");
}

export interface PromptHookOutput {
  hookSpecificOutput: { hookEventName: "UserPromptSubmit"; additionalContext: string };
}

/** UserPromptSubmit. Null when the org is unknown. */
export async function onWindowPrompt(store: Store, stateDir: string, orgKey: string, input: { prompt?: string }): Promise<PromptHookOutput | null> {
  const org = await store.getOrg(orgKey);
  if (!org) return null;
  const seen = loadSeen(stateDir, org.key);
  const since = await store.listOrgMessages(org.id, seen ? { afterSeq: seen.seq } : {});
  const others = seen ? since.filter((m) => !seen.own.includes(m.seq)) : since.slice(-RECENT);
  let seq = since.at(-1)?.seq ?? seen?.seq ?? 0;
  const text = (input.prompt ?? "").trim();
  // A slash command (/clear, /model…) talks to Claude Code, not to the secretary.
  if (text && !text.startsWith("/")) {
    mkdirSync(callDir(stateDir, org.key), { recursive: true });
    writeFileSync(join(callDir(stateDir, org.key), "said.txt"), text);
    markSaidInWindow(stateDir, org.key, text);
    seq = (await store.addOrgMessage(org.id, { author: "you", body: text })).seq;
  }
  saveSeen(stateDir, org.key, { seq, own: [] });
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: contextOf(others) } };
}

/** Stop: the chat's answer joins the org conversation. */
export async function onWindowStop(store: Store, stateDir: string, orgKey: string, input: { last_assistant_message?: string }): Promise<void> {
  const text = (input.last_assistant_message ?? "").trim();
  const org = await store.getOrg(orgKey);
  if (!text || !org) return;
  const said = await store.addOrgMessage(org.id, { author: "secretary", body: text });
  const seen = loadSeen(stateDir, org.key) ?? { seq: said.seq, own: [] };
  saveSeen(stateDir, org.key, { ...seen, own: [...seen.own, said.seq] });
}

// ---------- the tab ----------

/** The log pane under the chat: what the Inbox secretary said and did, and the panes the runner stopped. */
export const secretaryLogTail = (stateDir: string) => `tail -n 40 -F '${stateDir}/runner.log' | grep --line-buffered -E 'secretary|ALERT stalled'`;

interface ChatTab {
  tab: string;
  pane: string;
  sessionId: string;
}
const tabPath = (stateDir: string, orgKey: string) => join(chatDir(stateDir), `${orgKey}-tab.json`);

/** Opens the secretary's tab in `workspace` unless the one opened before is still there. Returns the new tab, or null. */
export async function ensureSecretaryTab(
  herdr: Herdr,
  o: { workspace: string; org: Org; stateDir: string; env: Env; vars: Record<string, string>; projectRoots?: readonly string[] },
): Promise<ChatTab | null> {
  let before: ChatTab | null = null;
  try {
    before = JSON.parse(readFileSync(tabPath(o.stateDir, o.org.key), "utf8")) as ChatTab;
  } catch {
    // never opened
  }
  if (before && (await herdr.getPane(before.pane))) return null;
  const place = await herdr.createTab({ workspace: o.workspace, cwd: o.stateDir, label: SECRETARY_TAB, env: o.vars });
  const launch = secretaryChatLaunch(o);
  const opened = { tab: place.tab, pane: place.pane, sessionId: launch.sessionId };
  writeFileSync(tabPath(o.stateDir, o.org.key), JSON.stringify(opened));
  // A long command typed into a pane gets cut, so the pane only runs a short `sh <file>`.
  const script = join(chatDir(o.stateDir), `${o.org.key}-launch.sh`);
  writeFileSync(script, `${launch.command}\n`, { mode: 0o700 });
  await herdr.runInPane(place.pane, `sh '${script}'`);
  const log = await herdr.splitPane(place.pane, { direction: "down", ratio: 0.8, cwd: o.stateDir });
  await herdr.runInPane(log, secretaryLogTail(o.stateDir));
  return opened;
}
