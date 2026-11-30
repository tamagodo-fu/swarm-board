// An output that names a send still to do: the person's approval is the permission, and Done waits for the send.
import { describe, expect, it } from "vitest";
import { ATT, backends } from "./support/backends.ts";

const DEF = { outcome: "the review has arrived", acceptance: ["ok"], deliverableForm: "a review" };
const AGENT = "claude-code";
const OUTPUT = { body: "review draft", send: "submit the pending review on the pull request as a comment" };
const SYSTEM = { kind: "system", name: "auto-close" } as const;

describe.each(backends)("approved send ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;

  async function inReview(output: Record<string, unknown> = OUTPUT) {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: AGENT });
    await s.submitForReview(t.id, AGENT, { output: output as { body: string } });
    return { s, org, id: t.id };
  }
  const approved = async (s: Awaited<ReturnType<typeof inReview>>["s"], id: string) => {
    const t = (await s.getTask(id))!;
    return (await s.checkGrant(id, "output", t.output)).ok;
  };

  it_.each([
    ["go", (w: Awaited<ReturnType<typeof inReview>>) => w.s.act(w.id, "go")],
    ["done", (w: Awaited<ReturnType<typeof inReview>>) => w.s.act(w.id, "done")],
    ["a move to Done", (w: Awaited<ReturnType<typeof inReview>>) => w.s.move(w.id, "Done")],
  ])("%s hands the task back to an agent to send, and it is Done once sent", async (_name, approve) => {
    const w = await inReview();
    const t = await approve(w);
    expect(t.state.name).toBe("In Progress");
    expect(await approved(w.s, w.id)).toBe(true);
    expect((await w.s.listClaimable(w.org.id)).map((x) => x.id)).toEqual([w.id]);

    await w.s.claimTask(w.id, { agent: AGENT });
    const done = await w.s.submitForReview(w.id, AGENT, { output: { body: "sent: link" }, sent: true });
    expect(done.state.name).toBe("Done");
    expect(done.completedAt).not.toBeNull();
  });

  it_("an output with nothing to send is Done on approval", async () => {
    const w = await inReview({ body: "a report" });
    expect((await w.s.act(w.id, "go")).state.name).toBe("Done");
  });

  it_("a send nobody approved cannot finish the task", async () => {
    const w = await inReview();
    await w.s.act(w.id, "go", { comment: "fix the second point" });
    await w.s.claimTask(w.id, { agent: AGENT });
    await expect(w.s.submitForReview(w.id, AGENT, { output: { body: "sent" }, sent: true })).rejects.toThrow(/approved/);
  });

  it_("an agent that could not send goes back to review, and the old approval is gone", async () => {
    const w = await inReview();
    await w.s.act(w.id, "go");
    await w.s.claimTask(w.id, { agent: AGENT });
    const t = await w.s.submitForReview(w.id, AGENT, { output: OUTPUT });
    expect(t.state.name).toBe("In Review");
    expect(await approved(w.s, w.id)).toBe(false);
  });

  it_("stopping or moving the task takes the permission back", async () => {
    for (const take of ["stop", "move"] as const) {
      const w = await inReview();
      await w.s.act(w.id, "go");
      await w.s.claimTask(w.id, { agent: AGENT });
      if (take === "stop") await w.s.stop(w.id);
      else await w.s.move(w.id, "Todo");
      expect(await approved(w.s, w.id)).toBe(false);
    }
  });

  it_("only the person's approval sends: a system close just closes", async () => {
    const w = await inReview();
    expect((await w.s.act(w.id, "done", { actor: SYSTEM })).state.name).toBe("Done");
  });

  it_("marking it done again while it is being sent closes it", async () => {
    const w = await inReview();
    await w.s.act(w.id, "done");
    expect((await w.s.act(w.id, "done")).state.name).toBe("Done");
  });
});

// The org's setting (StoreOptions.sendsOnApproval) says whether an approval sends; the person may choose otherwise.
describe.each(backends)("approval that does not send ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;

  async function inReview(sends: boolean) {
    const s = await backend.open({ sendsOnApproval: (key, output) => (key === "EX" && output.sendKind === "github" ? true : sends) });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const make = async (output: Record<string, unknown> = OUTPUT) => {
      const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
      await s.claimTask(t.id, { agent: AGENT });
      return s.submitForReview(t.id, AGENT, { output: output as { body: string } });
    };
    return { s, org, make };
  }

  it_.each(["go", "done", "move"] as const)("a draft setting: %s finishes the task unsent, and no agent is started", async (how) => {
    const { s, org, make } = await inReview(false);
    const t = await make();
    expect(t.sendsOnApproval).toBe(false);
    const after = how === "move" ? await s.move(t.id, "Done") : await s.act(t.id, how);
    expect(after.state.name).toBe("Done");
    expect(after.output?.send).toBe(OUTPUT.send);
    expect((await s.checkGrant(t.id, "output", after.output)).ok).toBe(false);
    expect(await s.listClaimable(org.id)).toEqual([]);
    const events = await s.listEvents(t.id);
    expect(events.find((e) => e.type === "approved_output")?.data.selfSend).toBe(OUTPUT.send);
    expect(events.some((e) => e.actor.kind === "system" && e.body.includes(OUTPUT.send))).toBe(true);
  });

  it_("the setting is asked with the org and the output, and the person's choice wins over it", async () => {
    const { s, make } = await inReview(false);
    const github = await make({ ...OUTPUT, sendKind: "github" });
    expect(github.sendsOnApproval).toBe(true);
    expect((await s.act(github.id, "go", { send: false })).state.name).toBe("Done");

    const other = await make();
    const sending = await s.move(other.id, "Done", { send: true });
    expect([sending.state.name, sending.sendPermitted]).toEqual(["In Progress", true]);
  });

  it_("asking to send an output with nothing to send is refused", async () => {
    const { s, make } = await inReview(true);
    const t = await make({ body: "a report" });
    await expect(s.act(t.id, "go", { send: true })).rejects.toThrow(/nothing to send/);
  });

  it_("once sent, the output no longer names a send, with or without a new body", async () => {
    const { s, make } = await inReview(true);
    const t = await make();
    await s.act(t.id, "go");
    await s.claimTask(t.id, { agent: AGENT });
    const done = await s.submitForReview(t.id, AGENT, { sent: true });
    expect([done.state.name, done.output?.send, done.output?.body]).toEqual(["Done", undefined, OUTPUT.body]);
  });
});

describe.each(backends)("taking back the permission to send ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;
  const YOU = { kind: "human", name: "you" } as const;

  async function sending() {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: AGENT });
    await s.submitForReview(t.id, AGENT, { output: OUTPUT });
    await s.act(t.id, "go");
    await s.claimTask(t.id, { agent: AGENT });
    return { s, id: t.id, permitted: async () => (await s.getTask(t.id))!.sendPermitted };
  }

  it_("the person's comment takes it back, and the send can no longer finish the task", async () => {
    const w = await sending();
    expect(await w.permitted()).toBe(true);
    const e = await w.s.comment(w.id, "待って", YOU);
    expect(e.data.revokedSend).toBe(true);
    expect(await w.permitted()).toBe(false);
    await expect(w.s.submitForReview(w.id, AGENT, { sent: true })).rejects.toThrow(/approved/);
  });

  it_("an agent's or the system's comment, and a note that is no word to the agent, leave it", async () => {
    const w = await sending();
    await w.s.comment(w.id, "送ります", { kind: "agent", name: AGENT });
    await w.s.comment(w.id, "起動した", { kind: "system", name: "runner" });
    await w.s.comment(w.id, "pane のモデル: opus", YOU, { keepSend: true });
    expect(await w.permitted()).toBe(true);
  });

  it_.each(["stop", "Todo", "Canceled", "In Review"] as const)("%s takes it back", async (how) => {
    const w = await sending();
    if (how === "stop") await w.s.stop(w.id);
    else await w.s.move(w.id, how);
    expect(await w.permitted()).toBe(false);
  });

  it_("saying no to a permission the sending agent asks for takes it back too", async () => {
    const w = await sending();
    await w.s.openAsk(w.id, { agent: AGENT, kind: "permission", payload: { command: "post" } });
    await w.s.act(w.id, "reject");
    expect(await w.permitted()).toBe(false);
  });
});

describe.each(backends)("taking back a send after the lease was lost, or by an answer ($name)", (backend) => {
  const it_ = backend.skip ? it.skip : it;

  async function approved() {
    const s = await backend.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: AGENT });
    await s.submitForReview(t.id, AGENT, { output: OUTPUT });
    await s.act(t.id, "go");
    await s.claimTask(t.id, { agent: AGENT });
    const get = async () => (await s.getTask(t.id))!;
    return { s, id: t.id, get };
  }

  it_("a comment on a task put back to Todo by a lost lease", async () => {
    const w = await approved();
    await w.s.releaseLease(w.id, AGENT);
    expect([(await w.get()).state.name, (await w.get()).sendPermitted]).toEqual(["Todo", true]);
    await w.s.comment(w.id, "送らないで", { kind: "human", name: "you" });
    expect((await w.s.checkGrant(w.id, "output", (await w.get()).output)).ok).toBe(false);
  });

  it_.each([
    ["an answer in their own words takes it back", { comment: "まだ送らないで" }, false],
    ["picking an option leaves it", { option: 0 }, true],
  ])("%s", async (_name, answer, permitted) => {
    const w = await approved();
    await w.s.openAsk(w.id, { agent: AGENT, kind: "question", payload: { question: "which?", options: [{ label: "a" }] } });
    await w.s.act(w.id, "go", answer);
    expect((await w.get()).sendPermitted).toBe(permitted);
  });
});
