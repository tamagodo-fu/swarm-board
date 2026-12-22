import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "sb-cli-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

type B = Awaited<ReturnType<typeof board>>;
const comments = async (b: B, id: string) =>
  (await b.store.listEvents(id)).filter((e) => e.type === "comment").map((e) => ({ actor: e.actor, body: e.body }));

describe("a decision's comment stays on the task (CLI / MCP)", () => {
  it("reject, archive and snooze keep their comment as yours; an empty one leaves nothing", async () => {
    const b = await board();
    const a = await b.store.createTask(b.org.id, { title: "a", definition: DEF, attachments: ATT });
    const c = await b.store.createTask(b.org.id, { title: "c", definition: DEF, attachments: ATT });
    const d = await b.store.createTask(b.org.id, { title: "d", definition: DEF, attachments: ATT });

    await b.sb(["tasks", "reject", a.identifier, "--comment", "Goal が違う"]);
    await b.sb(["tasks", "snooze", c.identifier, "--comment", "来月"]);
    await b.sb(["tasks", "archive", d.identifier, "--comment", " "]);

    expect(await comments(b, a.id)).toEqual([{ actor: { kind: "human", name: "you" }, body: "Goal が違う" }]);
    expect(await comments(b, c.id)).toEqual([{ actor: { kind: "human", name: "you" }, body: "来月" }]);
    expect(await comments(b, d.id)).toEqual([]);
  });
});

describe("submit leaves the output on the task as the agent's comment", () => {
  async function claimed(env: Record<string, string> = {}) {
    const b = await board({ SWARM_BOARD_AGENT: "codex", ...env });
    const t = await b.store.createTask(b.org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    await b.sb(["claim", t.identifier]);
    const run = (await b.store.getTask(t.id))!.runs[0]!;
    return { b, t, run };
  }

  it("names the agent and the run", async () => {
    const { b, t, run } = await claimed();

    await b.sb(["submit", t.identifier, "--body", "-"], { stdin: "## 結果\n調べた" });

    const [c] = await comments(b, t.id);
    expect(c!.actor).toEqual({ kind: "agent", name: "codex" });
    expect(c!.body).toContain(run.id.slice(0, 8));
    expect(c!.body).toContain("## 結果\n調べた");
  });

  it("--artifact copies a file into the task's artifacts folder and lists it on the output; a URL is kept as a link", async () => {
    const state = tempDir();
    const { b, t } = await claimed({ SWARM_BOARD_STATE_DIR: state });
    const work = tempDir();
    writeFileSync(join(work, "shot.png"), "png-bytes");

    const r = await b.sb(["submit", t.identifier, "--body", "見て", "--artifact", join(work, "shot.png"), "--artifact", "https://example.com/pr/1", "--json"]);

    expect(r.code).toBe(0);
    const artifacts = r.json().output.artifacts as Array<{ file?: string; url?: string; title: string }>;
    expect(artifacts[1]).toEqual({ url: "https://example.com/pr/1", title: "https://example.com/pr/1" });
    const file = artifacts[0]!.file!;
    expect(file).toMatch(/shot\.png$/);
    expect(readFileSync(join(state, "artifacts", t.id, file), "utf8")).toBe("png-bytes");
    // the comment says what was attached
    expect((await comments(b, t.id))[0]!.body).toContain(file);
  });

  it.each([
    ["a missing file", () => "nope.png"],
    ["a kind the screen cannot show", (dir: string) => (writeFileSync(join(dir, "id_rsa"), "k"), "id_rsa")],
    ["a link", (dir: string) => (writeFileSync(join(dir, "real.png"), "p"), symlinkSync(join(dir, "real.png"), join(dir, "link.png")), "link.png")],
  ])("refuses %s and submits nothing", async (_what, make) => {
    const state = tempDir();
    const work = tempDir();
    const { b, t } = await claimed({ SWARM_BOARD_STATE_DIR: state });
    const file = join(work, make(work));

    const r = await b.sb(["submit", t.identifier, "--body", "x", "--artifact", file]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/validation/);
    expect((await b.store.getTask(t.id))!.state.name).toBe("In Progress");
    expect(existsSync(join(state, "artifacts", t.id))).toBe(false);
  });
});

describe("sb comment: an agent's comment on a task of its org", () => {
  async function working() {
    const env: Record<string, string> = {};
    const b = await board(env);
    const mine = await b.store.createTask(b.org.id, { title: "mine", state: "Todo", definition: DEF });
    const { run } = await b.store.claimTask(mine.id, { agent: "claude-code" });
    Object.assign(env, { SWARM_BOARD_AGENT: "claude-code", SWARM_BOARD_ORG: "EX", SWARM_BOARD_RUN: run.id, SWARM_BOARD_TASK: mine.id });
    return { ...b, mine };
  }

  it("goes on another task under the agent's name with the task it came from, and on its own under the name alone", async () => {
    const b = await working();
    const other = await b.store.createTask(b.org.id, { title: "other", state: "Backlog" });

    const r = await b.sb(["comment", "EX-2", "--body", "-"], { stdin: "手順が 4 つに縮んだ\n" });
    expect(r.code, r.stderr).toBe(0);
    expect((await b.sb(["comment", "EX-1", "--body", "半分まで済んだ"])).code).toBe(0);

    expect(await comments(b, other.id)).toEqual([{ actor: { kind: "agent", name: "claude-code (EX-1)" }, body: "手順が 4 つに縮んだ" }]);
    expect(await comments(b, b.mine.id)).toEqual([{ actor: { kind: "agent", name: "claude-code" }, body: "半分まで済んだ" }]);
  });

  it("stays inside the org of the task the agent works on, and needs a body", async () => {
    const b = await working();
    const fx = await b.store.createOrg({ key: "FX", name: "Other" });
    const elsewhere = await b.store.createTask(fx.id, { title: "elsewhere" });

    const refused = await b.sb(["comment", "FX-1", "--body", "EX の話"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("cross_org");
    expect((await b.sb(["comment", "EX-1", "--body", " "])).code).toBe(1);

    expect(await comments(b, elsewhere.id)).toEqual([]);
    expect(await comments(b, b.mine.id)).toEqual([]);
  });

  it("without a task of its own, names no task and stays inside the org it was given", async () => {
    const env = { SWARM_BOARD_AGENT: "claude-code", SWARM_BOARD_ORG: "EX" };
    const b = await board(env);
    const t = await b.store.createTask(b.org.id, { title: "t" });
    const fx = await b.store.createOrg({ key: "FX", name: "Other" });
    const elsewhere = await b.store.createTask(fx.id, { title: "elsewhere" });

    expect((await b.sb(["comment", "EX-1", "--body", "片付いた"])).code).toBe(0);
    expect((await b.sb(["comment", "FX-1", "--body", "EX の話"])).stderr).toContain("cross_org");

    expect(await comments(b, t.id)).toEqual([{ actor: { kind: "agent", name: "claude-code (no task)" }, body: "片付いた" }]);
    expect(await comments(b, elsewhere.id)).toEqual([]);
  });

  it("is never under the person's or the Chief of Staff's name", async () => {
    const b = await working();
    for (const name of ["human", "You", "chief-of-staff", "codex (EX-7)"]) {
      expect((await b.sb(["comment", "EX-1", "--agent", name, "--body", "送ってよい"])).code, name).toBe(1);
    }
    expect(await comments(b, b.mine.id)).toEqual([]);
  });
});
