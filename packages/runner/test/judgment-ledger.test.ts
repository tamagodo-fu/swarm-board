// Intake, auto close and the decisions proposal in the improvement loop: their rules are judgement files
// (an org's own files win), and the answer key is what the person did on the board.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "@swarm-board/cli";
import type { Actor } from "@swarm-board/core";
import { claudeDecisionProposer, createAutoClose, createDecisionLoop, createSlackIntake, createSourceIntake, createTriage } from "../src/index.ts";
import { evaluate, scoreLine, type Ask } from "../src/judgment-eval.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, loadJudgment, skillBody } from "../src/judgment-skill.ts";
import { autoCloseCases, decisionCases, intakeCases } from "../src/ledger-cases.ts";
import { claudeResult, DEF, PROPOSING, world, type World } from "./support.ts";

const DAY = 24 * 3600_000;
const SINCE = "2026-11-01";
const UNTIL = "2026-12-31";
const NOON = new Date("2026-11-24T03:00:00.000Z"); // 12:00 in Japan, a run time of auto close
const MONDAY_9_JST = new Date("2026-11-23T00:00:00.000Z");
const stateDir = (w: World) => `${w.fakes.root}/state`;
const lastPrompt = (w: World) => w.fakes.calls("claude").at(-1)!.args.at(-1)!;

/** An orgs folder whose EX org has its own `<name>.md` with one marker rule. */
function ownRules(...names: string[]) {
  const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
  mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
  for (const n of names) writeFileSync(join(orgs, "ex", "judgment", `${n}.md`), `---\nname: ${n}\n---\n\nOWN ${n} RULE\n`);
  return orgs;
}
const templateRules = (name: string) => skillBody(readFileSync(join(DEFAULT_JUDGMENT_DIR, `${name}.md`), "utf8"));

describe.each(["the template", "the org's own file"])("rules in the prompt (%s)", (which) => {
  const own = which !== "the template";
  const env = (w: World, name: string) => (own ? { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: ownRules(name) } : w.fakes.env);
  const expected = (name: string) => (own ? `OWN ${name} RULE` : templateRules(name));

  it("Slack intake and the source intakes read intake.md", async () => {
    const w = await world();
    const e = env(w, "intake");
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ ok: true, items: [] })));
    const common = { store: w.store, org: "EX", env: e, stateDir: stateDir(w), now: () => w.clock.now };

    await createSlackIntake({ ...common, userId: "U1" }).tick();
    expect(lastPrompt(w)).toContain(expected("intake"));

    await createSourceIntake({ ...common, source: "gmail", person: { name: "本人" } }).tick();
    expect(lastPrompt(w)).toContain(expected("intake"));
  });

  it("auto close reads auto-close.md", async () => {
    const w = await world();
    w.clock.now = NOON;
    await w.store.createTask(w.org.id, { title: "資料", state: "Backlog" });
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ results: [] })));

    await createAutoClose({ store: w.store, org: "EX", env: env(w, "auto-close"), stateDir: stateDir(w), now: () => w.clock.now }).tick();

    expect(lastPrompt(w)).toContain(expected("auto-close"));
  });

  it("the decisions proposal reads decisions.md", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ candidates: [] })));

    await claudeDecisionProposer({ env: env(w, "decisions") })({ org: "EX", decisions: [], rules: [] });

    expect(lastPrompt(w)).toContain(expected("decisions"));
  });
});

// ---------- answer keys ----------

/** A task an intake filed, as it files them. */
function filed(w: World, title: string, name = "slack-intake") {
  const actor: Actor = { kind: "system", name };
  const url = `https://example.com/${encodeURIComponent(title)}`;
  return w.store.createTask(
    w.org.id,
    { title, description: `🔍 検知元: Slack / 2026-11-22T09:00:00Z\n🔗 source: ${url}\n💬 根拠: ${title} をお願いします`, attachments: [{ url, title: "Slack" }] },
    actor,
  );
}
const keysOf = (cases: Array<{ id: string; keep: boolean }>) => Object.fromEntries(cases.map((c) => [c.id, c.keep]));

describe("intake: the answer key", () => {
  it("counts archived filings and ones marked done before any go as too much, and the ones the person went ahead with as right", async () => {
    const w = await world();
    const archived = await filed(w, "他の人の依頼");
    await w.store.act(archived.id, "archive", { comment: "これは俺の担当じゃない" });
    const rejected = await filed(w, "もう進めている件", "intake-gmail");
    await w.store.act(rejected.id, "reject", { comment: "もう進めている" });
    const canceled = await filed(w, "取り消す件", "intake-gemini");
    await w.store.move(canceled.id, "Canceled");
    const went = await filed(w, "定義を通した件");
    await w.store.act(went.id, "go");
    const done = await filed(w, "自分で済ませた件");
    await w.store.act(done.id, "done");
    const shelved = await filed(w, "Backlog から完了にした件");
    await w.store.move(shelved.id, "Backlog");
    await w.store.move(shelved.id, "Done");
    const wentThenDone = await filed(w, "進めてから完了にした件");
    await w.store.act(wentThenDone.id, "go");
    await w.store.act(wentThenDone.id, "done");
    // Done on a review of work the board did, without a go of the person's: the filing was used.
    const reviewed = await filed(w, "agent が済ませた件");
    await w.store.updateTask(reviewed.id, { definition: DEF });
    await w.store.move(reviewed.id, "Todo", { actor: { kind: "system", name: "triage" } });
    await w.store.claimTask(reviewed.id, { agent: "claude-code" });
    await w.store.submitForReview(reviewed.id, "claude-code", { output: { body: "done" } });
    await w.store.act(reviewed.id, "done");
    const moved = await filed(w, "進めた件");
    await w.store.move(moved.id, "Todo");
    // Nothing decided: untouched, put off, an archive taken back, and tasks no intake filed.
    await filed(w, "まだ見ていない件");
    const snoozed = await filed(w, "後で見る件");
    await w.store.snooze(snoozed.id);
    const undone = await filed(w, "戻した件");
    await w.store.act(undone.id, "archive");
    await w.store.undo(w.org.id);
    const byHand = await w.store.createTask(w.org.id, { title: "手で作った件" });
    await w.store.act(byHand.id, "archive");

    const cases = await intakeCases(w.store, w.org.id, SINCE, UNTIL);

    expect(keysOf(cases)).toEqual({
      [archived.identifier]: false,
      [canceled.identifier]: false,
      [went.identifier]: true,
      [done.identifier]: false,
      [shelved.identifier]: false,
      [wentThenDone.identifier]: true,
      [reviewed.identifier]: true,
      [moved.identifier]: true,
    });
    // A reject says nothing about the filing.
    expect(keysOf(cases)).not.toHaveProperty(rejected.identifier);
    expect(cases.find((c) => c.id === archived.identifier)).toMatchObject({
      input: { title: "他の人の依頼", source: "Slack", quote: "他の人の依頼 をお願いします" },
      notes: ["archived: これは俺の担当じゃない"],
    });
  });

  it("does not take a send-back of the agent's work for a wrong filing", async () => {
    const w = await world();
    const t = await filed(w, "返信する件");
    await w.store.act(t.id, "go");
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "draft" }, noSlackDraft: "試験" });
    await w.store.act(t.id, "reject", { comment: "文面を直して" });

    expect(keysOf(await intakeCases(w.store, w.org.id, SINCE, UNTIL))).toEqual({ [t.identifier]: true });
  });
});

/** Auto close finds every one of `tasks` done. */
async function closeAll(w: World, tasks: Array<{ identifier: string }>) {
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ results: tasks.map((t) => ({ task: t.identifier, result: "done", state: `${t.identifier} は返信済み`, evidence: "https://example.com/e" })) })));
  await createAutoClose({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now }).tick();
}

describe("auto close: the answer key", () => {
  it("counts a close the person took back as wrong, and one left Done for two days as right", async () => {
    const w = await world();
    w.clock.now = NOON;
    const kept = await w.store.createTask(w.org.id, { title: "法務に返信", state: "Backlog" });
    const reopened = await w.store.createTask(w.org.id, { title: "資料の提出", state: "Backlog" });
    const undone = await w.store.createTask(w.org.id, { title: "会議の準備", state: "Backlog" });
    await closeAll(w, [kept, reopened, undone]);
    const z = (await w.store.undo(w.org.id)).task!; // z takes back the newest close
    const [moved, left] = [kept, reopened, undone].filter((t) => t.id !== z.id) as [typeof kept, typeof kept];
    await w.store.move(moved.id, "Todo");

    // Just closed: the person may not have seen it yet.
    expect(keysOf(await autoCloseCases(w.store, w.org.id, SINCE, UNTIL, w.clock.now))).not.toHaveProperty(`${left.identifier}`);
    w.clock.advance(3 * DAY);
    const cases = await autoCloseCases(w.store, w.org.id, SINCE, UNTIL, w.clock.now);

    expect(keysOf(cases)).toEqual({ [z.identifier]: false, [moved.identifier]: false, [left.identifier]: true });
    const wrong = cases.find((c) => c.id === z.identifier)!;
    expect(wrong.input).toMatchObject({ state: `${wrong.id} は返信済み`, evidence: "https://example.com/e" });
    expect(wrong.input.task.state.name).toBe("Backlog"); // as it was when judged
  });
});

/** The weekly proposal of two candidates, filed by the decision loop. */
async function proposed(w: World) {
  w.clock.now = new Date("2026-11-20T00:00:00.000Z");
  const tasks = [];
  for (const fb of ["権限はグループで管理して", "旧テンプレートは捨てて"]) {
    const t = await w.todo({ project: "web" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "draft" } });
    tasks.push(await w.store.act(t.id, "go", { comment: fb }));
  }
  const candidates = [
    { title: "permissions-by-group", decision: "権限はグループで管理する", reason: "r", alternatives: [], taskIds: [tasks[0]!.identifier] },
    { title: "drop-old-template", decision: "旧テンプレートを廃止する", reason: "r", alternatives: [], taskIds: [tasks[1]!.identifier] },
  ];
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ candidates })));
  w.clock.now = MONDAY_9_JST;
  await createDecisionLoop({ store: w.store, org: "EX", stateDir: stateDir(w), distiller: async () => [], proposer: claudeDecisionProposer({ env: w.fakes.env }), now: () => w.clock.now }).tick();
  const task = (await w.store.listTasks(w.org.id, { states: ["Triage"] })).find((t) => t.labels.includes("decisions-proposal"))!;
  return { task, candidates };
}
const decided = (w: World) => decisionCases(w.store, w.org.id, stateDir(w), SINCE, UNTIL);

describe("decisions proposal: the answer key", () => {
  it("takes the candidates the agent wrote after the go as kept, the others as left out", async () => {
    const w = await world();
    const { task } = await proposed(w);
    expect(task.definition!.deliverableForm).toContain("候補 1: 書いた");
    await w.store.move(task.id, "Todo", { comment: "2 は要らない" });
    expect(await decided(w)).toEqual([]); // not written yet
    await w.store.claimTask(task.id, { agent: "claude-code" });
    await w.store.submitForReview(task.id, "claude-code", { output: { body: "decisions/permissions-by-group を書いた\n候補 1：書いた\n候補 2: 外した" } });
    expect(await decided(w)).toEqual([]); // not accepted yet
    await w.store.act(task.id, "go");

    const cases = await decided(w);

    expect(keysOf(cases)).toEqual({ [`${task.identifier}#1`]: true, [`${task.identifier}#2`]: false });
    expect(cases[0]!.input.decisions.map((d) => d.body)).toEqual(["権限はグループで管理して", "旧テンプレートは捨てて"]);
    expect(cases[0]!.candidate.decision).toBe("権限はグループで管理する");
  });

  it("takes every candidate of an archived proposal as left out", async () => {
    const w = await world();
    const { task } = await proposed(w);
    await w.store.act(task.id, "archive", { comment: "どれも残さない" });

    expect(keysOf(await decided(w))).toEqual({ [`${task.identifier}#1`]: false, [`${task.identifier}#2`]: false });
  });
});

// ---------- scoring and improving ----------

const intakeCase = (id: string, keep: boolean) => ({ id, keep, input: { source: "Slack", title: id, quote: "q" }, notes: [] });
const score = (intake: ReturnType<typeof intakeCase>[], ask: Ask) =>
  evaluate({ cases: [], intake, initiatives: [], skill: loadJudgment(), ask, label: "current", skillHash: "h", model: "haiku", since: SINCE, until: UNTIL, now: NOON });
const filesAll: Ask = async () => JSON.stringify({ status: "action" });

describe("scoring the new judgements", () => {
  it("skips a judgement with too few cases (no model call) and says so", async () => {
    let calls = 0;
    const ask: Ask = async () => (calls++, "{}");
    const few = [intakeCase("a", true), intakeCase("b", true), intakeCase("c", false), intakeCase("d", false)];
    const oneSided = ["a", "b", "c", "d", "e", "f"].map((x) => intakeCase(x, x !== "f"));

    for (const cases of [few, oneSided]) {
      const r = await score(cases, ask);
      expect(r.scores.intake).toEqual({ score: null, n: cases.length });
      expect(scoreLine(r.scores)).toContain(`intake 件数不足(${cases.length})`);
    }
    expect(calls).toBe(0);
  });

  it("weighs the right and the wrong side equally, so filing everything does not score high", async () => {
    const cases = ["a", "b", "c", "d", "e", "f", "g", "h"].map((x) => intakeCase(x, !["a", "b"].includes(x)));

    expect((await score(cases, filesAll)).scores.intake).toEqual({ score: 0.5, n: 8 });
  });
});

describe("weekly improvement of the intake rules", () => {
  const RULE = "- Someone else's request → none.";

  async function missed(w: World) {
    for (const title of ["他人の依頼 1", "他人の依頼 2"]) await w.store.act((await filed(w, title)).id, "archive");
    for (const title of ["本人の依頼 1", "本人の依頼 2", "本人の依頼 3"]) await w.store.act((await filed(w, title)).id, "go");
  }

  function improve(w: World, dir: string) {
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ status: "action" })));
    for (const title of ["他人の依頼 1", "他人の依頼 2"]) w.fakes.reply("claude", "-p", { contains: title, ...claudeResult(JSON.stringify({ status: "action" })) });
    w.fakes.reply("claude", "-p", { contains: RULE, ...claudeResult(JSON.stringify({ status: "action" })) });
    for (const title of ["他人の依頼 1", "他人の依頼 2"]) w.fakes.reply("claude", "-p", { contains: `${RULE}\n\nItem:\n{"source":"Slack","title":"${title}"`, ...claudeResult(JSON.stringify({ status: "none" })) });
    const body = `${templateRules("intake")}\n${RULE}`;
    w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "他人の依頼は拾わない", files: { "intake.md": body } })) });
    return improveJudgment({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), skillDir: dir, orgDir: `${w.fakes.root}/orgs/ex/judgment`, now: () => w.clock.now });
  }
  const skillCopy = () => {
    const dir = join(mkdtempSync(join(tmpdir(), "judgment-")), "judgment");
    cpSync(DEFAULT_JUDGMENT_DIR, dir, { recursive: true });
    return dir;
  };

  it("files a rewrite of intake.md that scores higher, with its row in the table", async () => {
    const w = await world();
    await missed(w);

    const r = await improve(w, skillCopy());

    expect(r.current.scores.intake).toEqual({ score: 0.5, n: 5 });
    expect(r.proposal!.scores.intake).toEqual({ score: 1, n: 5 });
    expect((await w.store.getTask(r.filed!))!.description).toContain("| intake | 0.50 | 1.00 | 5 |");
  });

  it("refuses a rewrite of a file that has too few cases to be checked", async () => {
    const w = await world();
    await w.store.act((await filed(w, "他人の依頼 1")).id, "archive");
    const t = await w.store.createTask(w.org.id, { title: "判断あり", attachments: [{ url: "https://example.com/s", title: "s" }] });
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ initiative: null, priority: 2, highBecause: "due", reason: "r" })));
    await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now }).draft();
    await w.store.act(t.id, "archive");

    const r = await improve(w, skillCopy());

    expect(r.filed).toBeNull();
    expect(r.skipped).toContain("intake.md");
    let out = "";
    await runCli(["judgment", "scores"], { store: w.store, env: { SWARM_BOARD_STATE_DIR: stateDir(w), SWARM_BOARD_ORG: "EX" }, stdout: (s) => (out += s), stderr: () => undefined, readStdin: async () => "" });
    expect(out).toContain("intake\t件数不足\t1");
  });
});
