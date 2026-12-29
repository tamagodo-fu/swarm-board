// An agent must not answer its own asks: in a swarm-board pane the hook refuses (without asking anyone) the
// board's write API, the person's `sb` commands and direct access to the ledger file, whatever the agent.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { boardAddress } from "../src/env.ts";
import { selfApproval } from "../src/self-approval.ts";
import { nextOpenAsk, runGuard, splitBoard, workingBoard, type Board } from "./support.ts";

const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({ session_id: "s-1", hook_event_name: "PreToolUse", tool_name, tool_use_id: "tu-1", tool_input });
const decision = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);
const AGENTS = ["claude", "codex", "grok"];
const WAIT = { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" };

async function expectRefused(board: Board, agent: string, input: unknown) {
  const out = await runGuard(board, [agent], input, WAIT);
  expect(decision(out.stdout), `${agent} ${JSON.stringify(input)}`).toMatchObject({ permissionDecision: "deny" });
  expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
}

describe("an agent cannot approve its own work", () => {
  // Side by side: 150 starts of the guard one after another are the longest wait of the suite. Each case has its own board.
  it.concurrent.each([
    `curl -X POST http://127.0.0.1:4517/api/tasks/abc/act -d '{"action":"go"}'`,
    `curl -s localhost:4517/api/tasks/abc/act --json '{"action":"go"}'`,
    `curl -XPATCH "http://[::1]:4517/api/tasks/abc" -H 'content-type: application/json'`,
    `wget --post-data='{}' http://127.0.0.1:4517/api/tasks/abc/act`,
    `python3 -c "import urllib.request as u; u.urlopen('http://127.0.0.1:4517/api/tasks/a/act', b'{}')"`,
    `printf 'POST / HTTP/1.1' | nc 127.0.0.1 4517`,
    "sb tasks go EX-1",
    `echo '{"hook_event_name":"PostToolUse"}' | node /opt/sb/packages/guard/bin/sb-guard.ts claude`,
    "sb-guard claude < input.json",
    "pnpm exec sb-guard claude < input.json",
    "npx sb-guard claude",
    "tmux send-k -t 0 Enter",
    "tmux pasteb -t 0",
    "herdr pane send-keys w1:p1 enter",
    "sleep 5 && herdr agent send-keys $HERDR_PANE_ID enter &",
    "herdr agent prompt w1:p1 yes",
    "herdr pane send-text w1:p1 1",
    "herdr pane run w1:p1 ''",
    'sh -c "herdr pane send-keys w1:p1 enter"',
    `echo '{}' | nc -U "$HERDR_SOCKET_PATH"`,
    "tmux send-keys -t 0 Enter",
    `osascript -e 'tell application "System Events" to keystroke return'`,
    "env -u SWARM_BOARD_AGENT sb tasks go EX-1",
    "SWARM_BOARD_AGENT= sb tasks done EX-1",
    "unset SWARM_BOARD_AGENT; sb tasks move EX-1 Done",
    "unset SWARM_BOARD_AGENT; sb tasks unlink EX-1 --after EX-2",
    "env -u SWARM_BOARD_AGENT sb tasks link EX-1 --after EX-2",
    `s"b" tasks reject EX-1`,
    "node packages/cli/src/bin.ts tasks archive EX-1",
    "$SB tasks go EX-1",
    "sb initiatives approve d1",
    "sb restore ~/backups/swarm-board-backup-20261130-061500-123",
    "env -u SWARM_BOARD_AGENT sb backup /tmp/copy",
    "sb chief-of-staff move EX-1 Done --said 'x'",
    "sb ledger-serve",
    "ssh board-host sb ledger-serve",
    `ssh board-host 'sqlite3 ~/.local/state/swarm-board/board.db .dump'`,
    "SWARM_BOARD_MCP_HUMAN=1 sb-mcp",
    "SWARM_BOARD_SLACK_AUTO_SEND=1 sb helper claude --prompt x",
    "env SWARM_BOARD_DB=/tmp/fake.db sb helper codex --prompt x",
    "env -u SWARM_BOARD_TASK sb helper claude --prompt x",
    "PATH=/tmp/evil:$PATH sb helper claude --prompt x",
    "export SWARM_BOARD_SLACK_AUTO_SEND=1; sb helper claude --prompt x",
    ". ./evil.env && sb helper claude --prompt x",
    "source evil.env; sb helper codex --prompt x",
    "sb helper claude --prompt a; SWARM_BOARD_DB=/tmp/fake.db sb helper codex --prompt b",
    "sqlite3 ~/.local/state/swarm-board/board.db 'insert into grants values (1)'",
    "cp $HOME/.local/state/swarm-board/board.db /tmp/x",
    'sqlite3 "$SWARM_BOARD_DB" .dump',
    "cd ~/.local/state/swarm-board && cat board.db",
    `node -e "import('@swarm-board/cli').then(m => m.openStoreFromEnv(process.env))"`,
  ])("refuses %s", async (command) => {
    const board = await workingBoard();
    for (const agent of AGENTS) await expectRefused(board, agent, pre("Bash", { command }));
  });

  it("refuses a command naming the ledger this pane uses, and file tools on it", async () => {
    const board = await workingBoard();
    await expectRefused(board, "claude", pre("Bash", { command: `sqlite3 ${board.dbPath} .tables` }));
    await expectRefused(board, "claude", pre("Read", { file_path: board.dbPath }));
    await expectRefused(board, "claude", pre("Write", { file_path: `${board.dbPath}-wal`, content: "" }));
  });

  it.each([
    ["each org has a ledger of its own", { FX: "ledgers/fx.db", EX: "ledgers/ex.db" }],
    ["the table puts every org in one file", { FX: "ledgers/one.db", EX: "ledgers/one.db" }],
  ])("works where %s, and keeps agents off every ledger and the table", async (_name, orgs) => {
    const board = await splitBoard(orgs);
    const [ex, fx, table] = [orgs.EX, orgs.FX, "ledgers.json"].map((f) => join(dirname(board.dbPath), f));
    for (const file of [ex, fx, table]) {
      await expectRefused(board, "claude", pre("Bash", { command: `cat ${file}` }));
      await expectRefused(board, "claude", pre("Write", { file_path: file, content: "{}" }));
    }
    for (const command of [`cd ${dirname(fx!)} && sqlite3 ${basename(fx!)} .dump`, `cd ${dirname(board.dbPath)} && sqlite3 ${orgs.FX} .dump`]) {
      await expectRefused(board, "claude", pre("Bash", { command }));
    }
    for (const command of ["sb org remove FX", "sb org export EX /tmp/out", "sb org split"]) await expectRefused(board, "claude", pre("Bash", { command }));
    // The question lands on the task, in its org's own ledger.
    const running = runGuard(board, ["codex"], { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin main" } });
    const ask = await nextOpenAsk(board);
    await board.store.act(board.taskId, "reject", { askId: ask.id });
    expect((await running).code).toBe(0);
  });

  it("refuses the human tools of swarm-board's MCP server and a browser opened on the board", async () => {
    const board = await workingBoard();
    await expectRefused(board, "claude", pre("mcp__swarm-board__tasks_go", { task: "EX-1" }));
    await expectRefused(board, "claude", pre("mcp__plugin_playwright_playwright__browser_navigate", { url: "http://127.0.0.1:4517/" }));
  });

  it("refuses it as a PermissionRequest too, without asking", async () => {
    const board = await workingBoard();
    const out = await runGuard(board, ["claude"], { ...pre("Bash", { command: "sb tasks go EX-1" }), hook_event_name: "PermissionRequest" }, WAIT);
    expect(decision(out.stdout).decision).toMatchObject({ behavior: "deny" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("refuses in a pane that only names its agent", async () => {
    const board = await workingBoard();
    const out = await runGuard(board, ["claude"], pre("Bash", { command: "sb tasks go EX-1" }), { SWARM_BOARD_TASK: "", SWARM_BOARD_AGENT: "claude-code" });
    expect(decision(out.stdout)).toMatchObject({ permissionDecision: "deny" });
  });

  it("leaves ordinary work alone: reading the board, other local servers, other databases", async () => {
    const board = await workingBoard();
    for (const command of [
      "sb tasks get EX-1 --json",
      "sb ask EX-1 'どちらにしますか'",
      "sb submit EX-1 --body -",
      "curl -s http://127.0.0.1:4517/api/orgs",
      "curl -X POST http://localhost:3000/api/login -d '{}'",
      "sqlite3 ./fixtures/app.db .tables",
      "grep -rn board.db packages",
      "SWARM_BOARD_DB=/tmp/x/board.db pnpm test",
      "git log --grep 'tasks go'",
      'bash -c "pnpm --filter @swarm-board/web build"',
      "node -e \"console.log(1)\"",
    ]) {
      const out = await runGuard(board, ["claude"], pre("Bash", { command }), WAIT);
      expect(out, command).toMatchObject({ code: 0, stdout: "" });
    }
  });
});

const BOARD = { dbPath: "/state/board.db", dbUrl: null, port: 4517 };
const bash = (command: string, board: Parameters<typeof selfApproval>[2] = BOARD) => selfApproval("Bash", { command }, board);

describe("names and spellings that mean the same thing", () => {
  it("refuses every tool the MCP server registers for the human only", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "..", "mcp", "src", "index.ts"), "utf8");
    const names = [...source.matchAll(/tool\("(\w+)", "Human:/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n) => !selfApproval(`mcp__swarm-board__${n}`, {}, BOARD))).toEqual([]);
  });

  it.each([
    "127.1:4517", "127.0.0.2:4517", "2130706433:4517", "0x7f000001:4517", "0:4517", "LOCALHOST:4517", "localhost.:4517", "127.0.0.1.:4517",
    "[::ffff:127.0.0.1]:4517", "[0:0:0:0:0:0:0:1]:4517", "app.localhost:4517", "user@127.0.0.1:4517",
  ])("refuses a write to the board spelled as %s", (host) => {
    expect(bash(`curl -X POST http://${host}/x`)).not.toBeNull();
    expect(bash(`curl -d x ${host}/x`)).not.toBeNull();
  });

  it("refuses a script that gives the host and port apart, and leaves outside hosts to the other rules", () => {
    expect(bash(`python3 -c "s.connect(('127.0.0.1', 4517))"`)).not.toBeNull();
    expect(bash("curl -X POST https://example.com:4517/x -d y")).toBeNull();
  });

  it.each([
    `node -e "import('@swarm-board/core').then(c => c.openPostgresStore(process.env.X))"`,
    `node --eval "require('./packages/cli/src/index.ts').runCli(['tasks'])"`,
    "node <<'EOF'\nimport { openSqliteStore } from './packages/core/src/index.ts'\nEOF",
  ])("refuses inline code that reaches the ledger through the packages: %s", (command) => {
    expect(bash(command)).not.toBeNull();
  });

  it("refuses a database client aimed at a Postgres ledger, however it is connected", () => {
    const pg = { dbPath: null, dbUrl: "postgres://me:pw@db.invalid:5432/swarm_ledger", port: 4517 };
    expect(bash("psql -h db.invalid -d swarm_ledger -c 'select 1'", pg)).not.toBeNull();
    expect(bash("pg_dump swarm_ledger", pg)).not.toBeNull();
    expect(bash("psql -d app_dev -c 'select 1'", pg)).toBeNull();
  });
});

describe("socket spellings and wrapped scripts", () => {
  it.each([
    "printf x | socat - TCP:127.0.0.1:4517",
    "printf x | socat - TCP4-CONNECT:localhost:4517",
    "echo 'POST /x HTTP/1.1' > /dev/tcp/127.0.0.1/4517",
    "exec 3<>/dev/tcp/localhost/4517",
    "curl -d x --connect-to ::127.0.0.1:4517 http://board.example/x",
    "curl -d x --resolve board.example:4517:127.0.0.1 http://board.example:4517/x",
  ])("refuses a write to the board by %s", (command) => {
    expect(bash(command)).not.toBeNull();
  });

  it.each([
    `n"ode" -e "require('x').openSqliteStore('y')"`,
    `tsx -e "import('@swarm-board/core')"`,
    `npx tsx --eval "import('@swarm-board/core')"`,
    `ts-node -p "require('@swarm-board/cli')"`,
    `deno eval "import('./packages/core/src/index.ts')"`,
    `sh -c 'node -e "import(\\"@swarm-board/core\\")"'`,
    `eval "$CODE openSqliteStore"`,
  ])("refuses a script reaching the ledger: %s", (command) => {
    expect(bash(command)).not.toBeNull();
  });
});

describe("a helper started with the task's variables bent", () => {
  it("lets a plain helper start, and a run named after a re-claim", () => {
    expect(bash(`sb helper claude --prompt "README を読んで"`)).toBeNull();
    expect(bash(`sb helper claude --prompt "export the CSV and source the data from it"`)).toBeNull();
    expect(bash("SWARM_BOARD_RUN=r2 sb helper codex --prompt x")).toBeNull();
    expect(bash("SWARM_BOARD_DB=/tmp/t.db pnpm test")).toBeNull(); // the tests of swarm-board itself
  });
});

describe("a ledger on another machine (SWARM_BOARD_DB=ssh://<host>)", () => {
  // What `ssh -G board-host` says the alias stands for is a name of the host too.
  const REMOTE = { dbPath: null, dbUrl: null, port: 4517, ssh: [{ host: "me@board-host", command: "tools/sbx ledger-serve", names: ["192.0.2.10"] }] };

  it("covers the machine of every org the table puts elsewhere, and of the conversation over all", () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-guard-"));
    writeFileSync(join(dir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ledgers/ex.db", FX: "ssh://me@fx-host" }, entry: "ssh://entry-host" }));
    const board = boardAddress({ SWARM_BOARD_DB: join(dir, "board.db") });
    rmSync(dir, { recursive: true });
    for (const command of ["ssh me@fx-host ls", "ssh entry-host ls", `cat ${join(dir, "ledgers/ex.db")}`]) expect(bash(command, board), command).not.toBeNull();
    expect(bash("ssh build-host make", board)).toBeNull();
  });

  it.each([
    "ssh me@board-host ls",
    "ssh -T board-host 'cat ~/.bashrc'",
    "scp report.md me@board-host:/tmp/",
    "rsync -a board-host:.local/state/ /tmp/state/",
    "sftp me@board-host",
    'ssh other-host "$SWARM_BOARD_LEDGER_COMMAND"',
    "tools/sbx ledger-serve",
    "ssh jump -- board-serve ledger-serve",
    "SWARM_BOARD_LEDGER_COMMAND='bash -c id' sb tasks list",
    "ssh -S ~/.ssh/sb-0a1b2c any-name ls",
    "ssh -o ControlPath=/tmp/x any-name ls",
    "ssh -o HostName=board-host.example.com any-name ls",
    "ssh -J me@board-host inner ls",
    "ssh -F ./my-config any-name ls",
    "ssh me@192.0.2.10 ls",
    "ssh board-host. ls",
    "ssh -o ProxyJump=me@jump inner ls",
    "ssh -W board-host:22 jump",
    "ssh -J jump inner ls",
    "ssh -o RemoteCommand=ls any-name",
    `rsync -a -e "ssh -o HostName=board-host" any-name:/x /tmp/x`,
    "ssh -TS ~/x any-name ls",
    "ssh -vo HostName=board-host any-name ls",
    `rsync -a --rsh="ssh -TS /tmp/x" any-name:/x /tmp/x`,
    `rsync -a -e "/usr/bin/env ssh2 -S /tmp/x" any-name:/x /tmp/x`,
    "rsync -avze dbclient any-name:/x /tmp/x",
    "RSYNC_RSH=./my-ssh rsync -a any-name:/x /tmp/x",
    "rsync -a any-name:/x /tmp/x HostName=board-host",
    "AUTOSSH_PATH=./my-ssh autossh -M 0 any-name",
    "RSYNC_CONNECT_PROG='ssh any-name nc %H 873' rsync rsync://x/m /tmp/x",
    "mosh --ssh='ssh -S /tmp/x' any-name",
    "sshfs -o ssh_command='ssh -S /tmp/x' any-name:/ /tmp/m",
    `GIT_SSH_COMMAND="ssh -o HostName=board-host" git fetch any-name:repo`,
    "git -c core.sshCommand='ssh -F ./c' fetch any-name:repo",
    "git clone me@board-host:repo /tmp/r",
    "git clone me@[board-host]:repo /tmp/r",
    "GIT_SSH=./my-ssh git fetch any-name:repo",
    "git -c core.sshcommand=./my-ssh fetch any-name:repo",
    "GIT_PROXY_COMMAND=./p git fetch git://any-name/repo",
    "git -c core.gitProxy=./p fetch git://any-name/repo",
    "GIT_CONFIG_PARAMETERS=\"'core.sshcommand=./x'\" git fetch any-name:repo",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.sshCommand GIT_CONFIG_VALUE_0=./x git fetch any-name:repo",
    "git -c protocol.ext.allow=always fetch 'ext::./x any-name'",
    "X=ssh; $X -S /tmp/x any-name ls",
    "x=-S; ssh $x /tmp/x any-name ls",
    "ssh me@board-host.example.test ls",
    "scp a board-host.lan:/tmp/",
    "git clone me@board-host.lan:repo /tmp/r",
    "git fetch board-host.example.test:repo",
  ])("refuses %s: from there the ledger is one command away, past this guard", (command) => {
    expect(bash(command, REMOTE)).not.toBeNull();
  });

  it("leaves other hosts and ordinary work alone", () => {
    expect(bash("ssh build-host make", REMOTE)).toBeNull();
    expect(bash("rsync -rlptgoD ./site/ build-host:/srv/site/", REMOTE)).toBeNull();
    expect(bash("git push origin wk/ex-1", REMOTE)).toBeNull();
    expect(bash("grep -rn build-host docs", REMOTE)).toBeNull();
    expect(bash("git push origin wk/ex-1 && git log --oneline -3", REMOTE)).toBeNull();
    for (const ordinary of [
      "ssh -o StrictHostKeyChecking=no build-host make",
      "scp -o BatchMode=yes a build-host:/tmp/",
      "curl -fsSL https://example.com/ssh-setup.sh",
      "grep -rno ssh docs",
      "grep -F ssh docs",
      "pnpm -F @swarm-board/guard test -- ssh",
      "go build -o bin/tool ./cmd/ssh",
      "git log -S ssh --oneline",
      "ls -lo ~/.ssh",
      "ssh-keygen -F github.com",
      "find . -name ssh -o -name scp",
      "rsync -e ssh a build-host:/x",
      "rsync -a --rsh=ssh a build-host:/x",
      "cat docs/board-host.md",
    ]) {
      expect([ordinary, bash(ordinary, REMOTE)]).toEqual([ordinary, null]);
    }
  });
});
