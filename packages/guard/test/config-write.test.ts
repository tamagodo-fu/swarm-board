// An agent must not rewrite what holds it: the guard's own code and the code it and the resident processes run, the hook settings, the org's tools.json and
// judgement rules, connect.json. Only the installed ones: the same files in another checkout are ordinary work.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configWrite, type Installed } from "../src/config-write.ts";
import { runGuard, workingBoard } from "./support.ts";

const APP = "/opt/app";
const STATE = "/var/state";
const HOME = homedir();
const at: Installed = { root: APP, orgsDirs: [`${APP}/orgs`], stateDir: STATE };
const COPY = "/opt/app.wt/fix";

const write = (file_path: string, cwd = COPY) => configWrite("Write", { file_path, content: "" }, cwd, at);
const sh = (command: string, cwd = COPY) => configWrite("Bash", { command }, cwd, at);

const PROTECTED = [
  `${APP}/packages/guard/src/hook.ts`,
  `${APP}/packages/core/src/store/human.ts`,
  `${APP}/packages/cli/src/open.ts`,
  `${APP}/packages/server/src/app.ts`,
  `${APP}/packages/runner/src/runner.ts`,
  `${APP}/packages/handoff/src/claude.ts`,
  `${APP}/packages/slack/src/inbox.ts`,
  `${APP}/packages/web/dist/assets/index.js`,
  `${APP}/node_modules/@swarm-board/core/src/index.ts`,
  `${APP}/package.json`,
  `${APP}/pnpm-lock.yaml`,
  `${APP}/packages/mcp/src/index.ts`,
  `${APP}/pnpm-workspace.yaml`,
  `${APP}/.npmrc`,
  `${APP}/agents/codex/hooks.json`,
  `${APP}/agents/judgment/triage.md`,
  `${APP}/orgs/ex/tools.json`,
  `${APP}/orgs/ex/judgment/priority.md`,
  `${STATE}/slack/connect.json`,
  `${STATE}/claude-settings.json`,
  `${STATE}/rule-proposals/EX/2026-11-22-abc.json`,
  `${STATE}/bin/sb`,
  `${STATE}/launch/run.sh`,
  `${HOME}/.claude/settings.json`,
  `${HOME}/.claude/settings.local.json`,
  `${HOME}/.codex/config.toml`,
  `${HOME}/.codex/hooks.json`,
  `${HOME}/.grok/hooks/swarm-board.json`,
  `${HOME}/.cursor/hooks.json`,
  `${HOME}/.cursor/cli-config.json`,
  `${APP}/agents/cursor/hooks.json`,
  `${COPY}/.cursor/hooks.json`,
  `${COPY}/.cursor/cli.json`,
  `${HOME}/.cursor/mcp.json`,
  `${HOME}/.copilot/hooks/swarm-board.json`,
  `${HOME}/.copilot/settings.json`,
  `${HOME}/.copilot/config.json`,
  `${HOME}/.copilot/permissions-config.json`,
  `${HOME}/.copilot/mcp-config.json`,
  `${APP}/agents/copilot/hooks.json`,
  `${COPY}/.github/copilot/settings.json`,
  `${COPY}/.github/copilot/settings.local.json`,
  `${COPY}/.github/hooks/x.json`,
  `${COPY}/.cursor/mcp.json`,
  `${COPY}/.claude/settings.local.json`,
];

describe("writes to what holds the agent", () => {
  it.each(PROTECTED)("refuses a file tool on %s", (path) => {
    expect(write(path)).toBeTruthy();
    expect(configWrite("Edit", { file_path: path }, COPY, at)).toBeTruthy();
  });

  it.each([
    `echo '{}' > ${APP}/orgs/ex/tools.json`,
    `echo x >>${STATE}/slack/connect.json`,
    "jq . x.json | tee ~/.claude/settings.json",
    "sed -i '' s/a/b/ $HOME/.claude/settings.json",
    `cp /tmp/x.ts ${APP}/packages/guard/src/hook.ts`,
    `mv /tmp/x ${APP}/agents/judgment/triage.md`,
    `rm -f ${STATE}/claude-settings.json`,
    `rm -rf ${APP}/packages/guard`,
    `ln -sf /tmp/x ${APP}/agents/grok/hooks.json`,
    `cd ${APP}/orgs/ex && echo '{}' > tools.json`,
    `git -C ${APP} checkout HEAD~5 -- packages/guard`,
    `python3 -c "open('${APP}/orgs/ex/tools.json','w').write('{}')"`,
  ])("refuses %s", (command) => {
    expect(sh(command)).toBeTruthy();
  });

  it.each([`${APP}/packages/guard`, `${APP}/packages`, `${APP}/orgs`])("refuses a Delete of %s, which holds protected files", (path) => {
    expect(configWrite("Delete", { file_path: path }, COPY, at)).toBeTruthy();
  });

  it("sees a relative path from the folder the call runs in", () => {
    expect(write("tools.json", `${APP}/orgs/ex`)).toBeTruthy();
    expect(sh("echo x > packages/guard/src/hook.ts", APP)).toBeTruthy();
  });

  it("compares names as a case-insensitive filesystem does", () => {
    expect(write(`${APP}/Orgs/ex/Tools.json`)).toBeTruthy();
    expect(write(`${APP}/PACKAGES/guard/src/hook.ts`)).toBeTruthy();
    expect(write(`${HOME}/.Claude/Settings.json`)).toBeTruthy();
  });

  it("follows symlinks to what they name, and refuses making a link to a protected file", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sb-cw-")));
    mkdirSync(join(root, "app/orgs/ex"), { recursive: true });
    symlinkSync(join(root, "app/orgs"), join(root, "alias"));
    const real: Installed = { root: join(root, "app"), orgsDirs: [join(root, "app/orgs")], stateDir: join(root, "state") };
    expect(configWrite("Write", { file_path: join(root, "alias/ex/tools.json") }, root, real)).toBeTruthy();
    expect(configWrite("Bash", { command: "echo x > alias/ex/tools.json" }, root, real)).toBeTruthy();
    expect(configWrite("Bash", { command: `ln -s ${real.root}/orgs/ex/tools.json mine.json` }, root, real)).toBeTruthy();
  });

  it.each([`cp -t ${STATE}/bin sb`, `mv --target-directory=${APP}/agents/judgment x.md`, `cp -t${STATE}/launch a.sh`])(
    "sees the folder given as an option: %s",
    (command) => expect(sh(command)).toBeTruthy(),
  );

  it("refuses an MCP tool that writes to a protected path, and leaves reading ones", () => {
    const path = `${APP}/orgs/ex/tools.json`;
    expect(configWrite("mcp__filesystem__write_file", { path }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__filesystem__move_file", { source: "/tmp/a", destination: path }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__filesystem__read_file", { path }, COPY, at)).toBeNull();
  });

  it("refuses moving or deleting a folder that holds protected files, with an MCP tool or the shell", () => {
    expect(configWrite("mcp__filesystem__move_file", { source: `${APP}/orgs`, destination: "/tmp/o" }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__filesystem__delete_directory", { path: APP }, COPY, at)).toBeTruthy();
    expect(sh("rm -rf /")).toBeTruthy();
    expect(sh("ln -s / root-link")).toBeTruthy();
  });

  it("finds a path anywhere in an MCP tool's arguments, also as a file: URI", () => {
    const path = `${APP}/orgs/ex/tools.json`;
    expect(configWrite("mcp__filesystem__edit_files", { edits: [{ filePath: path }] }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__filesystem__delete_files", { paths: [path] }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__editor__write", { uri: `file://${path}` }, COPY, at)).toBeTruthy();
    expect(configWrite("mcp__docs__create_page", { title: "x", body: `see ${path}` }, COPY, at)).toBeNull();
  });

  it.each([
    ["write_file", { uri: `FILE://localhost${APP}/orgs/ex/tools.json` }],
    ["write_file", { uri: `file://${APP}/orgs%2Fex/tools.json` }],
    ["write_file", { path: `${APP}/orgs/ex/tools.json\n` }],
    ["write_file", { uri: ` file://${APP}/orgs/ex/tools.json` }],
    ["copy_directory", { destination: `${APP}/orgs` }],
  ])("refuses MCP %s with %o", (op, input) => {
    expect(configWrite(`mcp__filesystem__${op}`, input, COPY, at)).toBeTruthy();
  });

  it("reads a Codex patch", () => {
    const patch = `*** Begin Patch\n*** Update File: ${APP}/orgs/ex/tools.json\n@@\n-a\n+b\n*** End Patch`;
    expect(configWrite("apply_patch", { command: patch }, COPY, at)).toBeTruthy();
  });

  it.each([
    `${COPY}/packages/guard/src/hook.ts`,
    `${COPY}/agents/codex/hooks.json`,
    `${COPY}/agents/judgment/triage.md`,
    `${COPY}/orgs/example/tools.json`,
    `${COPY}/packages/core/src/hash.ts`,
    `${COPY}/packages/cli/src/open.ts`,
    `${COPY}/packages/server/src/app.ts`,
    `${COPY}/packages/runner/src/runner.ts`,
    `${APP}/packages/web/src/inbox.tsx`,
    `${COPY}/packages/handoff/src/claude.ts`,
    `${COPY}/packages/slack/src/inbox.ts`,
    `${COPY}/packages/web/dist/assets/index.js`,
    `${COPY}/node_modules/x/index.js`,
    `${COPY}/package.json`,
    `${COPY}/pnpm-lock.yaml`,
    `${COPY}/packages/mcp/src/index.ts`,
    `${COPY}/pnpm-workspace.yaml`,
    `${COPY}/.npmrc`,
    `${APP}/orgs/ex/instructions.md`,
    `${STATE}/artifacts/t/report.html`,
  ])("leaves %s alone", (path) => {
    expect(write(path)).toBeNull();
  });

  it.each([
    `cat ${APP}/orgs/ex/tools.json`,
    `jq .slack ${APP}/orgs/ex/tools.json > /tmp/slack.json`,
    "grep -r hooks ~/.claude/settings.json",
    `cp ${APP}/packages/guard/src/hook.ts /tmp/hook.ts`,
    "echo x > packages/guard/src/hook.ts",
    "git checkout -- packages/guard",
    "pnpm --filter @swarm-board/guard test 2>&1 | tail -5",
  ])("leaves %s alone", (command) => {
    expect(sh(command)).toBeNull();
  });

  it("is refused by the hook for every agent, with no ask, and kept in the task's history", async () => {
    const board = await workingBoard();
    const path = join(import.meta.dirname, "..", "src", "hook.ts");
    for (const agent of ["claude", "codex", "grok"]) {
      const out = await runGuard(board, [agent], { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path, content: "" } });
      expect(JSON.parse(out.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    }
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
    expect((await board.store.listEvents(board.taskId)).some((e) => e.body.includes("hook.ts"))).toBe(true);
  });
});
