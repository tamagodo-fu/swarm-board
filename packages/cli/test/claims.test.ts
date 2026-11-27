import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "sb-claims-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function repoWithCommit(subject: string) {
  const repo = tempDir();
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", "a.txt");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", subject);
  return { repo, hash: git("rev-parse", "HEAD") };
}

async function claimed() {
  const b = await board({ SWARM_BOARD_AGENT: "codex" });
  const t = await b.store.createTask(b.org.id, { title: "t", goal: "g", definition: DEF, attachments: ATT, state: "Todo" });
  await b.sb(["claim", t.identifier]);
  return { b, t };
}

const commentBodies = async (b: Awaited<ReturnType<typeof board>>, id: string) =>
  (await b.store.listEvents(id)).filter((e) => e.type === "comment").map((e) => e.body ?? "");

describe("submit checks what the agent claims to have made", () => {
  it("keeps a real commit and a real file on the output and says they were checked", async () => {
    const { repo, hash } = repoWithCommit("feat: add a");
    const file = join(repo, "a.txt");
    const { b, t } = await claimed();

    const r = await b.sb(["submit", t.identifier, "--body", "done", "--repo", repo, "--commit", hash.slice(0, 7), "--file", file, "--json"]);

    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({
      state: { name: "In Review" },
      output: { claims: [{ kind: "commit", repo, ref: hash.slice(0, 7), hash, subject: "feat: add a" }, { kind: "file", path: file }] },
    });
    const [c] = await commentBodies(b, t.id);
    expect(c).toContain(`確認済み: commit ${hash.slice(0, 7)} feat: add a`);
    expect(c).toContain(`確認済み: ${file}`);
  });

  it("refuses a commit or a file that is not there, names each one, and submits nothing", async () => {
    const { repo } = repoWithCommit("feat: add a");
    const dir = tempDir();
    mkdirSync(join(dir, "folder"));
    const { b, t } = await claimed();

    const r = await b.sb([
      "submit", t.identifier, "--body", "done", "--repo", repo,
      "--commit", "deadbeef", "--file", join(dir, "missing.md"), "--file", join(dir, "folder"),
    ]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/validation/);
    expect(r.stderr).toContain("deadbeef");
    expect(r.stderr).toContain("missing.md");
    expect(r.stderr).toContain("folder");
    expect((await b.store.getTask(t.id))!.state.name).toBe("In Progress");
    expect(await commentBodies(b, t.id)).toEqual([]);
  });

  it("refuses a commit in a folder that is not a git repo", async () => {
    const { b, t } = await claimed();
    const r = await b.sb(["submit", t.identifier, "--body", "done", "--repo", tempDir(), "--commit", "HEAD"]);
    expect(r.code).toBe(1);
    expect((await b.store.getTask(t.id))!.state.name).toBe("In Progress");
  });

  it("refuses a ref that looks like an option", async () => {
    const { repo } = repoWithCommit("x");
    const { b, t } = await claimed();
    const r = await b.sb(["submit", t.identifier, "--body", "done", "--repo", repo, "--commit=--output=/tmp/x"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/validation/);
  });

  it("without claims, submits as before", async () => {
    const { b, t } = await claimed();
    const r = await b.sb(["submit", t.identifier, "--body", "done", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().output).toEqual({ body: "done" });
  });
});
