// An agent must not answer its own asks: in a swarm-board pane the hook refuses (without asking anyone) the
// board's write API, the person's `sb` commands and direct access to the ledger file, whatever the agent.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { selfApproval } from "../src/self-approval.ts";
import { runGuard, workingBoard, type Board } from "./support.ts";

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
  it.each([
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
    `s"b" tasks reject EX-1`,
    "node packages/cli/src/bin.ts tasks archive EX-1",
    "$SB tasks go EX-1",
    "sb initiatives approve d1",
    "sb restore ~/backups/swarm-board-backup-20261130-061500-123",
    "env -u SWARM_BOARD_AGENT sb backup /tmp/copy",
    "sb chief-of-staff move EX-1 Done --said 'x'",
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
