import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connect, READY } from "./support.ts";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function claimedTask() {
  const c = await connect({ SWARM_BOARD_AGENT: "codex" });
  await c.call("tasks_create", {
    title: "build it", state: "Todo", goal: READY.goal, outcome: "a commit", acceptance: ["tests pass"],
    deliverableForm: "commit", attachments: READY.attachments,
  });
  await c.call("claim", {});
  return c;
}

describe("swarm-board MCP — submit checks claims", () => {
  it("passes a real commit and file through, and refuses ones that are not there", async () => {
    const repo = mkdtempSync(join(tmpdir(), "sb-mcp-claims-"));
    dirs.push(repo);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(repo, "a.txt"), "a");
    git("add", "a.txt");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "feat: a");
    const hash = git("rev-parse", "HEAD");
    const { call } = await claimedTask();

    await expect(call("submit", { task: "EX-1", body: "done", claims: [{ kind: "file", path: join(repo, "nope.md") }] })).rejects.toThrow(/nope\.md/);

    const ok = await call("submit", {
      task: "EX-1",
      body: "done",
      claims: [{ kind: "commit", repo, ref: "HEAD" }, { kind: "file", path: join(repo, "a.txt") }],
    });
    expect(ok).toMatchObject({ state: { name: "In Review" }, output: { claims: [{ kind: "commit", hash, subject: "feat: a" }, { kind: "file" }] } });
  });
});
