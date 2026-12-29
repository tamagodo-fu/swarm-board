// Fake `herdr` / `claude` / `codex` executables placed on PATH. Each logs its argv (and the env vars
// swarm-board passes) as one JSON line, and prints a canned reply.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll } from "vitest";

export interface Call {
  bin: string;
  args: string[];
  stdin?: string;
  env: Record<string, string | undefined>;
  /** codex only: the environment its shell commands get. Like Codex 0.171, built from its own config
   * (`-c shell_environment_policy.set.NAME=VALUE`), not from the pane's environment. */
  shellEnv?: Record<string, string>;
  /** claude only: the `--mcp-config` file as it was during the call (permission bits and parsed JSON). */
  mcpConfig?: { mode: number; json: unknown };
  /** claude only: what `--settings` held at the call (the file may be removed after it). */
  settings?: Record<string, unknown>;
}

export interface Fakes {
  root: string;
  binDir: string;
  logPath: string;
  /** Environment for the runner: PATH with the fakes first, the log, and a temp HOME. No ANTHROPIC_API_KEY. */
  env: Record<string, string>;
  calls(bin?: string): Call[];
  /** Replace the reply of a fake (`{ stdout, exitCode }` per argv prefix; `contains`: only when the argv has this text). */
  reply(bin: string, argvPrefix: string, out: { stdout?: string; exitCode?: number; contains?: string; run?: string }): void;
  /** The fake herdr's live workspaces and tabs. */
  herdr(): HerdrWorld;
  /** Adds a workspace or tab the human made (the runner must not touch it). */
  seedHerdr(world: HerdrWorld): void;
  /** What herdr detects in `pane`: an agent ("claude", "codex") and its status, or no agent (null). */
  setAgent(pane: string, agent: string | null, status?: AgentStatus): void;
  /** The argv of the process in the foreground of `pane` (what `herdr pane process-info` reports). */
  setProcess(pane: string, argv: string[]): void;
  /** The text at the bottom of `pane` (what `herdr pane read` prints). */
  setTail(pane: string, text: string): void;
  /** The human closes the tab of `pane` (outside the runner). */
  closePane(pane: string): void;
  /** herdr's server stops (every herdr command fails, as after the Mac restarted) or runs again. */
  herdrDown(down: boolean): void;
}

export type AgentStatus = "working" | "blocked" | "idle" | "done" | "unknown";

export interface HerdrWorld {
  workspaces: Array<{ workspace_id: string; label: string }>;
  tabs: Array<{
    tab_id: string;
    workspace_id: string;
    label: string;
    cwd?: string;
    env?: Record<string, string>;
    agent?: string | null;
    agent_status?: AgentStatus;
    tail?: string;
    argv?: string[];
    /** Panes split off the tab's first pane (`herdr pane split`). */
    splits?: Array<{ direction?: string; ratio?: string; cwd?: string }>;
  }>;
}

// herdr keeps workspaces and tabs in herdr-world.json (ids like the real one: w9, w9:t1, w9:p1).
const HERDR_WORLD = `
function tabOfPane(pane) { return pane.replace(":p", ":t").replace(/\\.\\d+$/, ""); }
function herdrWorld(dir, args) {
  const file = path.join(dir, "herdr-world.json");
  const w = JSON.parse(fs.readFileSync(file, "utf8"));
  // Like the real herdr: options take their value as the next argument; "--name=value" is an unknown option.
  const bad = args.find((a) => /^--[a-z-]+=/.test(a));
  if (bad) return { badOption: bad };
  const opt = (name) => args.flatMap((a, i) => (a === "--" + name && i + 1 < args.length ? [args[i + 1]] : []));
  const vars = () => Object.fromEntries(opt("env").map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
  const newTab = (ws, label) => {
    w.next[ws] = (w.next[ws] || 0) + 1;
    const n = w.next[ws];
    const tab = { tab_id: ws + ":t" + n, workspace_id: ws, label, cwd: opt("cwd")[0], env: vars() };
    w.tabs.push(tab);
    return { tab: { tab_id: tab.tab_id, workspace_id: ws, label }, root_pane: { pane_id: ws + ":p" + n, tab_id: tab.tab_id } };
  };
  const [group, verb] = args;
  let result = { type: "ok" };
  if (group === "pane" && verb === "split") {
    const tab = w.tabs.find((t) => t.tab_id === tabOfPane(args[2]));
    if (!tab) return { error: { code: "pane_not_found", message: "pane " + args[2] + " not found" } };
    tab.splits = [...(tab.splits || []), { direction: opt("direction")[0], ratio: opt("ratio")[0], cwd: opt("cwd")[0] }];
    const id = args[2] + "." + tab.splits.length;
    fs.writeFileSync(file, JSON.stringify(w));
    return { id: "cli:pane:split", result: { type: "pane_info", pane: { pane_id: id, tab_id: tab.tab_id, workspace_id: tab.workspace_id } } };
  }
  if (group === "workspace" && verb === "list") result = { type: "workspace_list", workspaces: w.workspaces };
  else if (group === "workspace" && verb === "create") {
    const id = "w" + (9 + w.workspaces.length + w.closedWorkspaces);
    w.workspaces.push({ workspace_id: id, label: opt("label")[0] || "" });
    result = { workspace: { workspace_id: id }, ...newTab(id, "") };
  } else if (group === "tab" && verb === "create") result = newTab(opt("workspace")[0], opt("label")[0] || "");
  else if (group === "tab" && verb === "get") {
    const tab = w.tabs.find((t) => t.tab_id === args[2]);
    if (!tab) return { error: { code: "tab_not_found", message: "tab " + args[2] + " not found" } };
    result = { type: "tab_info", tab: { tab_id: tab.tab_id, workspace_id: tab.workspace_id, label: tab.label } };
  } else if (group === "tab" && verb === "rename") {
    const tab = w.tabs.find((t) => t.tab_id === args[2]);
    if (!tab) return { error: { code: "tab_not_found" } };
    tab.label = args.slice(3).join(" ");
  } else if (group === "pane" && verb === "get") {
    // Like the real herdr: the pane's detected agent (null when none) and its status ("unknown" without an agent).
    const tab = w.tabs.find((t) => t.tab_id === tabOfPane(args[2]));
    if (!tab) return { error: { code: "pane_not_found", message: "pane " + args[2] + " not found" } };
    const agent = tab.agent || null;
    result = { type: "pane_info", pane: { pane_id: args[2], tab_id: tab.tab_id, workspace_id: tab.workspace_id, agent, agent_status: agent ? tab.agent_status : "unknown" } };
  } else if (group === "pane" && verb === "process-info") {
    const pane = opt("pane")[0];
    const tab = w.tabs.find((t) => t.tab_id === tabOfPane(pane));
    if (!tab) return { error: { code: "pane_not_found", message: "pane " + pane + " not found" } };
    const argv = tab.argv || ["-zsh"];
    result = { type: "pane_process_info", process_info: { pane_id: pane, foreground_processes: [{ argv, pid: 100 }] } };
  } else if (group === "pane" && verb === "read") {
    // Like the real herdr: the pane's recent terminal text, printed as is (not JSON).
    const tab = w.tabs.find((t) => t.tab_id === args[2].replace(":p", ":t"));
    if (!tab) return { error: { code: "pane_not_found", message: "pane " + args[2] + " not found" } };
    return { text: tab.tail || "" };
  } else if (group === "tab" && verb === "close") {
    const tab = w.tabs.find((t) => t.tab_id === args[2]);
    if (!tab) return { error: { code: "tab_not_found" } };
    w.tabs = w.tabs.filter((t) => t !== tab);
    // Closing the last tab closes the workspace, as in herdr.
    if (!w.tabs.some((t) => t.workspace_id === tab.workspace_id)) {
      w.workspaces = w.workspaces.filter((x) => x.workspace_id !== tab.workspace_id);
      w.closedWorkspaces++;
    }
  }
  fs.writeFileSync(file, JSON.stringify(w));
  return { id: "cli:" + group + ":" + verb, result };
}
`;

/** What a fake does with a call: logs it and finds the reply (`run`: a command to run before replying). */
const ANSWER = `
const fs = require("node:fs");
const path = require("node:path");
function answer(bin, dir, stdin, args, callEnv) {
  const env = {};
  for (const k of ["SWARM_BOARD_TASK", "SWARM_BOARD_RUN", "SWARM_BOARD_AGENT", "SWARM_BOARD_DB", "SWARM_BOARD_DATABASE_URL", "SWARM_BOARD_ORG", "SWARM_BOARD_ONLY_ORG", "SWARM_BOARD_CHIEF_OF_STAFF_CALL", "ANTHROPIC_API_KEY", "MCP_CONNECTION_NONBLOCKING"]) env[k] = callEnv[k];
  const call = { bin, args, env };
  if (stdin) call.stdin = stdin;
  const mcpAt = args.indexOf("--mcp-config");
  if (mcpAt >= 0) {
    const file = args[mcpAt + 1];
    call.mcpConfig = { mode: fs.statSync(file).mode & 0o777, json: JSON.parse(fs.readFileSync(file, "utf8")) };
  }
  const settingsAt = args.indexOf("--settings");
  if (bin === "claude" && settingsAt >= 0) {
    const value = args[settingsAt + 1];
    call.settings = JSON.parse(value.startsWith("{") ? value : fs.readFileSync(value, "utf8"));
  }
  if (bin === "codex") {
    call.shellEnv = {};
    for (let i = 0; i < args.length && args[i] !== "--"; i++) {
      const m = args[i] === "-c" && /^shell_environment_policy\\.set\\.([A-Za-z_][A-Za-z0-9_]*)=([\\s\\S]*)$/.exec(args[i + 1] || "");
      if (!m) continue;
      // -c values are TOML; a value that does not parse is taken as a plain string.
      let v = m[2];
      try { v = JSON.parse(v); } catch {}
      call.shellEnv[m[1]] = String(v);
    }
  }
  fs.appendFileSync(callEnv.FAKE_LOG, JSON.stringify(call) + "\\n");
  const replies = JSON.parse(fs.readFileSync(path.join(dir, "replies.json"), "utf8"))[bin] || [];
  const joined = args.join(" ");
  const hit = replies.find((r) => joined.startsWith(r.prefix) && (!r.contains || joined.includes(r.contains) || (call.stdin || "").includes(r.contains)));
  if (bin === "herdr" && fs.existsSync(path.join(dir, "herdr-down"))) {
    return { code: 1, stderr: JSON.stringify({ error: { code: "server_not_running", message: "no herdr server is running" } }) };
  }
  if (!hit && bin === "herdr") {
    // Like the real herdr, "pane run" runs the command in the pane's shell (the tab's --env on top of the
    // server's environment) and prints nothing when it succeeds.
    if (args[0] === "pane" && args[1] === "run") {
      const w = JSON.parse(fs.readFileSync(path.join(dir, "herdr-world.json"), "utf8"));
      const tab = w.tabs.find((t) => t.tab_id === tabOfPane(args[2]));
      if (!tab) return { code: 1, stderr: JSON.stringify({ error: { code: "pane_not_found" } }) };
      // A pane keeps a never-ending command (the Chief of Staff's tail -F) running on its own; the fake only records it.
      return /^tail /.test(args[3] || "") ? {} : { run: args.slice(3).join(" "), runEnv: tab.env };
    }
    const out = herdrWorld(dir, args);
    if (out.badOption) return { code: 2, stderr: "unknown option: " + out.badOption + "\\n" };
    if (out.text !== undefined) return { stdout: out.text };
    return out.error ? { code: 1, stderr: JSON.stringify(out) } : { stdout: JSON.stringify(out) };
  }
  // A reply may first run a command, as the model's tool call would (e.g. the Chief of Staff's sb).
  return hit ? { run: hit.run, stdout: hit.stdout, code: hit.exitCode } : {};
}
` + HERDR_WORLD;

// The runner calls these commands some ten times a test, and starting node for each was most of the suite's time. So a
// fake is a small Perl program that asks a thread of the test process for the answer: still a process found on PATH, with
// real arguments, environment, stdin, output and exit code. A thread, to answer also while a test waits in execFileSync.
const script = (socket: string) => `#!/usr/bin/perl
use Socket;
my ($dir, $bin) = $0 =~ m{^(.*)/([^/]+)$};
my $s;
socket($s, PF_UNIX, SOCK_STREAM, 0) && connect($s, sockaddr_un('${socket}')) or die "fake $bin: $!";
# Like the real one, claude reads its prompt from stdin when it is not an argument (after "--").
# With --input-format its stdin is a conversation the caller keeps open: this one leaves without reading it.
my %given = map { $_ => 1 } @ARGV;
my $stdin = $bin eq "claude" && $given{"-p"} && !$given{"--"} && !$given{"--input-format"} ? do { local $/; <STDIN> } : "";
my $call = join("\\0", $bin, $dir, $stdin, scalar(@ARGV), @ARGV, map { "$_=$ENV{$_}" } keys %ENV);
while (length $call) { my $n = syswrite($s, $call) or die "fake $bin: $!"; substr($call, 0, $n) = ""; }
shutdown($s, 1);
my ($code, $out, $err, $run, @env) = split /\\0/, do { local $/; <$s> }, -1;
if (length $run) {
  my $pid = fork;
  if (!$pid) {
    open STDIN, "<", "/dev/null"; open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null";
    for (@env) { $ENV{$1} = $2 if /^([^=]+)=(.*)$/s; }
    exec "/bin/sh", "-c", $run;
  }
  waitpid $pid, 0;
}
print $out;
print STDERR $err;
exit $code;
`;
const THREAD = `${ANSWER}
const { workerData } = require("node:worker_threads");
require("node:net").createServer({ allowHalfOpen: true }, (c) => {
  const chunks = [];
  c.on("data", (d) => chunks.push(d));
  c.on("end", () => {
    const [bin, dir, stdin, n, ...rest] = Buffer.concat(chunks).toString().split("\\0");
    const env = Object.fromEntries(rest.slice(Number(n)).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
    let out;
    try { out = answer(bin, dir, stdin, rest.slice(0, Number(n)), env); } catch (e) { out = { code: 1, stderr: String(e.stack) }; }
    c.end([out.code || 0, out.stdout || "", out.stderr || "", out.run || "", ...Object.entries(out.runEnv || {}).map(([k, v]) => k + "=" + v)].join("\\0"));
  });
}).listen(workerData.socket, () => { Atomics.store(workerData.ready, 0, 1); Atomics.notify(workerData.ready, 0); });
`;
let threadSocket: string | undefined;
/** The socket where this test file's thread listens; started by the first call. */
function answers(): string {
  if (threadSocket) return threadSocket;
  const dir = mkdtempSync(join(tmpdir(), "sb-fakes-"));
  roots.push(dir);
  const socket = join(dir, "s");
  const ready = new Int32Array(new SharedArrayBuffer(4));
  new Worker(THREAD, { eval: true, workerData: { socket, ready } }).unref();
  if (Atomics.wait(ready, 0, 0, 20_000) === "timed-out") throw new Error("the fakes did not start");
  return (threadSocket = socket);
}


const DEFAULT_REPLIES: Record<string, Array<{ prefix: string; stdout?: string; exitCode?: number; contains?: string; run?: string }>> = {
  herdr: [],
  claude: [
    {
      prefix: "-p",
      // Like the real claude -p --output-format json: an array of messages ending with the result.
      stdout: JSON.stringify([{ type: "system", subtype: "init", session_id: "chief-of-staff-session-1" }, { type: "result", session_id: "chief-of-staff-session-1", result: '{"order":[],"say":""}' }]),
    },
  ],
  codex: [],
  grok: [],
  "cursor-agent": [],
};

// Every temp root this test file made; removed once the file's tests are done.
const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

export function makeFakes(): Fakes {
  const root = mkdtempSync(join(tmpdir(), "sb-runner-"));
  roots.push(root);
  const binDir = join(root, "bin");
  mkdirSync(binDir);
  const logPath = join(root, "calls.jsonl");
  writeFileSync(logPath, "");
  const replies = structuredClone(DEFAULT_REPLIES);
  const save = () => writeFileSync(join(binDir, "replies.json"), JSON.stringify(replies));
  save();
  const worldPath = join(binDir, "herdr-world.json");
  writeFileSync(worldPath, JSON.stringify({ workspaces: [], tabs: [], next: {}, closedWorkspaces: 0 }));
  const readWorld = () => JSON.parse(readFileSync(worldPath, "utf8"));
  for (const bin of Object.keys(DEFAULT_REPLIES)) {
    const p = join(binDir, bin);
    writeFileSync(p, script(answers()));
    chmodSync(p, 0o755);
  }
  return {
    root,
    binDir,
    logPath,
    env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, FAKE_LOG: logPath, HOME: join(root, "home") },
    calls(bin) {
      const all = readFileSync(logPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Call);
      return bin ? all.filter((c) => c.bin === bin) : all;
    },
    reply(bin, prefix, out) {
      replies[bin] = [{ prefix, ...out }, ...(replies[bin] ?? [])];
      save();
    },
    herdr() {
      const { workspaces, tabs } = readWorld();
      return { workspaces, tabs };
    },
    seedHerdr(seed) {
      const w = readWorld();
      for (const t of seed.tabs) {
        const n = Number(t.tab_id.split(":t")[1]);
        w.next[t.workspace_id] = Math.max(w.next[t.workspace_id] ?? 0, n);
      }
      writeFileSync(worldPath, JSON.stringify({ ...w, workspaces: [...w.workspaces, ...seed.workspaces], tabs: [...w.tabs, ...seed.tabs] }));
    },
    setAgent(pane, agent, status = "working") {
      const w = readWorld();
      const tabId = pane.replace(":p", ":t");
      const tabs = w.tabs.map((t: HerdrWorld["tabs"][number]) => (t.tab_id === tabId ? { ...t, agent, agent_status: status } : t));
      writeFileSync(worldPath, JSON.stringify({ ...w, tabs }));
    },
    herdrDown(down) {
      const flag = join(binDir, "herdr-down");
      if (down) writeFileSync(flag, "");
      else rmSync(flag, { force: true });
    },
    setProcess(pane, argv) {
      const w = readWorld();
      const tabId = pane.replace(":p", ":t");
      const tabs = w.tabs.map((t: HerdrWorld["tabs"][number]) => (t.tab_id === tabId ? { ...t, argv } : t));
      writeFileSync(worldPath, JSON.stringify({ ...w, tabs }));
    },
    setTail(pane, text) {
      const w = readWorld();
      const tabId = pane.replace(":p", ":t");
      const tabs = w.tabs.map((t: HerdrWorld["tabs"][number]) => (t.tab_id === tabId ? { ...t, tail: text } : t));
      writeFileSync(worldPath, JSON.stringify({ ...w, tabs }));
    },
    closePane(pane) {
      const w = readWorld();
      const tabId = pane.replace(":p", ":t");
      writeFileSync(worldPath, JSON.stringify({ ...w, tabs: w.tabs.filter((t: HerdrWorld["tabs"][number]) => t.tab_id !== tabId) }));
    },
  };
}
