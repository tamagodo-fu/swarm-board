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
