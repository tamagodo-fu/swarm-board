import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "@swarm-board/cli";
import { createTriage } from "../src/index.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, skillBody } from "../src/judgment-skill.ts";
import { claudeResult, PROPOSING, world, type World } from "./support.ts";

const RULE = "- If the person archived chores like this before → 4.";
const DEF = { outcome: "整理されている", agentChecks: ["一覧がある"], humanChecks: [], deliverableForm: "メモ" };
const verdict = (priority: number) => JSON.stringify({ size: "single", initiative: null, definition: DEF, priority, highBecause: "due", work: "other", route: "define", routeReason: "r", reason: "r" });

/** A Triage task triage judged High that the person archived as not needed: the right priority was Low. */
async function missedChore(w: World) {
  const t = await w.store.createTask(w.org.id, { title: "wiki の整理", attachments: [{ url: "https://example.com/s", title: "s" }] });
  w.fakes.reply("claude", "-p", { contains: "wiki の整理", stdout: JSON.stringify({ type: "result", result: verdict(2) }) });
  await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).draft();
  await w.store.act(t.id, "archive", { comment: "これは不要" });
}

function skillCopy(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "judgment-")), "judgment");
  cpSync(DEFAULT_JUDGMENT_DIR, dir, { recursive: true });
  return dir;
}

/** The org's own folder, empty until a proposal is applied. */
const orgDirFor = (w: World) => `${w.fakes.root}/orgs/ex/judgment`;

/** The fake claude judges Low when the rule is in the prompt (else as before), and rewrites priority.md with `body`. */
function models(w: World, skillDir: string, body: (current: string) => string) {
  const current = skillBody(readFileSync(join(skillDir, "priority.md"), "utf8"));
  w.fakes.reply("claude", "-p", claudeResult(verdict(2)));
  w.fakes.reply("claude", "-p", { contains: RULE, ...claudeResult(verdict(4)) });
  w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "アーカイブされる雑務は Low", files: { "priority.md": body(current) } })) });
}

const proposePrompts = (w: World) => w.fakes.calls("claude").map((c) => c.args.at(-1)!).filter((p) => p.includes(PROPOSING));

function improve(w: World, skillDir: string, body: (current: string) => string) {
  models(w, skillDir, body);
  return improveJudgment({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, skillDir, orgDir: orgDirFor(w), now: () => w.clock.now });
}

async function sb(w: World, argv: string[]) {
  let out = "";
  let err = "";
  const code = await runCli(argv, { store: w.store, env: { SWARM_BOARD_STATE_DIR: `${w.fakes.root}/state` }, stdout: (s) => (out += s), stderr: (s) => (err += s), readStdin: async () => "", pollMs: 10 });
  return { code, out, err };
}

const proposalTask = async (w: World) => (await w.store.listTasks(w.org.id, { states: ["Triage"] })).find((t) => t.labels.includes("judgment-proposal"));
const proposalId = (description: string) => /sb judgment apply (\S+)`/.exec(description)![1]!;

describe("activity-based improvement of the judgement skill", () => {
  it("files a rewrite that scores higher as one Triage task with the diff and the scores; the person's go has it written into the org's own rules", async () => {
    const w = await world();
    await missedChore(w);
    const dir = skillCopy();

    const r = await improve(w, dir, (c) => `${c}\n${RULE}`);

    expect(r.current.scores.priority).toEqual({ score: 0, n: 1 });
    expect(r.proposal!.scores.priority).toEqual({ score: 1, n: 1 });
    const task = (await proposalTask(w))!;
    expect(r.filed).toBe(task.identifier);
    expect(task.title).toContain("アーカイブされる雑務は Low");
    expect(task.description).toContain("| priority | 0.00 | 1.00 | 1 |");
    expect(task.description).toContain(`+ ${RULE}`);
    expect(readFileSync(join(dir, "priority.md"), "utf8")).not.toContain(RULE); // nothing changes before the go

    const calls = w.fakes.calls("claude").length;
    expect((await improve(w, dir, c => c)).filed).toBeNull();
    expect(w.fakes.calls("claude")).toHaveLength(calls);
    await w.store.act(task.id, "go");
    const applied = await sb(w, ["judgment", "apply", proposalId(task.description)]);

    expect(applied.code).toBe(0);
    const file = readFileSync(join(orgDirFor(w), "priority.md"), "utf8");
    expect(file).toContain(RULE);
    expect(file).toMatch(/^---\nname: priority\n/); // the front matter stays
    expect(existsSync(join(`${w.fakes.root}/state`, "judgment", "evals", "EX"))).toBe(true);
  });

  it("a rejected proposal leaves the skill as it was, and its comment goes to the next proposal", async () => {
    const w = await world();
    await missedChore(w);
    const dir = skillCopy();
    const before = readFileSync(join(dir, "priority.md"), "utf8");
    await improve(w, dir, (c) => `${c}\n${RULE}`);
    const task = (await proposalTask(w))!;

    await w.store.act(task.id, "reject", { comment: "雑務を一律 Low にしないで" });
    const refused = await sb(w, ["judgment", "apply", proposalId(task.description), "--dir", orgDirFor(w)]);

    expect(refused.code).toBe(1);
    expect(readFileSync(join(dir, "priority.md"), "utf8")).toBe(before);
    expect(existsSync(orgDirFor(w))).toBe(false);
    await improve(w, dir, (c) => `${c}\n${RULE}`);
    expect(proposePrompts(w).at(-1)).toContain("- 雑務を一律 Low にしないで");
    expect(await sb(w, ["judgment", "apply", proposalId(task.description), "--dir", orgDirFor(w)])).toMatchObject({ code: 1 });
  });

  it("refuses to apply a proposal whose go the person undid", async () => {
    const w = await world();
    await missedChore(w);
    const dir = skillCopy();
    const before = readFileSync(join(dir, "priority.md"), "utf8");
    await improve(w, dir, (c) => `${c}\n${RULE}`);
    const task = (await proposalTask(w))!;

    await w.store.act(task.id, "go");
    await w.store.undo(w.org.id);

    expect((await sb(w, ["judgment", "apply", proposalId(task.description), "--dir", orgDirFor(w)])).code).toBe(1);
    expect(readFileSync(join(dir, "priority.md"), "utf8")).toBe(before);
  });

  it("files nothing when the rewrite does not score higher, or goes over the size limit", async () => {
    const w = await world();
    await missedChore(w);
    const dir = skillCopy();

    const same = await improve(w, dir, (c) => `${c}\n- If unsure → 3.`);
    expect(same).toMatchObject({ filed: null, proposal: expect.objectContaining({ scores: same.current.scores }) });
    const long = await improve(w, dir, (c) => `${c}\n${RULE}\n${"- If x → 3.\n".repeat(200)}`);
    expect(long.filed).toBeNull();
    expect(long.skipped).toContain("priority.md");
    expect(long.proposal).toBeNull();
    expect(await proposalTask(w)).toBeUndefined();
  });

  it("takes a rewrite that keeps the scores with fewer characters (a rule removed)", async () => {
    const w = await world();
    await missedChore(w);
    const dir = skillCopy();
    const file = join(dir, "priority.md");
    writeFileSync(file, `${readFileSync(file, "utf8").trimEnd()}\n${RULE}\n- If it is about the wiki → 4.\n`);

    const r = await improve(w, dir, (c) => c.replace("\n- If it is about the wiki → 4.", ""));

    expect(r.current.scores.priority.score).toBe(1);
    expect(r.filed).not.toBeNull();
    expect(skillBody(readFileSync(file, "utf8"))).toContain("wiki"); // until the person goes
  });
});
