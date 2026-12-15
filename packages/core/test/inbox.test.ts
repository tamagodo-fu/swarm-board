import { describe, expect, it } from "vitest";
import { attention } from "../src/index.ts";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const GOAL = "room/KR1-1";

describe.each(backends)("attention ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("classifies what is asked of you: rev / wait / work / land (mock att())", async () => {
    const s = await b.open({ landingDelayMs: 0, effectExecutor: true });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const drafting = await s.createTask(org.id, { title: "drafting" });
    const defined = await s.createTask(org.id, { title: "defined", definition: DEF, initiative: GOAL, attachments: ATT });
    const backlog = await s.createTask(org.id, { title: "later", state: "Backlog" });
    expect(attention(drafting)).toBe("work");
    expect(attention(defined)).toBe("wait");
    expect(attention(backlog)).toBeNull();

    await s.act(defined.id, "go");
    expect(attention((await s.getTask(defined.id))!)).toBeNull(); // Todo
    await s.claimTask(defined.id, { agent: "codex" });
    expect(attention((await s.getTask(defined.id))!)).toBe("work");
    await s.openAsk(defined.id, { agent: "codex", kind: "permission", payload: { cmd: "x" } });
    expect(attention((await s.getTask(defined.id))!)).toBe("wait");
    await s.act(defined.id, "go");
    await s.submitForReview(defined.id, "codex", { output: { body: "o" }, effects: [{ kind: "slack.post", target: "C", payload: {} }] });
    expect(attention((await s.getTask(defined.id))!)).toBe("rev");
    await s.act(defined.id, "go");
    expect(attention((await s.getTask(defined.id))!)).toBe("land");
  });
});

async function inReview(s: Store, orgId: string, title: string, extra: Parameters<Store["createTask"]>[1] = { title }) {
  const t = await s.createTask(orgId, { ...extra, title, definition: DEF, initiative: GOAL, attachments: ATT, state: "Todo" });
  await s.claimTask(t.id, { agent: "claude-code" });
  return s.submitForReview(t.id, "claude-code", { output: { body: title } });
}

describe.each(backends)("inbox queue ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("lists only what waits on you, one org at a time: asks, then definitions, then reviews", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const other = await s.createOrg({ key: "PER", name: "Personal" });
    await s.createTask(other.id, { title: "other org", definition: DEF, initiative: GOAL, attachments: ATT });

    const def = await s.createTask(org.id, { title: "definition", definition: DEF, initiative: GOAL, attachments: ATT });
    await s.createTask(org.id, { title: "still drafting" });
    clock.advance(1000);
    const rev = await inReview(s, org.id, "review");
    clock.advance(1000);
    const w = await s.createTask(org.id, { title: "working", definition: DEF, initiative: GOAL, attachments: ATT, state: "Todo" });
    await s.claimTask(w.id, { agent: "codex" });
    const ask = await s.openAsk(w.id, { agent: "codex", kind: "question", payload: { question: "?" } });

    const q = await s.inboxQueue(org.id);
    expect(q.map((i) => [i.task.title, i.kind])).toEqual([
      ["working", "ask"],
      ["definition", "definition"],
      ["review", "review"],
    ]);
    expect(q[0]!.ask?.id).toBe(ask.id);
    expect(q[0]!.since).toBe(ask.createdAt);
    expect(q[1]!.since).toBe(def.stateChangedAt);
    expect((await s.nextInboxItem(org.id))?.task.id).toBe(w.id);
    expect(rev.state.name).toBe("In Review");
  });

  it_("puts due-soon items first, then priority, then the longest-waiting", async () => {
    const clock = fakeClock("2026-11-22T10:00:00.000Z");
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await inReview(s, org.id, "old low", { title: "", priority: 4 });
    clock.advance(60_000);
    await inReview(s, org.id, "new urgent", { title: "", priority: 1 });
    clock.advance(60_000);
    await inReview(s, org.id, "newer no priority", { title: "", priority: 0 });
    clock.advance(60_000);
    await inReview(s, org.id, "due tomorrow", { title: "", dueDate: "2026-11-23", priority: 4 });
    await inReview(s, org.id, "due next week", { title: "", dueDate: "2026-11-29" });
    clock.advance(60_000);
    await inReview(s, org.id, "old low twin", { title: "", priority: 4 });

    expect((await s.inboxQueue(org.id)).map((i) => i.task.title)).toEqual([
      "due tomorrow",
      "new urgent",
      "old low",
      "old low twin",
      "newer no priority",
      "due next week",
    ]);
  });

  it_("puts due and Urgent first, then asks, then definitions, then reviews: an unblocking approval is not buried", async () => {
    const clock = fakeClock("2026-11-22T10:00:00.000Z");
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const w = await s.createTask(org.id, { title: "low ask", priority: 4, definition: DEF, initiative: GOAL, attachments: ATT, state: "Todo" });
    await s.claimTask(w.id, { agent: "codex" });
    await s.openAsk(w.id, { agent: "codex", kind: "question", payload: { question: "?" } });
    await inReview(s, org.id, "high review", { title: "", priority: 2 });
    await s.createTask(org.id, { title: "unjudged definition", definition: DEF, attachments: ATT });
    await s.createTask(org.id, { title: "medium definition", priority: 3, definition: DEF, attachments: ATT });
    await s.createTask(org.id, { title: "urgent definition", priority: 1, definition: DEF, attachments: ATT });
    await s.createTask(org.id, { title: "low definition due today", priority: 4, dueDate: "2026-11-22", definition: DEF, attachments: ATT });

    expect((await s.inboxQueue(org.id)).map((i) => i.task.title)).toEqual([
      "low definition due today",
      "urgent definition",
      "low ask",
      "medium definition",
      "unjudged definition",
      "high review",
    ]);
  });

  it_("a long-overdue item is ranked by importance, not pushed to the top (it is a leftover)", async () => {
    const clock = fakeClock("2026-11-24T10:00:00.000Z");
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await s.createTask(org.id, { title: "overdue for a month", priority: 3, dueDate: "2026-10-15", definition: DEF, attachments: ATT });
    await s.createTask(org.id, { title: "urgent board deck", priority: 1, definition: DEF, attachments: ATT });
    await s.createTask(org.id, { title: "missed yesterday", priority: 3, dueDate: "2026-11-23", definition: DEF, attachments: ATT });

    expect((await s.inboxQueue(org.id)).map((i) => i.task.title)).toEqual(["missed yesterday", "urgent board deck", "overdue for a month"]);
  });

  it_("later lowers the priority to Low", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const a = await s.createTask(org.id, { title: "a", definition: DEF, attachments: ATT, priority: 2 });
    await s.snooze(a.id);
    expect((await s.getTask(a.id))!.priority).toBe(4);
  });

  it_("a second later on a Triage task moves it to Backlog, out of the Inbox", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const a = await s.createTask(org.id, { title: "a", definition: DEF, attachments: ATT, priority: 2 });

    await s.snooze(a.id);
    expect((await s.getTask(a.id))!.state.name).toBe("Triage");
    await s.snooze(a.id);
    expect((await s.getTask(a.id))!.state.name).toBe("Backlog");
    expect((await s.inboxQueue(org.id)).map((i) => i.task.title)).toEqual([]);

    await s.undo(org.id);
    expect((await s.getTask(a.id))!).toMatchObject({ state: { name: "Triage" }, priority: 4 });
  });

  /** Three definitions waiting, the urgent ones put off in the order c, a. */
  async function putOff() {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const file = (title: string, priority: 1 | 4) => s.createTask(org.id, { title, priority, definition: DEF, attachments: ATT });
    const a = await file("a", 1);
    await file("b", 4);
    const c = await file("c", 1);
    await s.snooze(c.id);
    clock.advance(1000);
    await s.snooze(a.id);
    const queue = async () => (await s.inboxQueue(org.id)).map((i) => [i.task.title, i.snoozed]);
    return { clock, s, org, a, c, queue };
  }

  it_("put-off items stay at the end, in the order they were put off, however long it takes", async () => {
    const { clock, queue } = await putOff();
    expect(await queue()).toEqual([["b", false], ["c", true], ["a", true]]);
    clock.advance(30 * 24 * 3600_000);
    expect(await queue()).toEqual([["b", false], ["c", true], ["a", true]]);
  });

  it_("your comment, edit or move on the task takes it off the end; an agent's does not", async () => {
    const { s, a, c } = await putOff();
    const at = async (id: string) => (await s.getTask(id))!.putOffAt;

    await s.comment(a.id, "note", { kind: "agent", name: "codex" });
    await s.updateTask(a.id, { title: "a2" }, { kind: "system", name: "runner" });
    expect(await at(a.id)).not.toBeNull();

    await s.comment(a.id, "見た");
    expect(await at(a.id)).toBeNull();
    await s.updateTask(c.id, { priority: 2 });
    expect(await at(c.id)).toBeNull();

    await s.snooze(a.id);
    await s.move(a.id, "Todo");
    expect(await at(a.id)).toBeNull();
  });

  it_("a decision takes it off the end, and undoing the decision puts it back", async () => {
    const { s, org, a } = await putOff();
    const before = (await s.getTask(a.id))!.putOffAt;
    await s.act(a.id, "go");
    expect((await s.getTask(a.id))!.putOffAt).toBeNull();
    await s.undo(org.id);
    expect((await s.getTask(a.id))!.putOffAt).toBe(before);
  });

  it_("the comment written with a later keeps the task at the end", async () => {
    const { s, a } = await putOff();
    await s.comment(a.id, "来週でよい", { kind: "human", name: "you" }, { keepPutOff: true });
    expect((await s.getTask(a.id))!.putOffAt).not.toBeNull();
  });

  it_("the runner's line has put-off tasks last, in the order they were put off", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const file = (title: string) => s.createTask(org.id, { title, state: "Todo", definition: DEF, attachments: ATT });
    const a = await file("a");
    const c = await file("c");
    await file("d");
    await s.snooze(c.id);
    clock.advance(1000);
    await s.snooze(a.id);
    expect((await s.listClaimable(org.id)).map((t) => t.title)).toEqual(["d", "c", "a"]);

    clock.advance(1000);
    await s.snooze(c.id); // put off again: behind the others
    expect((await s.listClaimable(org.id)).map((t) => t.title)).toEqual(["d", "a", "c"]);
  });

  it_("is empty when nothing waits on you", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    expect(await s.nextInboxItem(org.id)).toBeNull();
  });
});

describe.each(backends)("reviews waiting more than 72 h ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;
  const HOUR = 3600_000;

  it_("marks them as stock and puts them first, the longest waiting first; a put-off one stays last", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await inReview(s, org.id, "oldest", { title: "", priority: 4 });
    clock.advance(HOUR);
    await inReview(s, org.id, "older", { title: "", priority: 4 });
    clock.advance(HOUR);
    const putOff = await inReview(s, org.id, "put off", { title: "" });
    await s.snooze(putOff.id);
    clock.advance(72 * HOUR - HOUR);
    await inReview(s, org.id, "fresh urgent", { title: "", priority: 1 });

    const q = await s.inboxQueue(org.id);

    // "older" has waited exactly 72 h: not over it yet.
    expect(q.map((i) => [i.task.title, i.stale])).toEqual([
      ["oldest", true],
      ["fresh urgent", false],
      ["older", false],
      ["put off", false],
    ]);
  });
});
