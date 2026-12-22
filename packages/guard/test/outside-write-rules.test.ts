import { describe, expect, it } from "vitest";
import { isOutsideWrite } from "../src/index.ts";

const bash = (command: string) => isOutsideWrite("Bash", { command });

describe("which tool calls count as outside writes", () => {
  it("treats MCP tools as writes unless they only read", () => {
    for (const name of [
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__slack__chat.postMessage",
      "mcp__slack__chatPostMessage",
      "mcp__acme__do-thing",
      "mcp__notion__notion-update-page",
      "mcp__acme__sync",
    ]) {
      expect(isOutsideWrite(name, {}), name).toBe(true);
    }
    for (const name of [
      "mcp__claude_ai_Slack__slack_read_channel",
      "mcp__claude_ai_Tracker__get_tasks",
      "mcp__notion__notion-search",
      "mcp__github__list_pull_requests",
      "mcp__gbrain__getPage",
    ]) {
      expect(isOutsideWrite(name, {}), name).toBe(false);
    }
  });

  it("does not stop swarm-board's own MCP tools (submitting, asking and heartbeats go to the board)", () => {
    expect(isOutsideWrite("mcp__swarm-board__submit", {})).toBe(false);
    expect(isOutsideWrite("mcp__swarm_board__tasks_create", {})).toBe(false);
  });

  it("treats gh as a write unless it only reads", () => {
    expect(bash("gh pr view 12")).toBe(false);
    expect(bash("gh pr list --state open")).toBe(false);
    expect(bash("gh api repos/o/r/pulls")).toBe(false);
    expect(bash("gh pr create --fill")).toBe(true);
    expect(bash("gh api repos/o/r/issues -f title=x")).toBe(true);
    expect(bash("gh api --method=POST repos/o/r/issues")).toBe(true);
    expect(bash("gh workflow run deploy.yml")).toBe(true);
    // As another account (what the runner tells an agent to do for an org that names one).
    expect(bash("GH_TOKEN=$(gh auth token --user example-dev) gh pr view 12")).toBe(false);
    expect(bash("GH_TOKEN=$(gh auth token --user example-dev) gh pr create --fill")).toBe(true);
    expect(bash('GH_TOKEN="$(gh auth token --user example-dev)" git push origin HEAD')).toBe(true);
  });

  it("treats curl and wget as writes unless they are a plain GET", () => {
    expect(bash("curl -s https://example.com/a.json")).toBe(false);
    expect(bash("curl -XPOST https://hooks.slack.com/x")).toBe(true);
    expect(bash("curl https://x --data-binary @f")).toBe(true);
    expect(bash("curl -T file https://x")).toBe(true);
    expect(bash("wget --post-data=a https://x")).toBe(true);
  });

  it("reads bundled and attached short flags", () => {
    expect(bash("curl -sXPOST https://x")).toBe(true);
    expect(bash("curl -sd a=1 https://x")).toBe(true);
    expect(bash("curl -dkey=v https://x")).toBe(true);
    expect(bash("curl -sSL -X GET https://x")).toBe(false);
    expect(bash("gh api -ftitle=x repos/o/r/issues")).toBe(true);
    expect(bash("gh api -XPATCH repos/o/r")).toBe(true);
    expect(bash("gh api -X GET repos/o/r")).toBe(false);
  });

  it("sees through wrappers, subshells and background jobs", () => {
    expect(bash("/usr/bin/git push")).toBe(true);
    expect(bash("timeout 30 git push")).toBe(true);
    expect(bash("nice -n 5 gh pr merge 3")).toBe(true);
    expect(bash("make build & git push")).toBe(true);
    expect(bash("(cd repo && git push)")).toBe(true);
    expect(bash("{ git push; }")).toBe(true);
    expect(bash("echo $(curl -X POST https://x)")).toBe(true);
    expect(bash("echo `git push`")).toBe(true);
  });

  it("asks whenever a network tool runs inside a string it cannot read", () => {
    expect(bash(`bash -c "git push"`)).toBe(true);
    expect(bash(`sh -c 'gh pr create --fill'`)).toBe(true);
    expect(bash(`eval "$CMD" && curl https://x`)).toBe(true);
    expect(bash(`echo repo | xargs -I{} git -C {} push`)).toBe(true);
    expect(bash(`bash -c "ls -la"`)).toBe(false);
  });

  it("reads words the way the shell joins quotes and escapes", () => {
    expect(bash(`g"i"t push`)).toBe(true);
    expect(bash(`gi''t pu''sh`)).toBe(true);
    expect(bash(`g\\it push`)).toBe(true);
    expect(bash(`"gh" "pr" "create"`)).toBe(true);
  });

  it("asks when a script interpreter or a variable runs something next to a network tool", () => {
    expect(bash(`node -e "require('child_process').execSync('git push')"`)).toBe(true);
    expect(bash(`python3 -c "import os; os.system('curl -X POST x')"`)).toBe(true);
    expect(bash(`$RUN gh pr create`)).toBe(true);
    expect(bash(`node -e "console.log(1)"`)).toBe(false);
  });

  it("treats curl with a config file as a write (the file can carry a body)", () => {
    expect(bash("curl -K req.cfg https://x")).toBe(true);
    expect(bash("curl --config=req.cfg https://x")).toBe(true);
    expect(bash("curl -sK req.cfg")).toBe(true);
  });

  it("does not count ambiguous verbs as reads", () => {
    expect(isOutsideWrite("mcp__acme__resolve_incident", {})).toBe(true);
    expect(isOutsideWrite("mcp__acme__export_to_drive", {})).toBe(true);
    expect(isOutsideWrite("mcp__acme__check_in", {})).toBe(true);
  });

  it("treats pushes and publishes as writes", () => {
    expect(bash("git -C repo push")).toBe(true);
    expect(bash("git push origin HEAD")).toBe(true);
    expect(bash("git status && git log")).toBe(false);
    expect(bash("npm publish")).toBe(true);
  });
});
