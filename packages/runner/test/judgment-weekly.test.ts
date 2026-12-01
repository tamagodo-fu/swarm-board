// The weekly report on the judgement skill: the person's handling of a draft is the answer, and only a rewrite
// that scores higher on it is filed.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "@swarm-board/cli";
import { createInitiativeDrafts } from "../src/index.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, skillBody } from "../src/judgment-skill.ts";
import { weeklyCases, weeklyPoints } from "../src/weekly-cases.ts";
import { claudeResult, DEF, PROPOSING, world, type World } from "./support.ts";

const RULE = "- If a task waits on the person → atRisk.";
const SAID = { health: "onTrack", body: "順調に進んでいます" } as const;
const FIXED = { health: "atRisk", body: "返事待ちで止まっています" } as const;
const stateDir = (w: World) => `${w.fakes.root}/state`;
const orgDir = (w: World) => `${w.fakes.root}/orgs/ex/judgment`;

function skillCopy(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "judgment-")), "judgment");
  cpSync(DEFAULT_JUDGMENT_DIR, dir, { recursive: true });
  return dir;
}

/** One draft made by the runner on Sunday evening, not yet handled. */
async function drafted(w: World, env = w.fakes.env) {
  const i = await w.store.createInitiative(w.org.id, { name: "Faster delivery", status: "Active" });
  await w.store.createTask(w.org.id, { title: "返事をもらう", initiative: i.key, definition: DEF, state: "Todo" });
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify(SAID)));
  await createInitiativeDrafts({ store: w.store, org: "EX", env, stateDir: stateDir(w), now: () => w.clock.now }).tick();
  return (await w.store.listInitiativeDrafts(w.org.id))[0]!;
}

const cases = (w: World) => weeklyCases({ store: w.store, stateDir: stateDir(w), org: "EX", since: "2026-11-01", until: "2026-12-01" });

/** The fake claude answers as the person did when the rule is in the prompt (else as before), and rewrites the file. */
function models(w: World, skillDir: string, line: string) {
  const current = skillBody(readFileSync(join(skillDir, "weekly-report.md"), "utf8"));
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify(SAID)));
  w.fakes.reply("claude", "-p", { contains: RULE, ...claudeResult(JSON.stringify(FIXED)) });
  w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "返事待ちは At risk", files: { "weekly-report.md": `${current}\n${line}` } })) });
}
const improve = (w: World, skillDir: string, line: string) => {
  models(w, skillDir, line);
  return improveJudgment({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), skillDir, orgDir: orgDir(w), now: () => w.clock.now });
};

describe("weekly report: the answer key", () => {
  it("takes the draft approved as it is, or the corrected health and text; a pending draft says nothing", async () => {
    const w = await world();
    const d = await drafted(w);
    expect(await cases(w)).toEqual([]);

    await w.store.approveInitiativeDraft(d.id, FIXED);
    const [c] = await cases(w);
    expect(c!.gold).toEqual({ value: FIXED, source: "本人が直して承認した" });
    expect(c!.drafted).toEqual(SAID);
    expect(weeklyPoints(c!, FIXED)).toBe(1);
    expect(weeklyPoints(c!, SAID)).toBeLessThan(0.2);
    expect(weeklyPoints(c!, { health: "atRisk", body: "まったく別の話" })).toBeGreaterThanOrEqual(0.5);
    expect(weeklyPoints(c!, null)).toBe(0);
  });

  it("marks a rejected draft as wrong, keeping the person's words", async () => {
    const w = await world();
    const d = await drafted(w);
    await w.store.rejectInitiativeDraft(d.id, "数字が無い");
    const [c] = await cases(w);
    expect(c!.gold).toEqual({ not: SAID, source: "本人が棄却した" });
    expect(c!.notes).toEqual(["数字が無い"]);
    expect(weeklyPoints(c!, SAID)).toBe(0);
    expect(weeklyPoints(c!, FIXED)).toBe(1);
  });
});

describe("weekly report: drafting and improving by the rules file", () => {
  it("reads the org's own weekly-report.md for each draft", async () => {
    const w = await world();
    mkdirSync(orgDir(w), { recursive: true });
    writeFileSync(join(orgDir(w), "weekly-report.md"), "---\nname: weekly-report\n---\n\n- OWN-RULE\n");
    await drafted(w, { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: `${w.fakes.root}/orgs` });
    expect(w.fakes.calls("claude").at(-1)!.args.at(-1)).toContain("- OWN-RULE");
  });

  it("files a rewrite only when it scores higher on what the person corrected, and the go writes it", async () => {
    const w = await world();
    const d = await drafted(w);
    await w.store.approveInitiativeDraft(d.id, FIXED);
    const dir = skillCopy();

    const no = await improve(w, dir, "- If unsure → onTrack.");
    expect(no.filed).toBeNull();

    const r = await improve(w, dir, RULE);
    expect(r.current.scores["weekly-report"].n).toBe(1);
    expect(r.proposal!.scores["weekly-report"].score).toBe(1);
    const task = (await w.store.listTasks(w.org.id, { states: ["Triage"] })).find((t) => t.labels.includes("judgment-proposal"))!;
    expect(r.filed).toBe(task.identifier);
    expect(task.description).toContain("| weekly-report |");
    const asked = w.fakes.calls("claude").map((c) => c.args.at(-1)!).filter((p) => p.includes(PROPOSING)).at(-1)!;
    expect(asked).toContain("返事待ちで止まっています");

    await w.store.act(task.id, "go");
    const io = { store: w.store, env: { SWARM_BOARD_STATE_DIR: stateDir(w) }, stdout: () => {}, stderr: () => {}, readStdin: async () => "", pollMs: 10 };
    expect(await runCli(["judgment", "apply", /sb judgment apply (\S+)`/.exec(task.description)![1]!], io)).toBe(0);
    expect(readFileSync(join(orgDir(w), "weekly-report.md"), "utf8")).toContain(RULE);
    let out = "";
    await runCli(["judgment", "scores", "--org", "EX"], { ...io, stdout: (s: string) => (out += s) });
    expect(out).toContain("weekly-report");
  });
});

describe("weekly improvement: each set of files is judged on its own", () => {
  it("files the files whose judgements got better, and leaves out those with nothing to check them on", async () => {
    const w = await world();
    const d = await drafted(w);
    await w.store.approveInitiativeDraft(d.id, FIXED);
    const dir = skillCopy();
    const weekly = skillBody(readFileSync(join(dir, "weekly-report.md"), "utf8"));
    const priority = skillBody(readFileSync(join(dir, "priority.md"), "utf8"));
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify(SAID)));
    w.fakes.reply("claude", "-p", { contains: RULE, ...claudeResult(JSON.stringify(FIXED)) });
    w.fakes.reply("claude", "-p", {
      contains: PROPOSING,
      ...claudeResult(JSON.stringify({ summary: "s", files: { "weekly-report.md": `${weekly}\n${RULE}`, "priority.md": `${priority}\n- If unsure → 3.` } })),
    });

    const r = await improveJudgment({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), skillDir: dir, orgDir: orgDir(w), now: () => w.clock.now });

    const task = (await w.store.listTasks(w.org.id, { states: ["Triage"] })).find((t) => t.identifier === r.filed)!;
    expect(task.description).toContain("+++ weekly-report.md");
    expect(task.description).not.toContain("priority.md");
    await w.store.act(task.id, "go");
    const id = /sb judgment apply (\S+)`/.exec(task.description)![1]!;
    await runCli(["judgment", "apply", id], { store: w.store, env: { SWARM_BOARD_STATE_DIR: stateDir(w) }, stdout: () => undefined, stderr: () => undefined, readStdin: async () => "", pollMs: 10 });
    expect(readFileSync(join(orgDir(w), "weekly-report.md"), "utf8")).toContain(RULE);
    expect(readFileSync(join(orgDir(w), "priority.md"), "utf8")).not.toContain("If unsure");
  });
});
