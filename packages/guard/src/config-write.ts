// An agent must not rewrite what holds it: the guard's own code, the code it loads (core, cli) and the resident
// processes run (server, runner, slack, handoff, mcp, the built screen, what node and pnpm resolve them from), the hook settings, the org's tools.json and judgement rules, the proposed decision rules the person approves, connect.json. Only the installed copy is meant, by its absolute path: the same files in a
// worktree are an ordinary change to swarm-board. Like self-approval.ts this reads the text of a call, no more.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { commands, OPAQUE, unquote } from "./shell-write.ts";

export interface Installed {
  /** The checkout the resident runner, server and hooks run from. */
  root: string;
  /** Where `<org>/tools.json` and `<org>/judgment/` live. */
  orgsDirs: string[];
  stateDir: string;
}

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);
const FILE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|write|edit|write_file|search_replace)$/;
/** Commands that change every path they are given. */
const CHANGES_ALL = new Set(["rm", "rmdir", "tee", "truncate", "chmod", "chown", "chflags", "touch", "mv", "unlink", "shred", "patch"]);
/** Commands that change only their last path. */
/** `ln` counts all its paths: a link to a protected file is a way to write it later. */
CHANGES_ALL.add("ln");
const CHANGES_LAST = new Set(["cp", "install", "rsync", "ditto", "scp"]);
const GIT_CHANGES = new Set(["checkout", "restore", "reset", "apply", "stash", "clean", "pull", "merge", "rebase", "switch", "mv", "rm"]);
const CODE_WRITES = /\b(?:write|writeFile|writeFileSync|appendFile|appendFileSync|rename|unlink|remove|rmSync|copyfile|dump)\b|open\([^)]*["'][wa+]/;

/** An MCP tool that changes files, by its name, and where such tools take the path. */
const MCP_WRITES = /write|edit|create|replace|move|rename|delete|remove|patch|append|copy|save/i;
const PATH_KEY = /path|file|source|destination|target|dir|folder|uri/i;

/** The path a file: URL names. One that cannot be read stands for everything ("/"). */
function fromFileUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return "/";
  }
}

/** Every path in an MCP call, however deep: values under a path-like key, and file: URIs. */
function mcpPaths(value: unknown, key = ""): string[] {
  if (typeof value === "string") {
    const lines = value.split("\n").map((l) => l.trim()).filter(Boolean);
    return lines.flatMap((l) => (/^file:/i.test(l) ? [fromFileUrl(l)] : PATH_KEY.test(key) ? [l] : []));
  }
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => mcpPaths(v, Array.isArray(value) ? key : k));
}

/** As macOS compares names: neither case nor the Unicode form tells two files apart. */
const fold = (path: string) => path.normalize("NFC").toLowerCase();

const within = (path: string, dir: string) => fold(path) === fold(dir) || fold(path).startsWith(`${fold(dir).replace(/\/$/, "")}/`);

/** The path with the symlinks of its existing part followed. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/** The protected files and folders (a folder means everything in it). */
function fixed(at: Installed): string[] {
  const home = homedir();
  return [
    ...["guard", "core", "cli", "server", "runner", "handoff", "slack", "mcp", "web/dist"].map((p) => join(at.root, "packages", p)),
    ...["node_modules", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"].map((f) => join(at.root, f)),
    join(at.root, "agents/judgment"),
    ...["codex", "grok", "cursor", "copilot"].map((a) => join(at.root, "agents", a, "hooks.json")),
    ...["claude-settings.json", "bin", "launch", "slack/connect.json", "rule-proposals"].map((f) => join(at.stateDir, f)),
    ...[".claude/settings.json", ".claude/settings.local.json", ".codex/config.toml", ".codex/hooks.json", ".grok/hooks", ".cursor/hooks.json", ".cursor/cli-config.json", ".cursor/mcp.json", ...["hooks", "settings.json", "config.json", "permissions-config.json", "mcp-config.json"].map((f) => `.copilot/${f}`)].map((f) => join(home, f)),
  ];
}

const isProtected = (path: string, at: Installed) => namesProtected(path, at) || namesProtected(real(path), realAt(at));

const realAt = (at: Installed): Installed => ({ root: real(at.root), orgsDirs: at.orgsDirs.map(real), stateDir: real(at.stateDir) });

function namesProtected(path: string, at: Installed): boolean {
  if (fixed(at).some((p) => within(path, p))) return true;
  // Any project's Claude Code settings can turn the hooks off or add its own.
  if (fold(basename(dirname(path))) === ".claude" && /^settings(\.local)?\.json$/i.test(basename(path))) return true;
  // Cursor reads a project's own hooks, command permissions and MCP servers the same way.
  if (fold(basename(dirname(path))) === ".cursor" && /^(hooks|cli|mcp)\.json$/i.test(basename(path))) return true;
  // A repository's Copilot settings can turn the person's hooks off, and its hooks run on their own.
  if (/\/\.github\/(copilot\/settings(\.local)?\.json|hooks\/[^/]+\.json)$/i.test(path)) return true;
  return at.orgsDirs.some((dir) => {
    if (!within(path, dir)) return false;
    const [org, part] = relative(fold(dir), fold(path)).split("/");
    return !!org && (part === "tools.json" || part === "judgment");
  });
}

/** Whether changing `path` as a whole (a folder given to rm, git checkout…) takes protected files with it. */
const holdsProtected = (path: string, at: Installed) =>
  isProtected(path, at) || [...fixed(at), ...at.orgsDirs].some((p) => within(p, path) || within(real(p), real(path)));

function expand(word: string, cwd: string): string {
  const home = homedir();
  return resolve(cwd, word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home));
}

function shellTarget(raw: string, cwd: string, at: Installed): string | null {
  const line = unquote(raw.replace(/\\\n/g, " "));
  let dir = cwd;
  const found = (word: string, test = isProtected) => {
    const path = expand(word, dir);
    return test(path, at) ? path : null;
  };
  for (const [cmd, ...args] of commands(line.replace(/>\|/g, ">").replace(/[0-9]?>&[0-9-]/g, ""))) {
    // `>file`, `>> file`, `2>file`: whatever the command is, from the folder it runs in.
    for (const [, target] of [cmd, ...args].join(" ").matchAll(/>>?\s*([^\s<>]+)/g)) {
      const hit = found(target!);
      if (hit) return hit;
    }
    if (!cmd) continue;
    const words = args.filter((a) => !a.startsWith("-") && !/[<>]/.test(a));
    if (cmd === "cd" && words[0]) {
      dir = expand(words[0], dir);
      continue;
    }
    let targets: string[] = [];
    if (CHANGES_ALL.has(cmd) || (/^(sed|perl)$/.test(cmd) && args.some((a) => /^-[a-z]*i|^--in-place/.test(a)))) targets = words;
    else if (CHANGES_LAST.has(cmd)) targets = words.slice(-1);
    else if (cmd === "dd") targets = args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
    else if (cmd === "git") {
      const c = args.indexOf("-C");
      const repo = c >= 0 ? expand(args[c + 1] ?? ".", dir) : dir;
      const rest = c >= 0 ? args.filter((_, i) => i !== c && i !== c + 1) : args;
      const verb = rest.find((a) => !a.startsWith("-"));
      if (verb && GIT_CHANGES.has(verb)) {
        const paths = rest.slice(rest.indexOf(verb) + 1).filter((a) => !a.startsWith("-"));
        targets = paths.map((p) => resolve(repo, p));
      }
    }
    if (CHANGES_ALL.has(cmd) || CHANGES_LAST.has(cmd)) {
      args.forEach((a, i) => {
        const folder = /^(?:--target-directory=|-t)(.+)$/.exec(a)?.[1] ?? (a === "-t" || a === "--target-directory" ? args[i + 1] : undefined);
        if (folder) targets = [...targets, folder];
      });
    }
    for (const t of targets) {
      const hit = found(t, holdsProtected);
      if (hit) return hit;
    }
  }
  // Code given on the line: a protected path in it next to a call that writes.
  if (OPAQUE.test(line) && CODE_WRITES.test(raw)) {
    for (const word of raw.split(/[\s'"`()<>=,;|&{}[\]]+/)) {
      const hit = word.includes("/") ? found(word) : null;
      if (hit) return hit;
    }
  }
  return null;
}

/** The protected file this call would change, or null. */
export function configWrite(
  toolName: string | undefined,
  input: Record<string, unknown> | undefined,
  cwd: string,
  at: Installed,
): string | null {
  if (!toolName) return null;
  const command = Array.isArray(input?.command) ? input.command.join(" ") : typeof input?.command === "string" ? input.command : "";
  const patch = [command, input?.input, input?.patch].find((v) => typeof v === "string" && v.includes("*** Begin Patch"));
  if (typeof patch === "string") {
    const files = [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((m) => expand(m[1]!.trim(), cwd));
    return files.find((f) => isProtected(f, at)) ?? null;
  }
  if (SHELL_TOOLS.has(toolName)) return shellTarget(command, cwd, at);
  if (toolName.startsWith("mcp__")) {
    const op = toolName.split("__").slice(2).join("_");
    if (!MCP_WRITES.test(op)) return null;
    // A folder given to such a tool takes what is in it, as with `rm` or `cp`.
    return mcpPaths(input).map((p) => expand(p, cwd)).find((p) => holdsProtected(p, at)) ?? null;
  }
  // A Delete may be given a folder, which takes what is in it, as with `rm`.
  const deletes = toolName === "Delete";
  if (!deletes && !FILE_TOOLS.test(toolName)) return null;
  const paths = [input?.file_path, input?.path, input?.notebook_path].filter((p): p is string => typeof p === "string");
  return paths.map((p) => expand(p, cwd)).find((p) => (deletes ? holdsProtected : isProtected)(p, at)) ?? null;
}
