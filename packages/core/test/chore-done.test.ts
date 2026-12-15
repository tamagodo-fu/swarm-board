// A chore (label `chore:<kind>`) the agent found already done, or finished within the chore rules, is Done on
// submission: the person only hears about the chores that are not done. Nothing else skips their review.
import { describe, expect, it } from "vitest";
import { ATT, backends } from "./support/backends.ts";

const DEF = { outcome: "the request is handled", acceptance: ["agent が確かめる: done"], deliverableForm: "a note" };
const AGENT = "claude-code";
const TRIAGE = { kind: "system", name: "triage" } as const;

describe.each(backends)("chore done without review ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;

  /** A Todo task; triage (a system actor) labels it a chore when `labels` are given. */
  async function working(labels: string[]) {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    if (labels.length) await s.updateTask(t.id, { labels }, TRIAGE);
    await s.claimTask(t.id, { agent: AGENT });
    return { s, org, id: t.id };
  }

  it_("a chore is Done on submission and never reaches the Inbox", async () => {
    const w = await working(["chore:共有の承認"]);
    const t = await w.s.submitForReview(w.id, AGENT, { output: { body: "already allowed outside: link" }, done: true });
    expect(t.state.name).toBe("Done");
    expect(t.lease).toBeNull();
    expect(await w.s.inboxQueue(w.org.id)).toEqual([]);
  });

  it_("any other task still goes to the person's review", async () => {
    const w = await working([]);
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "done" }, done: true })).rejects.toThrow(/chore/);
    expect((await w.s.getTask(w.id))!.state.name).toBe("In Progress");
  });

  it_("a chore label triage did not put there (an agent or an intake filed it so) does not skip the review", async () => {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", labels: ["chore:共有の承認"], definition: DEF, attachments: ATT, state: "Todo" }, { kind: "agent", name: AGENT });
    await s.updateTask(t.id, { labels: ["chore:共有の承認", "kind=reply"] }, { kind: "agent", name: AGENT });
    await s.claimTask(t.id, { agent: AGENT });
    await expect(s.submitForReview(t.id, AGENT, { output: { body: "done" }, done: true })).rejects.toThrow(/triage/);
  });

  it_("labels someone else rewrote after triage do not skip the review", async () => {
    const w = await working(["chore:共有の承認"]);
    await w.s.updateTask(w.id, { labels: ["chore:購買申請の承認"] }, { kind: "agent", name: AGENT });
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "done" }, done: true })).rejects.toThrow(/triage/);
  });

  it_("a chore whose last step the person refused goes to their review", async () => {
    const w = await working(["chore:購買申請の承認"]);
    await w.s.openAsk(w.id, { agent: AGENT, kind: "permission", payload: { tool_name: "Bash", command: "approve 3731" } });
    await w.s.act(w.id, "reject", { comment: "over budget" });
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "approved" }, done: true })).rejects.toThrow(/refused/);
    expect((await w.s.submitForReview(w.id, AGENT, { output: { body: "prepared, not approved" } })).state.name).toBe("In Review");
  });

  it_("a chore with a send still to do goes to the person's review", async () => {
    const w = await working(["chore:共有の承認"]);
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "draft", send: "reply in the thread" }, done: true })).rejects.toThrow(/send/);
  });
});
