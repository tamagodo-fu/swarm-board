// Each org's judgement rules are its own: the shipped agents/judgment/ is a template that is read and never
// written; an applied improvement goes to orgs/<key>/judgment/.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readSkillFiles, runCli } from "@swarm-board/cli";
import { createCommentOrders, createTriage, jobsFor } from "../src/index.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, loadOrgJudgment, orgJudgmentDir, skillBody, templateDir } from "../src/judgment-skill.ts";
import { claudeResult, PROPOSING, world, type World } from "./support.ts";

const REPO_NAME = basename(resolve(import.meta.dirname, "../../.."));
const DEF = { outcome: "整理されている", agentChecks: ["一覧がある"], humanChecks: [], deliverableForm: "メモ" };
const verdict = (priority: number) => JSON.stringify({ size: "single", initiative: null, definition: DEF, priority, highBecause: "due", work: "other", route: "define", routeReason: "r", reason: "r" });
const rule = (key: string) => `- Rule of ${key} → 4.`;

function copyTemplate(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "judgment-template-")), "judgment");
  cpSync(DEFAULT_JUDGMENT_DIR, dir, { recursive: true });
  return dir;
}

/** An org with one missed judgement, and one round of improvement filed and approved. */
async function improveAndApply(w: World, key: string, template: string, orgsDir: string, project?: string) {
  const stateDir = `${w.fakes.root}/state`;
  const env = { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgsDir, SWARM_BOARD_JUDGMENT_DIR: template };
  const org = (await w.store.getOrg(key)) ?? (await w.store.createOrg({ key, name: key }));
  const t = await w.store.createTask(org.id, { title: `${key} の wiki の整理`, attachments: [{ url: "https://example.com/s", title: "s" }] });
  w.fakes.reply("claude", "-p", { contains: `${key} の wiki`, stdout: JSON.stringify({ type: "result", result: verdict(2) }) });
  await createTriage({ store: w.store, org: key, env, stateDir, now: () => w.clock.now }).draft();
  await w.store.act(t.id, "archive", { comment: "これは不要" });

  const dir = orgJudgmentDir(env, key);
  const own = dir && existsSync(join(dir, "priority.md")) ? dir : template;
  const current = skillBody(readFileSync(join(own, "priority.md"), "utf8"));
  w.fakes.reply("claude", "-p", claudeResult(verdict(2)));
  w.fakes.reply("claude", "-p", { contains: rule(key), ...claudeResult(verdict(4)) });
  w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "雑務は Low", files: { "priority.md": `${current}\n${rule(key)}` } })) });
  const r = await improveJudgment({ store: w.store, org: key, env, stateDir, skillDir: templateDir(env), orgDir: orgJudgmentDir(env, key), project, now: () => w.clock.now });
  const task = (await w.store.getTask(r.filed!))!;
  await w.store.act(task.id, "go");
  const id = /sb judgment apply (\S+)`/.exec(task.description)![1]!;
  let err = "";
  const code = await runCli(["judgment", "apply", id], { store: w.store, env: { SWARM_BOARD_STATE_DIR: stateDir, SWARM_BOARD_ORG: key }, stdout: () => undefined, stderr: (s) => (err += s), readStdin: async () => "" });
  expect(code, err).toBe(0);
  return { task, env, id };
}

describe("judgement rules per org", () => {
  it("writes an applied improvement to that org's folder only: the other org's files and the template stay", async () => {
    const w = await world();
    const template = copyTemplate();
    const before = readSkillFiles(template);
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));

    await improveAndApply(w, "EX", template, orgs);
    const first = readSkillFiles(join(orgs, "ex", "judgment"));
    await improveAndApply(w, "ACME", template, orgs);

    expect(readSkillFiles(template)).toEqual(before);
    expect(readSkillFiles(join(orgs, "ex", "judgment"))).toEqual(first);
    expect(first["priority.md"]).toContain(rule("EX"));
    const acme = readSkillFiles(join(orgs, "acme", "judgment"));
    expect(acme["priority.md"]).toContain(rule("ACME"));
    expect(acme["priority.md"]).not.toContain(rule("EX"));
    // the first time, the whole template is copied before the change
    expect(Object.keys(first)).toEqual(Object.keys(before));
    expect(first["initiative.md"]).toBe(before["initiative.md"]);
  });

  it("reads the template for an org without its own folder, and the org's file where there is one", async () => {
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
    writeFileSync(join(orgs, "ex", "judgment", "priority.md"), "---\nname: priority\n---\n\nOWN RULE\n");
    const env = { SWARM_BOARD_ORGS_DIR: orgs };

    expect(loadOrgJudgment(env, "EX").part("priority")).toBe("OWN RULE");
    expect(loadOrgJudgment(env, "EX").part("initiative")).toBe(loadOrgJudgment({}, "OTHER").part("initiative"));
    expect(loadOrgJudgment(env, "OTHER").part("priority")).not.toContain("OWN RULE");
    const template = copyTemplate();
    writeFileSync(join(template, "initiative.md"), "MOVED TEMPLATE\n");
    expect(loadOrgJudgment({ ...env, SWARM_BOARD_JUDGMENT_DIR: template }, "OTHER").part("initiative")).toBe("MOVED TEMPLATE");
  });

  it("puts the org's own rules into triage's prompt", async () => {
    const w = await world();
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
    writeFileSync(join(orgs, "ex", "judgment", "priority.md"), "---\nname: priority\n---\n\nOWN RULE\n");
    await w.store.createTask(w.org.id, { title: "wiki の整理", attachments: [{ url: "https://example.com/s", title: "s" }] });
    await createTriage({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).draft();
    expect(w.fakes.calls("claude")[0]!.args.join(" ")).toContain("OWN RULE");
  });

  it("never writes the template, even when told to", async () => {
    const w = await world();
    const template = copyTemplate();
    const before = readSkillFiles(template);
    const { id } = await improveAndApply(w, "EX", template, mkdtempSync(join(tmpdir(), "orgs-")));
    const stateDir = `${w.fakes.root}/state`;
    const file = join(stateDir, "judgment", "proposals", "EX", `${id}.json`);
    writeFileSync(file, readFileSync(file, "utf8").replace('"status": "applied"', '"status": "open"'));
    let err = "";
    const code = await runCli(["judgment", "apply", id, "--dir", template], { store: w.store, env: { SWARM_BOARD_STATE_DIR: stateDir, SWARM_BOARD_ORG: "EX" }, stdout: () => undefined, stderr: (s) => (err += s), readStdin: async () => "" });
    expect(code).toBe(1);
    expect(err).toContain("template");
    expect(readSkillFiles(template)).toEqual(before);
  });

  it("files no proposal when there is no orgs folder to write it to", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "wiki の整理", attachments: [{ url: "https://example.com/s", title: "s" }] });
    w.fakes.reply("claude", "-p", { contains: "wiki", stdout: JSON.stringify({ type: "result", result: verdict(2) }) });
    await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).draft();
    await w.store.act(t.id, "archive", { comment: "不要" });
    const r = await improveJudgment({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, skillDir: DEFAULT_JUDGMENT_DIR, orgDir: null, now: () => w.clock.now });
    expect(r.filed).toBeNull();
    expect(r.skipped).toContain("SWARM_BOARD_ORGS_DIR");
    expect(w.fakes.calls("claude").some((c) => c.args.at(-1)!.includes(PROPOSING))).toBe(false);
  });

  it("names the org's folder in the proposal task", async () => {
    const w = await world();
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    const { task } = await improveAndApply(w, "EX", copyTemplate(), orgs);
    expect(task.description).toContain(join(orgs, "ex", "judgment"));
  });
});

describe("systemProject: the project of tasks about swarm-board itself", () => {
  it("defaults to the folder name of the repository the runner runs from", async () => {
    const w = await world();
    const { task } = await improveAndApply(w, "EX", copyTemplate(), mkdtempSync(join(tmpdir(), "orgs-")));
    expect(task.project).toBe(REPO_NAME);
    expect(await systemOrderProject()).toBe(REPO_NAME);
  });

  it("is one tools.json key for both the proposal and the system feedback", async () => {
    expect(jobsFor({ systemProject: "my-board", shapingReview: { enabled: true } }).shapingReview).toMatchObject({ project: "my-board" });
    expect(jobsFor({ systemProject: "my-board" }).commentOrders).toEqual({ systemProject: "my-board" });
    expect(jobsFor({ commentOrders: { enabled: false } }).commentOrders).toBeNull();
    expect(await systemOrderProject("my-board")).toBe("my-board");
    const w = await world();
    expect((await improveAndApply(w, "EX", copyTemplate(), mkdtempSync(join(tmpdir(), "orgs-")), "my-board")).task.project).toBe("my-board");
  });
});

async function systemOrderProject(systemProject?: string) {
  const w = await world();
  const t = await w.todo();
  await w.store.act(t.id, "archive", { comment: "triage が分けすぎる。直して" });
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", result: JSON.stringify({ orders: [{ kind: "system", title: "分けすぎを直す", instruction: "分けすぎない" }] }) }) });
  const [filed] = await createCommentOrders({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, systemProject, now: () => w.clock.now }).tick();
  return (await w.store.getTask(filed!))!.project;
}

describe("an applied improvement and the standalone skills", () => {
  it("is what `sb judgment rules` shows the skill next", async () => {
    const w = await world();
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    await improveAndApply(w, "EX", copyTemplate(), orgs);
    let out = "";
    await runCli(["judgment", "rules", "priority"], { store: w.store, env: { SWARM_BOARD_ORGS_DIR: orgs, SWARM_BOARD_ORG: "EX" }, stdout: (s) => (out += s), stderr: () => undefined, readStdin: async () => "" });
    expect(out).toContain(rule("EX"));
    expect(out).toContain(join(orgs, "ex", "judgment", "priority.md"));
  });
});
