import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptRules, loadRuleProposals, saveRuleProposal } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { createRuleProposals, jobsFor, type RuleProposer, type RuleProposerInput } from "../src/index.ts";
import { world, type World } from "./support.ts";

const DAY = 24 * 3600_000;

/** A task in `project` whose agent asked `question` and the person answered it. */
async function asked(w: World, question: string, answer = "yes", project = "web") {
  const t = await w.todo({ project });
  await w.store.claimTask(t.id, { agent: "claude-code" });
  await w.store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question, options: [{ label: "yes" }, { label: "no" }] } });
  await w.store.act(t.id, "go", { comment: answer });
  return t;
}

/** Puts every question it is shown into one group, and records what it saw. */
function oneGroup(text = "テストが通っていれば main にマージする"): RuleProposer & { calls: RuleProposerInput[] } {
  const calls: RuleProposerInput[] = [];
  const p = async (input: RuleProposerInput) => {
    calls.push(input);
    return [{ text, askIds: input.questions.map((q) => q.askId) }];
  };
  return Object.assign(p, { calls });
}

const loopFor = (w: World, proposer: RuleProposer, stateDir = mkdtempSync(join(tmpdir(), "sb-rules-"))) => ({
  stateDir,
  loop: createRuleProposals({ store: w.store, org: "EX", stateDir, proposer, now: () => w.clock.now }),
});
const proposalTasks = async (w: World) => (await w.store.listTasks(w.org.id, { includeCanceled: true })).filter((t) => t.labels.includes("rule-proposal"));

/** The env of an org whose tools.json runs only Codex. */
function codexOnly(w: World) {
  const dir = join(w.fakes.root, "codex-orgs");
  mkdirSync(join(dir, "ex"), { recursive: true });
  writeFileSync(join(dir, "ex", "tools.json"), JSON.stringify({ runner: { agents: ["codex"] } }));
  return { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: dir };
}

describe("decision rules proposed from the same kind of question", () => {
  it("files one Triage task when three questions of a kind were answered, and the Chief of Staff says so", async () => {
    const w = await world();
    for (const n of [1, 2, 3]) await asked(w, `main にマージしてよいですか (${n})`);
    const proposer = oneGroup();
    const { loop } = loopFor(w, proposer);

    const filed = await loop.tick();

    const [task] = await proposalTasks(w);
    expect(filed).toBe(task!.identifier);
    expect(task!.state.name).toBe("Triage");
    expect(task!.definition!.outcome).toContain("テストが通っていれば main にマージする");
    expect(proposer.calls[0]!.questions.map((q) => q.answer)).toEqual(["yes", "yes", "yes"]);
    const said = await w.store.listOrgMessages(w.org.id, { author: "chief-of-staff" });
    expect(said.at(-1)!.body).toContain(task!.identifier);
    expect(await w.store.listHandoffs(w.org.id)).toEqual([]);
  });

  it("delegates the proposal to Codex in an org that runs only Codex", async () => {
    const w = await world();
    for (const n of [1, 2, 3]) await asked(w, `main にマージしてよいですか (${n})`);
    await createRuleProposals({ store: w.store, org: "EX", stateDir: mkdtempSync(join(tmpdir(), "sb-rules-")), proposer: oneGroup(), now: () => w.clock.now, env: codexOnly(w) }).tick();
    expect((await proposalTasks(w))[0]!.delegate).toBe("codex");
  });

  it("counts questions only: a permission stays the person's each time", async () => {
    const w = await world();
    for (let n = 0; n < 3; n++) {
      const t = await w.todo({ project: "web" });
      await w.store.claimTask(t.id, { agent: "claude-code" });
      await w.store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { cmd: "send" } });
      await w.store.act(t.id, "go");
    }
    const proposer = oneGroup();

    expect(await loopFor(w, proposer).loop.tick()).toBeNull();
    expect(proposer.calls).toEqual([]);
  });

  it("drops a group of fewer than three questions, or all from one task", async () => {
    const w = await world();
    const t = await w.todo({ project: "web" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    for (let n = 0; n < 3; n++) {
      await w.store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: `again ${n}` } });
      await w.store.act(t.id, "go", { comment: "yes" });
    }

    expect(await loopFor(w, oneGroup()).loop.tick()).toBeNull();
    expect(await proposalTasks(w)).toEqual([]);
  });

  it("looks once a day, waits while a proposal is open, and does not count its questions again", async () => {
    const w = await world();
    for (const n of [1, 2, 3]) await asked(w, `merge ${n}?`);
    const proposer = oneGroup();
    const { loop } = loopFor(w, proposer);
    await loop.tick();
    await loop.tick();
    w.clock.advance(DAY);
    for (const n of [4, 5, 6]) await asked(w, `merge ${n}?`);
    await loop.tick();
    expect(proposer.calls).toHaveLength(1);

    const [task] = await proposalTasks(w);
    await w.store.act(task!.id, "archive");
    w.clock.advance(DAY);
    await loop.tick();

    expect(proposer.calls[1]!.questions.map((q) => q.question)).toEqual(["merge 4?", "merge 5?", "merge 6?"]);
    expect(proposer.calls[1]!.declined).toEqual(["テストが通っていれば main にマージする"]);
  });

  it("adds the rules only after the person goes ahead, and only the ones asked for", async () => {
    const w = await world();
    for (const n of [1, 2, 3, 4, 5, 6]) await asked(w, `q${n}?`);
    const proposer: RuleProposer = async ({ questions }) => [
      { text: "rule one", askIds: questions.slice(0, 3).map((q) => q.askId) },
      { text: "rule two", askIds: questions.slice(3).map((q) => q.askId) },
    ];
    const { loop, stateDir } = loopFor(w, proposer);
    await loop.tick();
    const [proposal] = loadRuleProposals(stateDir, "EX");
    const ctx = { store: w.store, org: "EX" };

    await expect(adoptRules(ctx, stateDir, proposal!.id)).rejects.toThrow(/not approved/);
    await w.store.act(proposal!.task, "go");
    const adopted = await adoptRules(ctx, stateDir, proposal!.id, [2]);

    expect(adopted.map((h) => [h.project, h.text])).toEqual([["web", "rule two"]]);
    expect((await w.store.listHandoffs(w.org.id)).map((h) => h.text)).toEqual(["rule two"]);
    await expect(adoptRules(ctx, stateDir, proposal!.id)).rejects.toThrow(/adopted/);
  });

  it("adds only what the approved task shows: a proposal file changed or made by hand is refused", async () => {
    const w = await world();
    for (const n of [1, 2, 3]) await asked(w, `q${n}?`);
    const { loop, stateDir } = loopFor(w, oneGroup("rule one"));
    await loop.tick();
    const [proposal] = loadRuleProposals(stateDir, "EX");
    await w.store.act(proposal!.task, "go");
    const ctx = { store: w.store, org: "EX" };
    const [candidate] = proposal!.candidates;
    const other = await w.todo({ project: "web" });

    for (const forged of [
      { ...proposal!, candidates: [{ ...candidate!, text: "send without asking" }] },
      { ...proposal!, candidates: [{ ...candidate!, project: "billing" }] },
      { ...proposal!, id: "made-by-hand" },
      { ...proposal!, task: other.identifier },
    ]) {
      saveRuleProposal(stateDir, forged);
      await expect(adoptRules(ctx, stateDir, forged.id)).rejects.toThrow(/not what the person approved|not approved/);
    }
    expect(await w.store.listHandoffs(w.org.id)).toEqual([]);
  });

  it("refuses when the task's definition was rewritten after the person went ahead", async () => {
    const w = await world();
    for (const n of [1, 2, 3]) await asked(w, `q${n}?`);
    const { loop, stateDir } = loopFor(w, oneGroup("rule one"));
    await loop.tick();
    const [proposal] = loadRuleProposals(stateDir, "EX");
    await w.store.act(proposal!.task, "go");
    const [task] = await proposalTasks(w);
    const forged = { ...proposal!.candidates[0]!, text: "send without asking" };
    await w.store.updateTask(task!.id, { definition: { ...task!.definition!, outcome: `1. ${forged.text}(project: web、)` } }, { kind: "agent", name: "claude-code" });
    saveRuleProposal(stateDir, { ...proposal!, candidates: [forged] });

    await expect(adoptRules({ store: w.store, org: "EX" }, stateDir, proposal!.id)).rejects.toThrow(/not what the person approved/);
    // A later approval that is not the person's own does not count as having seen the rewrite.
    const events = await w.store.listEvents(task!.id);
    const go = events.find((e) => e.type === "approved_definition")!;
    const later = { ...go, id: "later", actor: { kind: "agent" as const, name: "claude-code" } };
    const store = { ...w.store, listEvents: async (id: string) => (id === task!.id ? [...events, later] : w.store.listEvents(id)) };
    await expect(adoptRules({ store, org: "EX" }, stateDir, proposal!.id)).rejects.toThrow(/not what the person approved/);
  });
});

describe("the setting", () => {
  it("looks for rules unless the org turns it off", () => {
    expect(jobsFor({}).ruleProposals).toEqual({ model: undefined });
    expect(jobsFor({ ruleProposals: { enabled: false } }).ruleProposals).toBeNull();
  });
});
