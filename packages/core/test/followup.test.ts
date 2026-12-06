import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

describe.each(backends)("latestSeq ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("grows with every change in the org and stays put otherwise", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const other = await s.createOrg({ key: "OTH", name: "Other" });
    const start = await s.latestSeq(org.id);

    const t = await s.createTask(org.id, { title: "x" });
    const afterCreate = await s.latestSeq(org.id);
    expect(afterCreate).toBeGreaterThan(start);

    await s.listTasks(org.id);
    expect(await s.latestSeq(org.id)).toBe(afterCreate);

    await s.createTask(other.id, { title: "elsewhere" });
    expect(await s.latestSeq(org.id)).toBe(afterCreate);

    await s.comment(t.id, "note");
    expect(await s.latestSeq(org.id)).toBeGreaterThan(afterCreate);
  });

  it_("grows when initiatives change", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const start = await s.latestSeq(org.id);
    await s.importInitiatives(org.id, [{ key: "room/KR1-1", name: "ship it" }]);
    const imported = await s.latestSeq(org.id);
    expect(imported).toBeGreaterThan(start);

    await s.createInitiative(org.id, { name: "made here" });
    expect(await s.latestSeq(org.id)).toBeGreaterThan(imported);
  });

  it_("refuses an unknown org", async () => {
    const s = await b.open();
    await expect(s.latestSeq("nope")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe.each(backends)("org conversation ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("keeps your messages and the Chief of Staff's replies in order, apart from any task", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "legal check" });

    const q = await s.addOrgMessage(org.id, { author: "you", body: "EX-1 どうなってる?" });
    const a = await s.addOrgMessage(org.id, { author: "chief-of-staff", body: "EX-1 は Triage です", refs: ["EX-1"] });

    expect(await s.listOrgMessages(org.id)).toEqual([
      { id: q.id, orgId: org.id, seq: q.seq, author: "you", body: "EX-1 どうなってる?", refs: [], createdAt: q.createdAt },
      { id: a.id, orgId: org.id, seq: a.seq, author: "chief-of-staff", body: "EX-1 は Triage です", refs: ["EX-1"], createdAt: a.createdAt },
    ]);
    expect(a.seq).toBeGreaterThan(q.seq);
    expect(await s.latestSeq(org.id)).toBe(a.seq);
    expect((await s.listEvents(t.id)).map((e) => e.type)).toEqual(["created"]);
  });

  it_("reads only the lines after a given event number", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const q = await s.addOrgMessage(org.id, { author: "you", body: "first" });
    await s.addOrgMessage(org.id, { author: "chief-of-staff", body: "second" });
    expect((await s.listOrgMessages(org.id, { afterSeq: q.seq })).map((m) => m.body)).toEqual(["second"]);
  });

  it_("takes the newest matching conversation lines and returns them oldest first", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const after = await s.addOrgMessage(org.id, { author: "you", body: "already seen" });
    const earlier = await s.addOrgMessage(org.id, { author: "you", body: "earlier question" });
    const first = await s.addOrgMessage(org.id, { author: "you", body: "first recent question" });
    await s.createTask(org.id, { title: "unrelated event" });
    const second = await s.addOrgMessage(org.id, { author: "you", body: "second recent question" });
    const reply = await s.addOrgMessage(org.id, { author: "chief-of-staff", body: "reply" });
    const before = await s.addOrgMessage(org.id, { author: "you", body: "beyond the cutoff" });

    const bounds = { afterSeq: after.seq, beforeSeq: before.seq };
    expect(await s.listOrgMessages(org.id, { ...bounds, author: "you" })).toEqual([earlier, first, second]);
    expect(await s.listOrgMessages(org.id, { ...bounds, author: "you", recentLimit: 2 })).toEqual([first, second]);
    expect(await s.listOrgMessages(org.id, { ...bounds, recentLimit: 3 })).toEqual([first, second, reply]);
    expect(await s.listOrgMessages(org.id, { author: "chief-of-staff", recentLimit: 1 })).toEqual([reply]);
    expect(await s.listOrgMessages(org.id, { ...bounds, recentLimit: 0 })).toEqual([]);
  });

  it_("refuses an empty line, an unknown author, a reference outside the org and an unknown org", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const other = await s.createOrg({ key: "OTH", name: "Other" });
    await s.createTask(other.id, { title: "elsewhere" });
    await expect(s.addOrgMessage(org.id, { author: "you", body: "  " })).rejects.toMatchObject({ code: "validation" });
    await expect(s.addOrgMessage(org.id, { author: "boss" as never, body: "hi" })).rejects.toMatchObject({ code: "validation" });
    await expect(s.addOrgMessage(org.id, { author: "chief-of-staff", body: "see", refs: ["OTH-1"] })).rejects.toMatchObject({ code: "validation" });
    await expect(s.addOrgMessage(org.id, { author: "chief-of-staff", body: "see", refs: ["EX-9"] })).rejects.toMatchObject({ code: "validation" });
    await expect(s.addOrgMessage("nope", { author: "you", body: "hi" })).rejects.toMatchObject({ code: "not_found" });
    expect(await s.listOrgMessages(org.id)).toEqual([]);
  });
});

describe.each(backends)("stop ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;
  const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

  async function working(s: Store) {
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: "claude-code" });
    return { org, t };
  }

  it_("takes the task back from the agent to Todo, as your action, and undo puts the agent back", async () => {
    const s = await b.open();
    const { org, t } = await working(s);

    const stopped = await s.stop(t.id, { comment: "wrong direction" });
    expect(stopped.state.name).toBe("Todo");
    expect(stopped.lease).toBeNull();
    expect(stopped.runs.map((r) => r.status)).toEqual(["ended"]);
    const last = (await s.listEvents(t.id)).at(-1)!;
    expect(last).toMatchObject({ type: "stopped", actor: { kind: "human", name: "you" }, body: "wrong direction", undoable: true });

    const task = (await s.undo(org.id)).task!;
    expect(task.state.name).toBe("In Progress");
    expect(task.lease).toMatchObject({ agent: "claude-code" });
    expect(task.runs.map((r) => r.status)).toEqual(["running"]);
  });

  it_("cancels the agent's open ask (undo reopens it), and refuses a task no agent holds", async () => {
    const s = await b.open();
    const { org, t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: "which?" } });
    await s.stop(t.id);
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
    expect(await s.listOpenAsks(org.id)).toEqual([]);
    await expect(s.stop(t.id)).rejects.toMatchObject({ code: "invalid_transition" });

    await s.undo(org.id);
    expect((await s.getAsk(ask.id))!.status).toBe("open");
  });
});

describe.each(backends)("worker E requests ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("lists retired handoffs too when asked, for one project or all", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const kept = await s.addHandoff(org.id, { project: "legal", text: "Sato owns legal" });
    clock.advance(1000);
    const gone = await s.addHandoff(org.id, { project: "legal", text: "Suzuki owns legal" });
    await s.addHandoff(org.id, { project: "ads", text: "ads go through Ito" });
    await s.retireHandoff(gone.id);

    expect((await s.listHandoffs(org.id, "legal")).map((h) => h.id)).toEqual([kept.id]);
    const all = await s.listHandoffs(org.id, "legal", { includeRetired: true });
    expect(all.map((h) => [h.text, h.retiredAt !== null])).toEqual([
      ["Sato owns legal", false],
      ["Suzuki owns legal", true],
    ]);
    expect((await s.listHandoffs(org.id, undefined, { includeRetired: true })).map((h) => h.text)).toEqual([
      "ads go through Ito",
      "Sato owns legal",
      "Suzuki owns legal",
    ]);
  });

  it_("keeps an imported comment at its original time, and refuses a time that is not ISO", async () => {
    const s = await b.open({ now: fakeClock("2026-11-22T10:00:00.000Z").now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x" });
    const old = await s.comment(t.id, "from a tracker", { kind: "system", name: "migrate" }, { createdAt: "2026-10-01T09:30:00+09:00" });
    expect(old.createdAt).toBe("2026-10-01T00:30:00.000Z");
    expect((await s.comment(t.id, "now")).createdAt).toBe("2026-11-22T10:00:00.000Z");
    await expect(s.comment(t.id, "bad", undefined, { createdAt: "yesterday" })).rejects.toMatchObject({ code: "validation" });
  });
});
