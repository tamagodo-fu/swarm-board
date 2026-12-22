// Where one org's things lie outside its ledger: the files of its tasks, what the runner keeps per org, its settings.
// And what of it is a secret, which never leaves the machine.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultStateDir } from "./artifacts.ts";
import { orgsDirOf } from "./delivery.ts";
import { chatOrgDir } from "./task-files.ts";

type Env = Record<string, string | undefined>;

export const configDir = (env: Env, key: string) => join(resolve(orgsDirOf(env)), key.toLowerCase());

/** The folders of the state folder whose entries are named by org (`EX.json`, `EX.runs.jsonl`, `bundles-EX.json`, `EX/`). */
const BY_ORG = [
  "auto-close", "chief-of-staff", "chief-of-staff/decisions", "comment-orders", "crux-review", "decision-loop", "decision-loop/log", "initiative-drafts",
  "initiative-drafts/log", "intake", "judgment/evals", "judgment/proposals", "learning", "org-practice", "rule-proposals", "shaping", "shaping/reviews", "slack", "slack-intake",
];
/** The same, for what only this machine can use: its line of agents, tabs and sessions. Removed with the org, never exported. */
const BY_ORG_HERE = ["queue", "chief-of-staff/chat", "chief-of-staff/pane", "chief-of-staff/claims"];
/** Likewise by run: `<run id>.json`, `<run id>.vars.sh`. */
const BY_RUN_HERE = ["sessions", "launch"];

export interface OrgIds {
  orgId: string;
  tasks: string[];
  runs: string[];
}

const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const isNamed = (name: string, key: string) => name.split(/[.-]/).includes(key);
const named = (stateDir: string, folders: string[], key: string) =>
  folders.flatMap((f) => entries(join(stateDir, f)).filter((n) => isNamed(n, key)).map((n) => `${f}/${n}`));

/** Whether a file at this path of the state folder is one `statePaths` gives for the org. */
export function isOfOrg(path: string, key: string, ids: OrgIds): boolean {
  const [first = "", second = ""] = path.split("/");
  if (first === "artifacts" || first === "files") return ids.tasks.includes(second);
  // A folder for every org's files is not one org's, also where the disk takes CHAT for chat.
  const shared = [...BY_ORG, ...BY_ORG_HERE].some((f) => f.includes("/") && `${first}/${second}`.toLowerCase() === f && `${first}/${second}` !== f);
  return !shared && BY_ORG.some((f) => path.startsWith(`${f}/`) && isNamed(path.slice(f.length + 1).split("/")[0]!, key));
}

/** What of the state folder belongs to the org, by path from it. */
export function statePaths(env: Env, key: string, ids: OrgIds): string[] {
  const stateDir = defaultStateDir(env);
  return [...["artifacts", "files"].flatMap((f) => ids.tasks.map((t) => `${f}/${t}`)).filter((p) => existsSync(join(stateDir, p))), ...named(stateDir, BY_ORG, key)];
}

/** What of it only this machine can use. */
export function machinePaths(env: Env, key: string, ids: OrgIds): string[] {
  const stateDir = defaultStateDir(env);
  const runs = new Set(ids.runs);
  return [...named(stateDir, BY_ORG_HERE, key), ...BY_RUN_HERE.flatMap((f) => entries(join(stateDir, f)).filter((n) => runs.has(n.split(".")[0]!)).map((n) => `${f}/${n}`))];
}

export const chatFiles = (env: Env, orgId: string) => chatOrgDir(defaultStateDir(env), orgId);

// ---- secrets ----

/** Nothing else looks like these, whatever stands before them. */
const PLAIN_SECRETS = [
  /xox[a-z]-[\w%.-]{10,}/, /xapp-\d+-[\w-]{10,}/, /hooks\.slack\.com(?:(?:\\*\/|%2F)[\w-]+){3,}/, // Slack: tokens, its browser cookie, webhooks
  /gh[a-z]_[A-Za-z0-9]{20,}/, /github_[p]at_\w{20,}/, /sk-ant-[\w-]{20,}/, /ya29\.[\w-]{20,}/,
  /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}[\s\S]*?-{5}END [A-Z ]*PRIVATE KEY-{5}/,
];
/** These may also stand inside a longer word ("task-…") or a picture written as text. */
const WORD_SECRETS = [/sk-(?:proj-)?[A-Za-z0-9]{20,}/, /AIza[\w-]{35}/, /AKIA[0-9A-Z]{16}/];
/** Where a word starts: also after a line break or a colour as JSON writes them (\n, \u001b[32m), and after a %3D. */
const WORD_START = /(?:(?<![A-Za-z0-9])|(?<=\\[nrtbf]|\\u[0-9a-fA-F]{4}|%[0-9a-fA-F]{2}|\[[0-9;]*m))/;
const SECRET = new RegExp([...PLAIN_SECRETS, ...WORD_SECRETS.map((s) => new RegExp(WORD_START.source + s.source))].map((s) => s.source).join("|"), "g");
const SECRET_FILE = /^\.env|^\.(netrc|npmrc|pypirc)$|\.(pem|key|p12|pfx)$|^cookies?\b/i;

/** Takes secrets out of texts, and counts them. */
export function cleaner(): { clean: (text: string) => string; removed: () => number } {
  let n = 0;
  return { clean: (text) => text.replace(SECRET, () => (n++, "[secret removed]")), removed: () => n };
}

/** Copies a file or folder with the secrets taken out. Returns what was left behind: links, and files that hold secrets by their name. */
export function copyClean(from: string, to: string, clean: (text: string) => string): string[] {
  const stat = lstatSync(from);
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    return readdirSync(from).flatMap((n) => (SECRET_FILE.test(n) ? [join(from, n)] : copyClean(join(from, n), join(to, n), clean)));
  }
  if (!stat.isFile()) return [from];
  mkdirSync(join(to, ".."), { recursive: true });
  // Byte for byte: latin1 keeps every byte as one character, and the secrets are ASCII.
  writeFileSync(to, Buffer.from(clean(readFileSync(from, "latin1")), "latin1"), { mode: 0o600 });
  return [];
}

// ---- what an org's settings need on the machine they run on ----

interface Tools {
  accounts?: Record<string, string>;
  runner?: { agents?: string[]; localTextModel?: string };
  intake?: { person?: { github?: string }; sources?: Record<string, { enabled?: boolean } | undefined> };
  slackIntake?: { enabled?: boolean };
  browser?: { profile?: string; playwrightProfile?: string };
  decisionsProposal?: { enabled?: boolean };
  initiatives?: { import?: { command?: string } };
  sandbox?: { intakeTasks?: boolean };
  mcpServers?: Record<string, { type?: string; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env?: Record<string, string> }>;
}

export function readTools(dir: string): Tools | null {
  try {
    return JSON.parse(readFileSync(join(dir, "tools.json"), "utf8")) as Tools;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

const AGENTS: Array<[RegExp, string]> = [
  [/^codex/, "Codex(`codex login`)"],
  [/^grok/, "Grok"],
  [/^cursor/, "Cursor"],
  [/^copilot/, "GitHub Copilot"],
];
const CONNECTORS: Record<string, string> = { gmail: "Gmail", calendar: "Google Calendar", drive: "Google Drive" };
const on = (s: { enabled?: boolean } | undefined) => !!s && s.enabled !== false;

/** The sign-ins to make again where the org goes, as lines for the person. `accounts` in tools.json names each account. */
export function credentials(tools: Tools | null, slackBot: boolean): string[] {
  const t = tools ?? {};
  const { github = t.intake?.person?.github, ...accounts } = t.accounts ?? {};
  const connectors = [...Object.entries(CONNECTORS).filter(([k]) => on(t.intake?.sources?.[k])).map(([, name]) => name), ...(t.slackIntake?.enabled ? ["Slack"] : [])];
  const profiles = [t.browser?.profile, t.browser?.playwrightProfile].filter(Boolean);
  return [
    `Claude Code のサインイン(\`claude\`)${accounts.claude ? `: ${accounts.claude}` : ""}`,
    ...AGENTS.filter(([re]) => t.runner?.agents?.some((a) => re.test(a))).map(([, name]) => `${name} のサインイン`),
    ...(github ? [`GitHub のアカウント ${github}(\`gh auth login\`)`] : []),
    ...(slackBot || accounts.slackBot ? [`Slack bot の token${accounts.slackBot ? `(今の置き場所: ${accounts.slackBot})` : ""}`] : []),
    ...(connectors.length ? [`claude.ai のコネクタ: ${connectors.join("、")}`] : []),
    ...(profiles.length ? [`ブラウザのサインイン(profile: ${profiles.join("、")})`] : []),
    ...(t.decisionsProposal?.enabled ? ["gbrain の MCP サーバーの接続(`~/.claude.json`)"] : []),
    ...Object.entries(t.mcpServers ?? {}).map(([name, s]) => `MCP サーバー ${name} の接続${Object.keys({ ...s.headers, ...s.env }).length ? `(${Object.keys({ ...s.headers, ...s.env }).join("、")})` : ""}`),
    ...Object.entries(accounts).filter(([k]) => !["claude", "slackBot"].includes(k)).map(([k, v]) => `${k}: ${v}`),
  ];
}

/** What the org uses that only a Mac, or this very machine, has. */
export function macOnly(tools: Tools | null): string[] {
  const t = tools ?? {};
  return [
    ...(t.runner?.localTextModel ? [`runner.localTextModel(${t.runner.localTextModel}): この Mac の Ollama で動かしている。移す先に無ければ、設定から外す`] : []),
    ...(on(t.intake?.sources?.appleNotes) ? ["intake.sources.appleNotes: Apple Notes は Mac でしか読めない"] : []),
    ...(t.sandbox?.intakeTasks ? ["sandbox.intakeTasks: 隔離した pane は macOS だけで動く。移す先では、取り込んだタスクの agent が起動しない"] : []),
    ...(t.browser?.profile ? ["browser: サインイン済みのブラウザはこの Mac にある。移す先でサインインし直す"] : []),
  ];
}

/** The commands the org's settings make this machine run, as lines for the person who reads them in. */
export function commandsOf(tools: Tools | null): string[] {
  const goals = tools?.initiatives?.import?.command;
  return [
    ...(goals ? [`この Org の設定は、runner の起動時と 1 時間ごとに次のコマンドを動かす: ${goals}`] : []),
    ...Object.entries(tools?.mcpServers ?? {}).filter(([, s]) => s.command).map(([name, s]) => `この Org の設定は、MCP サーバー ${name} として次のコマンドを動かす: ${[s.command, ...(s.args ?? [])].join(" ")}`),
  ];
}

const REMOVED = "[secret removed]";
/** The settings as they are exported. What an MCP server is given may be a token of any shape, so of each only its name,
 * its kind, the program or host it is on, and the names of its settings stay. */
export function withoutValues(text: string): string {
  const tools = JSON.parse(text) as Tools;
  if (!tools.mcpServers) return text;
  const blank = (v?: Record<string, string>) => v && Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /^\$\{\w+\}$/.test(x) ? x : REMOVED]));
  const host = (url: string) => (URL.canParse(url) ? new URL(url).origin : REMOVED);
  const servers = Object.entries(tools.mcpServers).map(([name, s]) => [
    name,
    { type: s.type, command: s.command, url: s.url && host(s.url), args: s.args && [REMOVED], headers: blank(s.headers), env: blank(s.env) },
  ]);
  return JSON.stringify({ ...tools, mcpServers: Object.fromEntries(servers) }, null, 2);
}
