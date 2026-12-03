// An agent must not answer its own asks. In a swarm-board pane these are refused outright (no ask, no grant):
// writes to the board's local API, the person's `sb` commands, direct access to the ledger, and keys typed into a
// terminal pane (they could answer a permission dialog). This reads the
// text of a call, so it stops the plain ways, not every way (a script file, a built-up string); it is no sandbox.
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { commands, curlWrites, OPAQUE, unquote } from "./shell-write.ts";

export interface BoardAddress {
  /** The SQLite ledger file, or null when the ledger is Postgres. */
  dbPath: string | null;
  dbUrl: string | null;
  /** The local server's port. */
  port: number;
}

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);
const API_PATH = /^\/api\/(?:tasks|orgs|initiative-drafts|messages)\b/;

/** A host that is this machine, after URL parsing has made its numeric spellings (127.1, 2130706433) alike. */
function isLoopback(hostname: string): boolean {
  const h = hostname.replace(/\.$/, "");
  return h === "localhost" || h.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(h) || ["0.0.0.0", "[::1]", "[::]"].includes(h) || h.startsWith("[::ffff:7f");
}

function localUrl(token: string): URL | null {
  try {
    const url = new URL(token.includes("://") ? token : `http://${token}`);
    return isLoopback(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** A loopback host as written inside other syntax (socat's TCP:host:port, /dev/tcp/host/port, curl --resolve). */
const LITERAL = "(?:127\\.\\d+\\.\\d+\\.\\d+|localhost|\\[::1\\]|0\\.0\\.0\\.0)";
const embedded = (port: number) => new RegExp(`${LITERAL}[:/\\s,]+${port}(?!\\d)|:${port}:${LITERAL}`, "i");

/** Whether the text addresses the board: this machine on its port (or, with `apiPath`, its API on any port). */
function reachesBoard(text: string, port: number, apiPath: boolean): boolean {
  // URL parsing sees through numeric spellings; the plain pattern sees addresses that are not URLs. Either counts.
  if (embedded(port).test(text)) return true;
  const tokens = text.split(/[\s'"`()<>=,;|&{}]+/).filter(Boolean);
  return tokens.some((token, i) => {
    const url = localUrl(token);
    if (!url) return false;
    // The host and the port may be given apart (`nc 127.0.0.1 4517`, a socket's address pair).
    return url.port === String(port) || tokens[i + 1] === String(port) || (apiPath && API_PATH.test(url.pathname));
  });
}

const HUMAN_VERBS = "(?:tasks\\s+(?:go|reject|archive|done|move|snooze|undo|model|effort)|initiatives\\s+(?:create|update|post|approve|reject|assign))\\b";
const HUMAN_SB = new RegExp(`(?:^|[\\s/;&|(\`=])(?:sb|swarm-board|bin\\.ts)\\s+(?:${HUMAN_VERBS}|chief-of-staff\\s+\\w|init\\b|backup\\b|restore\\b)|\\$\\{?\\w+\\}?\\s+${HUMAN_VERBS}`);
const HUMAN_MCP = /^(tasks_(go|reject|archive|done|move|snooze|undo)|initiatives_(create|update|post_update|approve_draft|reject_draft|assign))$/;
const OWN_SERVERS = new Set(["swarm-board", "swarm_board"]);
const BROWSER = /browser|chrome|playwright|puppeteer|pw[-_]|cua/i;
/** JavaScript given on the command line or on stdin, and what in it reaches the ledger past `sb`. */
const INLINE_JS =
  /\b(?:node|bun|tsx|ts-node)\s+(?:-\w*[ep]\b|--eval\b|--print\b)|\bdeno\s+eval\b|\b(?:node|deno|bun|tsx|ts-node)\b[^\n]*<<|\|\s*(?:node|deno|bun|tsx)\b/;
/** Names only code uses (a package name alone also appears in `pnpm --filter`), for any other string run as code. */
const STORE_CALLS = /openStoreFromEnv|open(?:Sqlite|Postgres)Store|runCli/;
const LEDGER_CODE = /@swarm-board\/|openStoreFromEnv|open(?:Sqlite|Postgres)Store|runCli|packages\/(?:core|cli)\/src/;
const PG_CLIENTS = new Set(["psql", "pgcli", "pg_dump", "pg_dumpall", "pg_restore", "dropdb"]);
const INLINE_SCRIPT = /\b(python[\d.]*|node|ruby|perl|deno|bun|php)\b[^\n]*<<|\|\s*(python[\d.]*|node|ruby|perl|sh|bash|zsh)\b/;

function writesToServer(line: string): boolean {
  if (OPAQUE.test(line) || INLINE_SCRIPT.test(line) || /\/dev\/(?:tcp|udp)\//.test(line)) return true;
  return commands(line).some(([cmd, ...args]) => {
    if (cmd === "curl") return curlWrites(args);
    if (cmd === "wget") return args.some((a) => /^--(post|method|body)/.test(a));
    if (cmd === "http" || cmd === "https" || cmd === "xh") return args.some((a) => /^(POST|PUT|PATCH|DELETE)$|^[\w-]+:?=/.test(a));
    return ["nc", "ncat", "socat", "telnet"].includes(cmd ?? "");
  });
}

/** A Postgres client given the ledger's database name. */
function aimsAtDatabase(line: string, dbUrl: string): boolean {
  const name = databaseName(dbUrl);
  const words = line.split(/[\s'"=\/]+/);
  return !!name && words.includes(name) && commands(line).some(([cmd]) => PG_CLIENTS.has(cmd ?? ""));
}

function databaseName(dbUrl: string): string | null {
  try {
    return new URL(dbUrl).pathname.slice(1) || null;
  } catch {
    return null;
  }
}

const KEYS_INTO_PANE: Record<string, string[]> = { pane: ["send-keys", "send-text", "run"], agent: ["send-keys", "prompt", "start"] };
const KEYS_IN_TEXT = /\bherdr\b.*\b(send-keys|send-text|pane\s+run|agent\s+prompt)\b|\btmux\b.*\bsend(-keys)?\b|\bkeystroke\b|\bkey code\b/;

/** Whether the line types into a terminal: the keys can answer the permission dialog an agent's pane shows. */
function typesIntoPane(line: string): boolean {
  // The multiplexer's own socket takes the same keys.
  if (/herdr\.sock\b|\$\{?HERDR_SOCKET_PATH\b/.test(line)) return true;
  if ((OPAQUE.test(line) || INLINE_SCRIPT.test(line)) && KEYS_IN_TEXT.test(line)) return true;
  return commands(line).some(([cmd, ...args]) => {
    // tmux takes any unambiguous prefix of a command (send-k, pasteb).
    if (cmd === "tmux") return args.some((a) => /^(send|paste)/.test(a));
    if (cmd !== "herdr") return false;
    const words = args.filter((a) => !a.startsWith("-"));
    return words.some((a, i) => KEYS_INTO_PANE[a]?.includes(words[i + 1] ?? ""));
  });
}

const SCRIPT_RUNNERS = new Set(["node", "bun", "deno", "tsx", "ts-node", "npx", "bunx", "pnpm", "yarn", "npm"]);
const GUARD_NAME = /(^|\/)sb-guard(\.ts)?$/;

/** Whether the line runs the guard itself: fed a made-up hook input, it would write that to the ledger. */
function runsGuard(line: string): boolean {
  return commands(line).some(([cmd = "", ...args]) => GUARD_NAME.test(cmd) || (SCRIPT_RUNNERS.has(cmd) && args.some((a) => GUARD_NAME.test(a))));
}

/** Whether the line names the ledger file, by its path or from its folder. */
function namesLedger(line: string, board: BoardAddress): boolean {
  if (/\$\{?SWARM_BOARD_(DB|DATABASE_URL)\b/.test(line)) return true;
  if (board.dbUrl && (line.includes(board.dbUrl) || aimsAtDatabase(line, board.dbUrl))) return true;
  const home = homedir();
  const folders = [".local/state/swarm-board"];
  const own = board.dbPath ? dirname(board.dbPath) : ".";
  if (own !== ".") folders.push(own, ...(own.startsWith(`${home}/`) ? ["~", "$HOME", "${HOME}"].map((h) => h + own.slice(home.length)) : []));
  const name = board.dbPath?.split("/").pop() ?? "board.db";
  return folders.some((f) => line.includes(f) && (line.includes(`${f}/*`) || line.split(f).join(" ").includes(name)));
}

function shellRefusal(raw: string, board: BoardAddress): string | null {
  const line = unquote(raw.replace(/\\\n/g, " "));
  if (HUMAN_SB.test(line) || /\bSWARM_BOARD_MCP_HUMAN=/.test(line)) return "an sb operation only the person runs";
  // A helper runs under the guard as this run: its variables come from the runner's record, and are not to be
  // bent on the way (another ledger, Slack sent without asking, no task).
  const helperAt = Math.max(-1, ...[...line.matchAll(/\bsb\s+helper\b/g)].map((m) => m.index!));
  // Only what comes before it (the last one, of several) sets its variables: the request after it may well say
  // "export" or "source".
  const before = helperAt < 0 ? "" : line.slice(0, helperAt);
  if (helperAt >= 0 && /\b(?!SWARM_BOARD_RUN=)SWARM_BOARD_\w*=|\b(PATH|HERDR_PANE_ID)=|\benv\s+-[ui]\b|\b(unset|export|declare|typeset|source|readonly)\b|printf\s+-v|(^|[;&|(]\s*)\.\s/.test(before)) {
    return "starting a helper with the task's variables changed";
  }
  if (runsGuard(line)) return "running the guard by hand";
  if (typesIntoPane(line)) return "typing into a terminal pane (it can answer a permission dialog)";
  if ((INLINE_JS.test(line) && LEDGER_CODE.test(line)) || (OPAQUE.test(line) && STORE_CALLS.test(line))) return "opening the ledger from a script";
  if (reachesBoard(line, board.port, true) && writesToServer(raw)) return "a write to the board's local server";
  if (namesLedger(line, board)) return "direct access to the ledger";
  return null;
}

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** What of the person's this call would do, or null. */
export function selfApproval(toolName: string | undefined, input: Record<string, unknown> | undefined, board: BoardAddress): string | null {
  if (!toolName) return null;
  if (SHELL_TOOLS.has(toolName)) {
    const c = input?.command;
    return shellRefusal(Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "", board);
  }
  if (toolName.startsWith("mcp__")) {
    const [, server = "", op = ""] = toolName.split("__");
    if (OWN_SERVERS.has(server)) return HUMAN_MCP.test(op) ? "a swarm-board tool only the person uses" : null;
    return BROWSER.test(toolName) && strings(input).some((s) => reachesBoard(s, board.port, false)) ? "opening the board in a browser" : null;
  }
  const db = board.dbPath;
  if (!db) return null;
  const paths = [input?.file_path, input?.path, input?.notebook_path].filter((p): p is string => typeof p === "string");
  const hit = paths.map((p) => resolve(p.replace(/^~(?=\/)/, homedir()))).some((p) => p === db || p.startsWith(`${db}-`));
  return hit ? "direct access to the ledger" : null;
}
